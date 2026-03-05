#!/usr/bin/env node
'use strict';

/**
 * Lasso SessionStart/UserPromptSubmit hook — edit detection (doc + code)
 * and session initialization.
 *
 * On SessionStart (first invocation per session):
 *   - Resets session dedup tracking (.session-{id}.json) for fresh deduplication
 *   - Emits a compact orientation block with doc stats, keyword index,
 *     and `lasso find` search instructions
 *
 * On every invocation:
 *   Phase 1 (doc-leads-code): Detects .lasso/ doc files changed in git
 *   (uncommitted or staged) and records them in update-queue.json.
 *   Skips machine-written files.
 *
 *   Phase 2 (code-leads-doc): Detects code files changed since last sync
 *   commit that are referenced in refs.json byFile index. Records affected
 *   doc IDs in update-queue.json.
 *
 * Uses notify-cache.json with separate diffHash and codeDiffHash keys
 * so doc and code detection cache independently.
 *
 * Input (stdin): Claude Code hook payload JSON (expects payload.cwd)
 * Output (stdout): Compact index at SessionStart, or empty
 * Exit 0 always — never blocks.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// Files that are machine-written and should never be treated as manual edits
const MACHINE_FILES = new Set([
  'refs.json',
  'doc-history.json',
  'MANIFEST.md',
  'CODE_INDEX.md',
]);

// Doc subdirectories that contain human-authored documents
const DOC_DIRS = ['nuggets', 'processes', 'tools', 'contexts'];

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  try {
    main(JSON.parse(input));
  } catch (_) {
    process.exit(0);
  }
});

function generateSessionId() {
  const chars = 'abcdefghijkmnpqrstuvwxyz23456789';
  let id = '';
  for (let i = 0; i < 8; i++) {
    id += chars[Math.floor(Math.random() * chars.length)];
  }
  return id;
}

function cleanupStaleSessions(lassoDir) {
  const stateDir = path.join(lassoDir, '.state');
  const maxAge = 24 * 60 * 60 * 1000; // 24 hours
  try {
    const files = fs.readdirSync(stateDir)
      .filter(f => f.startsWith('.session-') && f.endsWith('.json'));
    const now = Date.now();
    for (const f of files) {
      try {
        const filePath = path.join(stateDir, f);
        const stat = fs.statSync(filePath);
        if (now - stat.mtimeMs > maxAge) {
          fs.unlinkSync(filePath);
        }
      } catch (_) {}
    }
  } catch (_) {}
}

function extractIntentKeywords(userMessage) {
  const stopWords = new Set(['the','a','an','is','are','was','were','be','been',
    'being','have','has','had','do','does','did','will','would','shall','should',
    'may','might','can','could','i','you','we','they','it','this','that','these',
    'those','my','your','our','and','or','but','not','no','to','of','in','for',
    'on','with','at','by','from','as','into','about','how','what','which','who',
    'when','where','why','all','each','every','both','few','more','most','some',
    'any','please','want','need','help','make','add','fix','update','change',
    'create','remove','delete','implement','write','code','file','function']);
  const words = userMessage.toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length > 2 && !stopWords.has(w));
  return [...new Set(words)];
}

function main(payload) {
  let cwd;
  try {
    cwd = payload.cwd || process.cwd();
  } catch (_) {
    cwd = process.cwd();
  }

  const lassoDir = findLassoDir(cwd);
  if (!lassoDir) process.exit(0);

  const projectRoot = path.dirname(lassoDir);
  const lassoRelPath = path.relative(projectRoot, lassoDir);

  // ── Session initialization ──────────────────────────────────────────
  // Use a session-scoped filename to isolate concurrent IDE sessions.
  // $CLAUDE_SESSION_ID is provided by Claude Code; fall back to a random ID.
  const sessionId = process.env.CLAUDE_SESSION_ID || generateSessionId();
  const sessionPath = path.join(lassoDir, '.state', `.session-${sessionId}.json`);
  const isNewSession = !fs.existsSync(sessionPath);

  if (isNewSession) {
    // Reset session tracking file
    try {
      const stateDir = path.join(lassoDir, '.state');
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(sessionPath, JSON.stringify({
        sessionId,
        injected: [],
        crossRefPrompted: [],
        startedAt: new Date().toISOString(),
      }, null, 2) + '\n', 'utf8');
    } catch (_) {}

    // Clean up stale session files older than 24 hours
    cleanupStaleSessions(lassoDir);

    // Emit compact orientation index
    const index = buildCompactIndex(lassoDir);
    if (index) {
      process.stdout.write(index);
    }
  }

  // ── Intent extraction on first UserPromptSubmit ─────────────────────
  const userPrompt = payload.user_prompt || payload.input || '';
  if (userPrompt) {
    try {
      let sessionData = {};
      try { sessionData = JSON.parse(fs.readFileSync(sessionPath, 'utf8')); } catch (_) {}

      if (!sessionData.intentKeywords) {
        const keywords = extractIntentKeywords(userPrompt);
        if (keywords.length > 0) {
          // Score docs by keyword overlap
          const allDocs = loadAllDocKeywords(lassoDir);
          const scored = scoreDocsByIntent(allDocs, keywords);

          if (scored.length > 0) {
            // Load refs.json for file coverage
            let refsData = {};
            try { refsData = JSON.parse(fs.readFileSync(path.join(lassoDir, 'refs.json'), 'utf8')); } catch (_) {}
            const byDoc = refsData.byDoc || {};

            const lines = ['', '[Lasso] Docs likely relevant to this task:'];
            for (const doc of scored.slice(0, 5)) {
              const fileCount = (byDoc[doc.id] && byDoc[doc.id].files) ? byDoc[doc.id].files.length : 0;
              const fileSuffix = fileCount > 0 ? ` (${fileCount} files)` : '';
              lines.push(`  ${doc.id} ${doc.name} — keywords: ${doc.matchedKeywords.join(', ')}${fileSuffix}`);
            }
            process.stdout.write(lines.join('\n') + '\n');
          }

          // Store intent keywords for use by lasso-context.js relevance gate
          sessionData.intentKeywords = keywords;
          try {
            fs.writeFileSync(sessionPath, JSON.stringify(sessionData, null, 2) + '\n', 'utf8');
          } catch (_) {}
        }
      }
    } catch (_) {}
  }

  // ── Background detection (runs on every invocation) ─────────────────
  // Skip in no sync mode (no code refs or update-queue)
  if (!isNoSync(lassoDir)) {
    // Resolve multi-repo config for detection script
    let gitReposInfo = null;
    try {
      const config = JSON.parse(fs.readFileSync(path.join(lassoDir, 'config.json'), 'utf8'));
      if (config.gitRepos && config.gitRepos.mode === 'multi-repo') {
        gitReposInfo = { mode: 'multi-repo', repos: config.gitRepos.repos };
      }
    } catch (_) {}

    const child = spawn(process.execPath, ['-e', detectionScript()], {
      env: {
        ...process.env,
        LASSO_DIR: lassoDir,
        LASSO_REL_PATH: lassoRelPath,
        PROJECT_ROOT: projectRoot,
        LASSO_GIT_REPOS: gitReposInfo ? JSON.stringify(gitReposInfo) : '',
      },
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
  }

  process.exit(0);
}

/**
 * Load all docs with their keywords for intent scoring.
 */
function loadAllDocKeywords(lassoDir) {
  const docs = [];
  for (const [sub, prefix] of [['nuggets', 'n'], ['processes', 'p'], ['tools', 't'], ['contexts', 'c']]) {
    const dir = path.join(lassoDir, sub);
    if (!fs.existsSync(dir)) continue;
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.md'));
    for (const f of files) {
      const id = f.replace('.md', '');
      try {
        const content = fs.readFileSync(path.join(dir, f), 'utf8');
        const statusMatch = content.match(/\*\*Status:\*\*\s*(\w[\w-]*)/);
        if (statusMatch && statusMatch[1].trim() === 'draft') continue;
        const keywords = extractField(content, 'Keywords') || '';
        const name = extractField(content, 'Name') || extractTitle(content) || id;
        docs.push({ id, name, keywords });
      } catch (_) {
        docs.push({ id, name: id, keywords: '' });
      }
    }
  }
  return docs;
}

function extractTitle(content) {
  const match = content.match(/^#{1,2}\s+(.+)/m);
  return match ? match[1].trim() : null;
}

/**
 * Score docs by keyword overlap with user intent.
 * Returns sorted array of { id, name, score, matchedKeywords }.
 */
function scoreDocsByIntent(allDocs, intentKeywords) {
  const results = [];
  for (const doc of allDocs) {
    const docKws = doc.keywords.toLowerCase().split(/[,;]+/).map(k => k.trim()).filter(Boolean);
    const nameLower = doc.name.toLowerCase();
    const matchedKeywords = intentKeywords.filter(ik =>
      docKws.some(dk => dk.includes(ik) || ik.includes(dk)) || nameLower.includes(ik)
    );
    if (matchedKeywords.length > 0) {
      results.push({ id: doc.id, name: doc.name, score: matchedKeywords.length, matchedKeywords });
    }
  }
  results.sort((a, b) => b.score - a.score);
  return results;
}

// ── Compact Index Builder ─────────────────────────────────────────────────

function buildCompactIndex(lassoDir) {
  try {
    // Count docs by type
    const counts = { n: 0, p: 0, t: 0, c: 0 };
    const allDocs = [];

    for (const [sub, prefix] of [['nuggets', 'n'], ['processes', 'p'], ['tools', 't'], ['contexts', 'c']]) {
      const dir = path.join(lassoDir, sub);
      if (!fs.existsSync(dir)) continue;
      const files = fs.readdirSync(dir).filter(f => f.endsWith('.md'));
      let typeCount = 0;
      for (const f of files) {
        const id = f.replace('.md', '');
        try {
          const content = fs.readFileSync(path.join(dir, f), 'utf8');
          const statusMatch = content.match(/\*\*Status:\*\*\s*(\w[\w-]*)/);
          if (statusMatch && statusMatch[1].trim() === 'draft') continue;
          const keywords = extractField(content, 'Keywords');
          allDocs.push({ id, keywords: keywords || '' });
          typeCount++;
        } catch (_) {
          allDocs.push({ id, keywords: '' });
          typeCount++;
        }
      }
      counts[prefix] = typeCount;
    }

    const total = counts.n + counts.p + counts.t + counts.c;
    if (total === 0) return null;

    const noSync = isNoSync(lassoDir);

    // Get last sync date from local sync-state (gitignored) — only in full mode
    let lastSync = 'unknown';
    if (!noSync) {
      try {
        const syncStatePath = path.join(lassoDir, '.state', 'sync-state.json');
        if (fs.existsSync(syncStatePath)) {
          const syncState = JSON.parse(fs.readFileSync(syncStatePath, 'utf8'));
          if (syncState.lastSync) lastSync = syncState.lastSync;
        }
      } catch (_) {}
      if (lastSync === 'unknown') {
        try {
          const refs = JSON.parse(fs.readFileSync(path.join(lassoDir, 'refs.json'), 'utf8'));
          if (refs.lastSync) lastSync = refs.lastSync;
        } catch (_) {}
      }
    }

    // Build keyword index: keyword → [doc IDs]
    const keywordMap = new Map();
    for (const doc of allDocs) {
      if (!doc.keywords) continue;
      const kws = doc.keywords.split(/[,;]+/).map(k => k.trim().toLowerCase()).filter(Boolean);
      for (const kw of kws) {
        if (!keywordMap.has(kw)) keywordMap.set(kw, []);
        keywordMap.get(kw).push(doc.id);
      }
    }

    // Sort keywords by coverage count (most covered first)
    const sortedKeywords = [...keywordMap.entries()].sort((a, b) => b[1].length - a[1].length);

    const lines = [];
    const typeCounts = [];
    if (counts.n > 0) typeCounts.push(`${counts.n}n`);
    if (counts.p > 0) typeCounts.push(`${counts.p}p`);
    if (counts.t > 0) typeCounts.push(`${counts.t}t`);
    if (counts.c > 0) typeCounts.push(`${counts.c}c`);

    lines.push(`[Lasso] ${total} docs (${typeCounts.join(' ')}) | ${noSync ? 'no-sync mode' : `synced ${lastSync}`}`);

    // Keyword index
    if (sortedKeywords.length > 0) {
      const isSmall = total <= 15;
      const kwLimit = isSmall ? sortedKeywords.length : 20;
      const kwEntries = sortedKeywords.slice(0, kwLimit).map(([kw, ids]) =>
        `${kw}→[${ids.join(',')}]`
      );
      lines.push(`Keywords: ${kwEntries.join(', ')}`);
      if (!isSmall && sortedKeywords.length > 20) {
        lines.push(`  (${sortedKeywords.length - 20} more keywords — use \`lasso find <query>\` to search)`);
      }
    }

    lines.push('');
    lines.push('Search documentation with Bash:');
    lines.push('  lasso find <query>             — search docs by keyword (e.g. "lasso find authentication")');
    if (!noSync) {
      lines.push('  lasso find --file <path>       — find docs covering a source file');
    }
    lines.push('  lasso find --related <id>      — trace cross-references from a doc');
    lines.push('  lasso find <query> --json      — machine-readable output');
    lines.push('');
    lines.push('Open the document browser with `lasso browse` (http://localhost:8383).');
    if (!noSync) {
      lines.push('Doc summaries inject automatically when you read tracked files.');
    }
    lines.push('Read full docs at .lasso/nuggets/<id>.md, .lasso/processes/<id>.md, etc.');

    return lines.join('\n') + '\n';
  } catch (_) {
    return null;
  }
}

function extractField(content, fieldName) {
  const yamlMatch = content.match(new RegExp(`^${fieldName.toLowerCase()}:\\s+(.+)`, 'mi'));
  if (yamlMatch) return yamlMatch[1].trim();
  const boldMatch = content.match(new RegExp(`\\*\\*${fieldName}:\\*\\*\\s+(.+)`, 'i'));
  if (boldMatch) return boldMatch[1].trim();
  return null;
}

function isNoSync(lassoDir) {
  try {
    const configPath = path.join(lassoDir, 'config.json');
    if (!fs.existsSync(configPath)) return false;
    const data = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    return data && data.mode === 'no-sync';
  } catch (_) {
    return false;
  }
}

/**
 * Returns the inline Node.js script to run in background.
 * This avoids requiring a separate file.
 */
function detectionScript() {
  return `
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const lassoDir = process.env.LASSO_DIR;
const lassoRelPath = process.env.LASSO_REL_PATH;
const projectRoot = process.env.PROJECT_ROOT;

const gitReposEnv = process.env.LASSO_GIT_REPOS;
const gitRepos = gitReposEnv ? JSON.parse(gitReposEnv) : null;
const isMultiRepo = gitRepos && gitRepos.mode === 'multi-repo';

const MACHINE_FILES = new Set([
  'refs.json', 'doc-history.json', 'MANIFEST.md', 'CODE_INDEX.md',
]);
const DOC_DIRS = ['nuggets', 'processes', 'tools', 'contexts'];
const cacheFile = path.join(lassoDir, '.state', 'notify-cache.json');
const syncStatePath = path.join(lassoDir, '.state', 'sync-state.json');

// ── Phase 1: Doc-leads-code detection ──────────────────────────────────
// Detect changes to .lasso/ doc files

let docFiles = [];
let diffHash = '';

// Check if .lasso/ has its own git tracking
let lassoHasGit = false;
try {
  const toplevel = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: lassoDir, encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe']
  }).trim();
  lassoHasGit = !!toplevel;
} catch (_) {}

if (lassoHasGit) {
  // .lasso/ is inside a git repo — use git diff (original approach)
  try {
    const d1 = execFileSync('git', ['diff', '--name-only', 'HEAD', '--', lassoRelPath],
      { cwd: projectRoot, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    const d2 = execFileSync('git', ['diff', '--name-only', '--cached', '--', lassoRelPath],
      { cwd: projectRoot, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    const diffOut = [d1, d2].filter(Boolean).join('\n');
    diffHash = String(diffOut.length) + ':' + diffOut.slice(0, 100);
  } catch (_) {
    // git failed — fall through to mtime approach
    lassoHasGit = false;
  }

  if (lassoHasGit) {
    // Check cache
    try {
      const cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      if (cache.diffHash === diffHash) {
        // Doc side unchanged, skip to Phase 2
        docFiles = [];
      } else {
        // Get changed .lasso/ doc files
        let changedFiles = [];
        try {
          const d1 = execFileSync('git', ['diff', '--name-only', 'HEAD', '--', lassoRelPath],
            { cwd: projectRoot, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
          const d2 = execFileSync('git', ['diff', '--name-only', '--cached', '--', lassoRelPath],
            { cwd: projectRoot, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
        const out = [d1, d2].filter(Boolean).join('\n');
        changedFiles = out ? out.split('\n').filter(Boolean) : [];
        } catch (_) {}

        docFiles = changedFiles.filter(f => {
          if (!f.endsWith('.md')) return false;
          const parts = f.split('/');
          const fileName = parts[parts.length - 1];
          const parentDir = parts[parts.length - 2];
          if (MACHINE_FILES.has(fileName)) return false;
          return DOC_DIRS.includes(parentDir);
        });
      }
    } catch (_) {
      // No cache — get doc files
      let changedFiles = [];
      try {
        const d1 = execFileSync('git', ['diff', '--name-only', 'HEAD', '--', lassoRelPath],
          { cwd: projectRoot, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
        const d2 = execFileSync('git', ['diff', '--name-only', '--cached', '--', lassoRelPath],
          { cwd: projectRoot, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
        const out = [d1, d2].filter(Boolean).join('\n');
        changedFiles = out ? out.split('\n').filter(Boolean) : [];
      } catch (_) {}

      docFiles = changedFiles.filter(f => {
        if (!f.endsWith('.md')) return false;
        const parts = f.split('/');
        const fileName = parts[parts.length - 1];
        const parentDir = parts[parts.length - 2];
        if (MACHINE_FILES.has(fileName)) return false;
        return DOC_DIRS.includes(parentDir);
      });
    }
  }
}

if (!lassoHasGit) {
  // .lasso/ is NOT git-tracked — use filesystem mtime approach
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch (_) {}
  const cachedMtimes = cache.docMtimes || {};
  const newMtimes = {};

  for (const sub of DOC_DIRS) {
    const dir = path.join(lassoDir, sub);
    if (!fs.existsSync(dir)) continue;
    let files;
    try { files = fs.readdirSync(dir); } catch (_) { continue; }
    for (const file of files) {
      if (!file.endsWith('.md')) continue;
      const fullPath = path.join(dir, file);
      try {
        const stat = fs.statSync(fullPath);
        const mtimeMs = stat.mtimeMs;
        const relPath = lassoRelPath + '/' + sub + '/' + file;
        newMtimes[relPath] = mtimeMs;
        if (!cachedMtimes[relPath] || mtimeMs > cachedMtimes[relPath]) {
          docFiles.push(relPath);
        }
      } catch (_) {}
    }
  }

  // Build diffHash from mtime state for cache key
  const mtimeKeys = Object.keys(newMtimes).sort();
  diffHash = 'mtime:' + mtimeKeys.map(k => k + '=' + newMtimes[k]).join(',').slice(0, 200);

  // Store newMtimes in cache (will be written below along with diffHash)
  cache.docMtimes = newMtimes;
  try {
    const stateDir = path.join(lassoDir, '.state');
    fs.mkdirSync(stateDir, { recursive: true });
    cache.diffHash = diffHash;
    cache.checkedAt = new Date().toISOString();
    fs.writeFileSync(cacheFile, JSON.stringify(cache, null, 2) + '\\n', 'utf8');
  } catch (_) {}
}

// Build doc-leads entries from detected doc files
const docLeadsEntries = [];
if (docFiles.length > 0) {
  for (const filePath of docFiles) {
    try {
      const fullPath = filePath.startsWith('/') ? filePath : path.join(projectRoot, filePath);
      if (!fs.existsSync(fullPath)) continue;
      const content = fs.readFileSync(fullPath, 'utf8');
      let docId = null;
      const frontmatterIdMatch = content.match(/^id:\\s+([nptc]-[a-z0-9]{6})/m);
      if (frontmatterIdMatch) {
        docId = frontmatterIdMatch[1];
      } else {
        const boldIdMatch = content.match(/\\*\\*ID:\\*\\*\\s+([nptc]-[a-z0-9]{6})/);
        if (boldIdMatch) docId = boldIdMatch[1];
      }
      if (!docId) continue;

      // Skip draft docs
      const statusMatch = content.match(/\\*\\*Status:\\*\\*\\s*(\\w[\\w-]*)/);
      if (statusMatch && statusMatch[1].trim() === 'draft') continue;

      let diff = null;
      if (lassoHasGit) {
        try {
          diff = execFileSync('git', ['diff', 'HEAD', '--', filePath],
            { cwd: projectRoot, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
          if (!diff) {
            diff = execFileSync('git', ['diff', '--cached', '--', filePath],
              { cwd: projectRoot, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
          }
          if (diff && diff.length > 8000) diff = diff.slice(0, 8000);
        } catch (_) {}
      }
      // No diff available in mtime mode — that's OK, diff is optional

      const editedAt = new Date().toISOString();
      const idx = docLeadsEntries.findIndex(e => e.docId === docId);
      const entry = { docId, editedAt, diff: diff || null };
      if (idx >= 0) docLeadsEntries[idx] = entry;
      else docLeadsEntries.push(entry);
    } catch (_) {}
  }
}

// Write doc-leads to update-queue.json
if (docLeadsEntries.length > 0) {
  try {
    const uqFile = path.join(lassoDir, '.state', 'update-queue.json');
    let uqData = { version: 1, createdAt: new Date().toISOString(), lastScanCommit: null, items: [], groups: [] };
    try {
      const raw = fs.readFileSync(uqFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.items)) uqData = parsed;
    } catch (_) {}

    for (const entry of docLeadsEntries) {
      const existing = uqData.items.find(i => i.docId === entry.docId && i.status !== 'resolved');
      if (existing) {
        existing.direction = (existing.direction === 'code-leads') ? 'both' : existing.direction || 'doc-leads';
        existing.docDate = entry.editedAt;
        if (entry.diff) existing.docDiff = entry.diff;
        existing.detectedAt = new Date().toISOString();
      } else {
        const CHARS = 'abcdefghijkmnpqrstuvwxyz23456789';
        let id = 'uq-';
        for (let i = 0; i < 6; i++) id += CHARS[Math.floor(Math.random() * CHARS.length)];
        uqData.items.push({
          id, docId: entry.docId, docName: entry.docId, direction: 'doc-leads',
          status: 'pending', groupId: null, detectedAt: new Date().toISOString(),
          resolvedAt: null, codeDate: null, docDate: entry.editedAt,
          changedFiles: [], docDiff: entry.diff, resolution: null,
        });
      }
    }
    const stateDir = path.join(lassoDir, '.state');
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(uqFile, JSON.stringify(uqData, null, 2) + '\\n', 'utf8');
  } catch (_) {}
}

// Update doc-side cache (git mode — mtime mode already wrote cache above)
if (lassoHasGit) {
  try {
    let existingCache = {};
    try { existingCache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch (_) {}
    existingCache.diffHash = diffHash;
    existingCache.checkedAt = new Date().toISOString();
    fs.writeFileSync(cacheFile, JSON.stringify(existingCache, null, 2) + '\\n', 'utf8');
  } catch (_) {}
}

// ── Phase 2: Code-leads-doc detection ──────────────────────────────────
// Detect code files changed since last sync that reference documented nuggets

try {
  const refsFile = path.join(lassoDir, 'refs.json');
  if (!fs.existsSync(refsFile)) process.exit(0);

  const refsData = JSON.parse(fs.readFileSync(refsFile, 'utf8'));
  const byFile = refsData.byFile || {};
  if (Object.keys(byFile).length === 0) process.exit(0);

  // Cross-reference changed files against byFile index
  const affectedDocs = new Map(); // docId -> [changedFiles]
  let codeDiffHash = '';

  if (isMultiRepo) {
    // ── Multi-repo: per-repo git commands ──────────────────────────────
    let repoCommits = {};
    try {
      if (fs.existsSync(syncStatePath)) {
        const ss = JSON.parse(fs.readFileSync(syncStatePath, 'utf8'));
        repoCommits = ss.repoCommits || {};
      }
    } catch (_) {}

    const hashParts = [];
    for (const repo of gitRepos.repos) {
      const repoDir = path.resolve(projectRoot, repo.path);
      const lastCommit = repoCommits[repo.prefix];
      if (!lastCommit) continue; // skip repos with no sync history
      if (!fs.existsSync(repoDir)) continue;

      const prefix = repo.prefix.endsWith('/') ? repo.prefix : repo.prefix + '/';

      let codeOut = '';
      try {
        codeOut = execFileSync('git', ['diff', '--name-only', lastCommit + '..HEAD'],
          { cwd: repoDir, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
      } catch (_) { continue; }

      if (!codeOut) continue;
      hashParts.push(repo.prefix + ':' + codeOut.length);

      for (const file of codeOut.split('\n').filter(Boolean)) {
        const prefixedPath = prefix + file;
        const nuggetIds = byFile[prefixedPath];
        if (!nuggetIds || !Array.isArray(nuggetIds)) continue;
        for (const docId of nuggetIds) {
          if (!affectedDocs.has(docId)) affectedDocs.set(docId, []);
          affectedDocs.get(docId).push(prefixedPath);
        }
      }
    }
    codeDiffHash = 'multi:' + hashParts.join(';').slice(0, 200);
  } else {
    // ── Single-repo: original logic ──────────────────────────────────
    let lastSyncCommit = null;
    try {
      if (fs.existsSync(syncStatePath)) {
        const syncState = JSON.parse(fs.readFileSync(syncStatePath, 'utf8'));
        lastSyncCommit = syncState.lastSyncCommit || null;
      }
    } catch (_) {}
    // Backward compat: fall back to refs.json
    if (!lastSyncCommit) lastSyncCommit = refsData.lastSyncCommit || null;

    if (!lastSyncCommit) process.exit(0);

    let codeChangedFiles = [];
    try {
      const codeOut = execFileSync('git', ['diff', '--name-only', lastSyncCommit + '..HEAD'],
        { cwd: projectRoot, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
      codeChangedFiles = codeOut ? codeOut.split('\n').filter(Boolean) : [];
    } catch (_) {
      process.exit(0);
    }

    if (codeChangedFiles.length === 0) process.exit(0);
    codeDiffHash = String(codeChangedFiles.length) + ':' + codeChangedFiles.slice(0, 20).join(',').slice(0, 200);

    for (const changedFile of codeChangedFiles) {
      const nuggetIds = byFile[changedFile];
      if (!nuggetIds || !Array.isArray(nuggetIds)) continue;
      for (const docId of nuggetIds) {
        if (!affectedDocs.has(docId)) affectedDocs.set(docId, []);
        affectedDocs.get(docId).push(changedFile);
      }
    }
  }

  // Check code-side cache
  if (codeDiffHash) {
    try {
      const cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      if (cache.codeDiffHash === codeDiffHash) process.exit(0);
    } catch (_) {}
  }

  if (affectedDocs.size > 0) {
    try {
      const uqFile = path.join(lassoDir, '.state', 'update-queue.json');
      let uqData = { version: 1, createdAt: new Date().toISOString(), lastScanCommit: null, items: [], groups: [] };
      try {
        const raw = fs.readFileSync(uqFile, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.items)) uqData = parsed;
      } catch (_) {}

      for (const [docId, files] of affectedDocs) {
        // Skip draft docs
        const typeMap = { n: 'nuggets', p: 'processes', t: 'tools', c: 'contexts' };
        const dDir = typeMap[docId.charAt(0)];
        if (dDir) {
          try {
            const dPath = path.join(lassoDir, dDir, docId + '.md');
            const dContent = fs.readFileSync(dPath, 'utf8');
            const dStatus = dContent.match(/\\*\\*Status:\\*\\*\\s*(\\w[\\w-]*)/);
            if (dStatus && dStatus[1].trim() === 'draft') continue;
          } catch (_) {}
        }
        const changedFiles = [...new Set(files)];
        const detectedAt = new Date().toISOString();
        const existing = uqData.items.find(i => i.docId === docId && i.status !== 'resolved');
        if (existing) {
          if (existing.direction === 'doc-leads') existing.direction = 'both';
          existing.codeDate = detectedAt;
          const merged = new Set(existing.changedFiles || []);
          for (const f of changedFiles) merged.add(f);
          existing.changedFiles = [...merged];
          existing.detectedAt = detectedAt;
        } else {
          const CHARS = 'abcdefghijkmnpqrstuvwxyz23456789';
          let id = 'uq-';
          for (let i = 0; i < 6; i++) id += CHARS[Math.floor(Math.random() * CHARS.length)];
          uqData.items.push({
            id, docId, docName: docId, direction: 'code-leads',
            status: 'pending', groupId: null, detectedAt,
            resolvedAt: null, codeDate: detectedAt, docDate: null,
            changedFiles, docDiff: null, resolution: null,
          });
        }
      }
      const stateDir = path.join(lassoDir, '.state');
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(uqFile, JSON.stringify(uqData, null, 2) + '\\n', 'utf8');
    } catch (_) {}
  }

  // Update code-side cache
  if (codeDiffHash) {
    try {
      let existingCache2 = {};
      try { existingCache2 = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch (_) {}
      existingCache2.codeDiffHash = codeDiffHash;
      existingCache2.codeCheckedAt = new Date().toISOString();
      fs.writeFileSync(cacheFile, JSON.stringify(existingCache2, null, 2) + '\\n', 'utf8');
    } catch (_) {}
  }
} catch (_) {}

// ── Phase 3: Auto-resolve completed plans and revisions ─────────────

try {
  // Helper: extract status from markdown
  function extractPlanStatus(c) {
    const m = c.match(/^>\\s+\\*\\*Status:\\*\\*\\s+([\\w-]+)/m);
    return m ? m[1] : null;
  }

  // Helper: resolve a plan file
  function resolveFile(filePath, src) {
    let c = fs.readFileSync(filePath, 'utf8');
    c = c.replace(/^(>\\s+\\*\\*Status:\\*\\*)\\s+pending/m, '$1 done');
    const ts = new Date().toISOString();
    c = c.replace(/^(>\\s+\\*\\*Status:\\*\\*\\s+done)/m, '$1\\n> **Resolved:** ' + ts + '\\n> **Resolved By:** ' + src);
    fs.writeFileSync(filePath, c, 'utf8');
    return c;
  }

  // Helper: clean update-queue.json entries
  function cleanUpdateQueueFile(lassoDir2, docIds) {
    if (!docIds || docIds.length === 0) return;
    try {
      const uqFile = path.join(lassoDir2, '.state', 'update-queue.json');
      const d = JSON.parse(fs.readFileSync(uqFile, 'utf8'));
      if (d && Array.isArray(d.items)) {
        const idSet = new Set(docIds);
        let changed = false;
        for (const item of d.items) {
          if (idSet.has(item.docId) && item.status !== 'resolved') {
            item.status = 'resolved';
            item.resolvedAt = new Date().toISOString();
            item.resolution = 'auto-resolved';
            changed = true;
          }
        }
        if (changed) fs.writeFileSync(uqFile, JSON.stringify(d, null, 2) + '\\n', 'utf8');
      }
    } catch (_) {}
  }

  const refsFile2 = path.join(lassoDir, 'refs.json');
  let refsData2 = {};
  try { refsData2 = JSON.parse(fs.readFileSync(refsFile2, 'utf8')); } catch (_) {}
  const byFile2 = refsData2.byFile || {};
  // Read lastSyncCommit from local sync-state (gitignored)
  let lastSync2 = null;
  try {
    const syncStatePath2 = path.join(lassoDir, '.state', 'sync-state.json');
    if (fs.existsSync(syncStatePath2)) {
      const syncState2 = JSON.parse(fs.readFileSync(syncStatePath2, 'utf8'));
      lastSync2 = syncState2.lastSyncCommit || null;
    }
  } catch (_) {}
  if (!lastSync2) lastSync2 = refsData2.lastSyncCommit || null;

  // Resolve plans
  const plansDir = path.join(lassoDir, 'plans');
  if (fs.existsSync(plansDir)) {
    const planFiles = fs.readdirSync(plansDir).filter(f => f.endsWith('.md'));
    for (const pf of planFiles) {
      try {
        const pfPath = path.join(plansDir, pf);
        const content = fs.readFileSync(pfPath, 'utf8');
        if (extractPlanStatus(content) !== 'pending') continue;

        // Parse meta
        const genM = content.match(/^>\\s+\\*\\*Generated:\\*\\*\\s+(.+)$/m);
        const generated = genM ? genM[1].trim() : null;
        if (!generated) continue;

        const srcM = content.match(/^>\\s+\\*\\*Source Documents:\\*\\*\\s+(.+)$/m);
        const sourceDocIds = srcM ? srcM[1].split(',').map(s => s.trim()).filter(Boolean).filter(id => /^[nptc]-[a-z0-9]{6}$/.test(id)) : [];

        const codeFiles = [];
        const codeSec = content.match(/## Code Changes Required\\n([\\s\\S]*?)(?=\\n## |\\n$|$)/);
        if (codeSec) {
          const fm = codeSec[1].matchAll(/^### (.+)$/gm);
          for (const m of fm) { const fp = m[1].trim().replace(/^[\`*]+|[\`*]+$/g, ''); if (fp && !fp.startsWith('#')) codeFiles.push(fp); }
        }
        if (codeFiles.length === 0) continue;

        // Check code commits after generated (normalize date-only timestamps)
        let afterTs = generated;
        if (/^\\d{4}-\\d{2}-\\d{2}$/.test(generated)) {
          const d = new Date(generated + 'T00:00:00Z');
          d.setUTCDate(d.getUTCDate() - 1);
          afterTs = d.toISOString().slice(0, 10);
        }
        let hasCommit = false;
        for (const cf of codeFiles) {
          try {
            const out = execFileSync('git', ['log', '--after=' + afterTs, '--oneline', '--', cf],
              { cwd: projectRoot, encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
            if (out.length > 0) { hasCommit = true; break; }
          } catch (_) {}
        }
        if (!hasCommit) continue;

        // Check source docs not stale
        if (lastSync2) {
          let changedSinceSync = [];
          try {
            const o = execFileSync('git', ['diff', '--name-only', lastSync2 + '..HEAD'],
              { cwd: projectRoot, encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
            changedSinceSync = o ? o.split('\n').filter(Boolean) : [];
          } catch (_) { continue; }

          const staleIds = new Set();
          for (const f of changedSinceSync) {
            const ids = byFile2[f];
            if (ids && Array.isArray(ids)) ids.forEach(id => staleIds.add(id));
          }

          let sourceStale = false;
          for (const docId of sourceDocIds) {
            if (staleIds.has(docId)) { sourceStale = true; break; }
          }
          if (sourceStale) continue;
        }

        // Resolve
        resolveFile(pfPath, 'background');
        cleanUpdateQueueFile(lassoDir, sourceDocIds);
      } catch (_) {}
    }
  }

  // Resolve revisions
  const revsDir = path.join(lassoDir, 'revisions');
  if (fs.existsSync(revsDir)) {
    const revFiles = fs.readdirSync(revsDir).filter(f => f.endsWith('.md'));
    let historyData = null;
    try {
      historyData = JSON.parse(fs.readFileSync(path.join(lassoDir, 'doc-history.json'), 'utf8'));
    } catch (_) {}

    if (historyData) {
      for (const rf of revFiles) {
        try {
          const rfPath = path.join(revsDir, rf);
          const content = fs.readFileSync(rfPath, 'utf8');
          if (extractPlanStatus(content) !== 'pending') continue;

          const genM = content.match(/^>\\s+Generated:\\s+(.+)$/m);
          const generated = genM ? genM[1].trim() : null;
          if (!generated) continue;

          const staleM = content.match(/^>\\s+\\*\\*Stale Documents:\\*\\*\\s+(.+)$/m);
          const staleDocIds = staleM ? staleM[1].split(',').map(s => s.trim()).filter(Boolean).filter(id => /^[nptc]-[a-z0-9]{6}$/.test(id)) : [];
          if (staleDocIds.length === 0) continue;

          const generatedTime = new Date(generated).getTime();
          if (isNaN(generatedTime)) continue;

          let allRevised = true;
          for (const docId of staleDocIds) {
            const doc = historyData.documents && historyData.documents[docId];
            if (!doc || !doc.revisions || doc.revisions.length === 0) { allRevised = false; break; }
            const latest = doc.revisions[doc.revisions.length - 1];
            const revTime = new Date(latest.date).getTime();
            if (isNaN(revTime) || revTime <= generatedTime) { allRevised = false; break; }
          }
          if (!allRevised) continue;

          resolveFile(rfPath, 'background');
          cleanUpdateQueueFile(lassoDir, staleDocIds);
        } catch (_) {}
      }
    }
  }
} catch (_) {}
`;
}

function findLassoDir(startDir) {
  let dir = startDir;
  const root = path.parse(dir).root;
  while (dir !== root) {
    const candidate = path.join(dir, '.lasso');
    try {
      if (fs.statSync(candidate).isDirectory()) return candidate;
    } catch (_) {}
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
