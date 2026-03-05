#!/usr/bin/env node
'use strict';

/**
 * Lasso Cursor beforeSubmitPrompt hook — background change detection.
 *
 * On each prompt submission, spawns background change detection for both
 * doc edits (git diff on .lasso/) and code edits (refs.json byFile cross-reference).
 *
 * Results are written to .lasso/.state/update-queue.json and surfaced
 * at the next session start via the sessionStart hook.
 *
 * Never blocks — always outputs { continue: true }.
 *
 * Reads JSON from stdin, outputs JSON to stdout.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  try {
    main(JSON.parse(input));
  } catch (_) {
    process.stdout.write(JSON.stringify({ continue: true }));
    process.exit(0);
  }
});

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

function extractField(content, fieldName) {
  const yamlMatch = content.match(new RegExp(`^${fieldName.toLowerCase()}:\\s+(.+)`, 'mi'));
  if (yamlMatch) return yamlMatch[1].trim();
  const boldMatch = content.match(new RegExp(`\\*\\*${fieldName}:\\*\\*\\s+(.+)`, 'i'));
  if (boldMatch) return boldMatch[1].trim();
  return null;
}

function extractTitle(content) {
  const match = content.match(/^#{1,2}\s+(.+)/m);
  return match ? match[1].trim() : null;
}

function resolveSessionPath(lassoDir) {
  const stateDir = path.join(lassoDir, '.state');
  const sessionId = process.env.CLAUDE_SESSION_ID || process.env.CURSOR_SESSION_ID;

  if (sessionId) {
    return path.join(stateDir, `.session-${sessionId}.json`);
  }

  try {
    const files = fs.readdirSync(stateDir)
      .filter(f => f.startsWith('.session-') && f.endsWith('.json'));
    if (files.length === 0) {
      return path.join(stateDir, '.session-cursor.json');
    }
    let newest = null;
    let newestTime = 0;
    for (const f of files) {
      try {
        const stat = fs.statSync(path.join(stateDir, f));
        if (stat.mtimeMs > newestTime) {
          newestTime = stat.mtimeMs;
          newest = f;
        }
      } catch (_) {}
    }
    return newest ? path.join(stateDir, newest) : path.join(stateDir, '.session-cursor.json');
  } catch (_) {
    return path.join(stateDir, '.session-cursor.json');
  }
}

function main(payload) {
  const cwd = payload.cwd || process.cwd();

  const lassoDir = findLassoDir(cwd);
  if (!lassoDir) {
    process.stdout.write(JSON.stringify({ continue: true }));
    process.exit(0);
  }

  const projectRoot = path.dirname(lassoDir);
  const lassoRelPath = path.relative(projectRoot, lassoDir);

  // ── Intent extraction on first prompt ──────────────────────────────
  const userPrompt = payload.prompt || payload.user_message || '';
  let additionalContext = null;

  if (userPrompt) {
    try {
      const sessionPath = resolveSessionPath(lassoDir);
      let sessionData = {};
      try { sessionData = JSON.parse(fs.readFileSync(sessionPath, 'utf8')); } catch (_) {}

      if (!sessionData.intentKeywords) {
        const keywords = extractIntentKeywords(userPrompt);
        if (keywords.length > 0) {
          // Load all docs and score
          const allDocs = [];
          for (const [sub] of [['nuggets'], ['processes'], ['tools'], ['contexts']]) {
            const dir = path.join(lassoDir, sub);
            if (!fs.existsSync(dir)) continue;
            const files = fs.readdirSync(dir).filter(f => f.endsWith('.md'));
            for (const f of files) {
              const id = f.replace('.md', '');
              try {
                const content = fs.readFileSync(path.join(dir, f), 'utf8');
                const kws = extractField(content, 'Keywords') || '';
                const name = extractField(content, 'Name') || extractTitle(content) || id;
                allDocs.push({ id, name, keywords: kws });
              } catch (_) {
                allDocs.push({ id, name: id, keywords: '' });
              }
            }
          }

          const scored = [];
          for (const doc of allDocs) {
            const docKws = doc.keywords.toLowerCase().split(/[,;]+/).map(k => k.trim()).filter(Boolean);
            const nameLower = doc.name.toLowerCase();
            const matched = keywords.filter(ik =>
              docKws.some(dk => dk.includes(ik) || ik.includes(dk)) || nameLower.includes(ik)
            );
            if (matched.length > 0) {
              scored.push({ id: doc.id, name: doc.name, score: matched.length, matchedKeywords: matched });
            }
          }
          scored.sort((a, b) => b.score - a.score);

          if (scored.length > 0) {
            const lines = ['[Lasso] Docs likely relevant to this task:'];
            for (const doc of scored.slice(0, 5)) {
              lines.push(`  ${doc.id} ${doc.name} — keywords: ${doc.matchedKeywords.join(', ')}`);
            }
            additionalContext = lines.join('\n');
          }

          // Store intent keywords
          sessionData.intentKeywords = keywords;
          try {
            const stateDir = path.join(lassoDir, '.state');
            fs.mkdirSync(stateDir, { recursive: true });
            fs.writeFileSync(sessionPath, JSON.stringify(sessionData, null, 2) + '\n', 'utf8');
          } catch (_) {}
        }
      }
    } catch (_) {}
  }

  // Spawn background detection — same logic as session hook (skip in no sync mode)
  if (!isNoSync(lassoDir)) {
    try {
      const child = spawn(process.execPath, ['-e', detectionScript()], {
        env: {
          ...process.env,
          LASSO_DIR: lassoDir,
          LASSO_REL_PATH: lassoRelPath,
          PROJECT_ROOT: projectRoot,
        },
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    } catch (_) {}
  }

  const result = { continue: true };
  if (additionalContext) result.additional_context = additionalContext;
  process.stdout.write(JSON.stringify(result));
  process.exit(0);
}

function detectionScript() {
  return `
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const lassoDir = process.env.LASSO_DIR;
const lassoRelPath = process.env.LASSO_REL_PATH;
const projectRoot = process.env.PROJECT_ROOT;

const MACHINE_FILES = new Set([
  'refs.json', 'doc-history.json', 'MANIFEST.md', 'CODE_INDEX.md',
]);
const DOC_DIRS = ['nuggets', 'processes', 'tools', 'contexts'];

// Compute a cache key from current git diff hash
let diffHash = '';
try {
  const d1 = execFileSync('git', ['diff', '--name-only', 'HEAD', '--', lassoRelPath],
    { cwd: projectRoot, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  const d2 = execFileSync('git', ['diff', '--name-only', '--cached', '--', lassoRelPath],
    { cwd: projectRoot, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  const diffOut = [d1, d2].filter(Boolean).join('\n');
  diffHash = String(diffOut.length) + ':' + diffOut.slice(0, 100);
} catch (_) {
  process.exit(0);
}

// Check cache
const cacheFile = path.join(lassoDir, '.state', 'notify-cache.json');
try {
  const cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  if (cache.diffHash === diffHash) process.exit(0);
} catch (_) {}

// Get changed .lasso/ doc files
let changedFiles = [];
try {
  const d1 = execFileSync('git', ['diff', '--name-only', 'HEAD', '--', lassoRelPath],
    { cwd: projectRoot, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  const d2 = execFileSync('git', ['diff', '--name-only', '--cached', '--', lassoRelPath],
    { cwd: projectRoot, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  const out = [d1, d2].filter(Boolean).join('\n');
  changedFiles = out ? out.split('\n').filter(Boolean) : [];
} catch (_) {
  process.exit(0);
}

// Filter to doc files (not machine-written)
const docFiles = changedFiles.filter(f => {
  if (!f.endsWith('.md')) return false;
  const parts = f.split('/');
  const fileName = parts[parts.length - 1];
  const parentDir = parts[parts.length - 2];
  if (MACHINE_FILES.has(fileName)) return false;
  return DOC_DIRS.includes(parentDir);
});

if (docFiles.length === 0) {
  try {
    const stateDir = path.join(lassoDir, '.state');
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify({ diffHash, checkedAt: new Date().toISOString() }, null, 2) + '\\n', 'utf8');
  } catch (_) {}
  process.exit(0);
}

const docLeadsEntries = [];
for (const filePath of docFiles) {
  try {
    const fullPath = path.join(projectRoot, filePath);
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

    const editedAt = new Date().toISOString();
    const idx = docLeadsEntries.findIndex(e => e.docId === docId);
    const entry = { docId, editedAt };
    if (idx >= 0) docLeadsEntries[idx] = entry;
    else docLeadsEntries.push(entry);
  } catch (_) {}
}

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
      existing.detectedAt = new Date().toISOString();
    } else {
      const CHARS = 'abcdefghijkmnpqrstuvwxyz23456789';
      let id = 'uq-';
      for (let i = 0; i < 6; i++) id += CHARS[Math.floor(Math.random() * CHARS.length)];
      uqData.items.push({
        id, docId: entry.docId, docName: entry.docId, direction: 'doc-leads',
        status: 'pending', groupId: null, detectedAt: new Date().toISOString(),
        resolvedAt: null, codeDate: null, docDate: entry.editedAt,
        changedFiles: [], docDiff: null, resolution: null,
      });
    }
  }
  const stateDir = path.join(lassoDir, '.state');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(uqFile, JSON.stringify(uqData, null, 2) + '\\n', 'utf8');
} catch (_) {}

// Update doc-side cache
try {
  let existingCache = {};
  try { existingCache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch (_) {}
  existingCache.diffHash = diffHash;
  existingCache.checkedAt = new Date().toISOString();
  fs.writeFileSync(cacheFile, JSON.stringify(existingCache, null, 2) + '\\n', 'utf8');
} catch (_) {}

// Phase 2: Code-leads-doc detection
try {
  const refsFile = path.join(lassoDir, 'refs.json');
  if (!fs.existsSync(refsFile)) process.exit(0);

  const refsData = JSON.parse(fs.readFileSync(refsFile, 'utf8'));
  const byFile = refsData.byFile || {};

  // Read lastSyncCommit from local sync-state (gitignored)
  let lastSyncCommit = null;
  try {
    const syncStatePath = path.join(lassoDir, '.state', 'sync-state.json');
    if (fs.existsSync(syncStatePath)) {
      const syncState = JSON.parse(fs.readFileSync(syncStatePath, 'utf8'));
      lastSyncCommit = syncState.lastSyncCommit || null;
    }
  } catch (_) {}
  if (!lastSyncCommit) lastSyncCommit = refsData.lastSyncCommit || null;

  if (!lastSyncCommit) process.exit(0);
  if (Object.keys(byFile).length === 0) process.exit(0);

  let codeChangedFiles = [];
  try {
    const codeOut = execFileSync('git', ['diff', '--name-only', lastSyncCommit + '..HEAD'],
      { cwd: projectRoot, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    codeChangedFiles = codeOut ? codeOut.split('\n').filter(Boolean) : [];
  } catch (_) {
    process.exit(0);
  }

  if (codeChangedFiles.length === 0) process.exit(0);

  const codeDiffHash = String(codeChangedFiles.length) + ':' + codeChangedFiles.slice(0, 20).join(',').slice(0, 200);

  try {
    const cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (cache.codeDiffHash === codeDiffHash) process.exit(0);
  } catch (_) {}

  const affectedDocs = new Map();
  for (const changedFile of codeChangedFiles) {
    const nuggetIds = byFile[changedFile];
    if (!nuggetIds || !Array.isArray(nuggetIds)) continue;
    for (const docId of nuggetIds) {
      if (!affectedDocs.has(docId)) affectedDocs.set(docId, []);
      affectedDocs.get(docId).push(changedFile);
    }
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

  try {
    let existingCache2 = {};
    try { existingCache2 = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch (_) {}
    existingCache2.codeDiffHash = codeDiffHash;
    existingCache2.codeCheckedAt = new Date().toISOString();
    fs.writeFileSync(cacheFile, JSON.stringify(existingCache2, null, 2) + '\\n', 'utf8');
  } catch (_) {}
} catch (_) {}

// ── Phase 3: Auto-resolve completed plans and revisions ─────────────

try {
  function extractPlanStatus(c) {
    const m = c.match(/^>\\s+\\*\\*Status:\\*\\*\\s+([\\w-]+)/m);
    return m ? m[1] : null;
  }

  function resolveFile(filePath, src) {
    let c = fs.readFileSync(filePath, 'utf8');
    c = c.replace(/^(>\\s+\\*\\*Status:\\*\\*)\\s+pending/m, '$1 done');
    const ts = new Date().toISOString();
    c = c.replace(/^(>\\s+\\*\\*Status:\\*\\*\\s+done)/m, '$1\\n> **Resolved:** ' + ts + '\\n> **Resolved By:** ' + src);
    fs.writeFileSync(filePath, c, 'utf8');
    return c;
  }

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

        // Normalize date-only timestamps for git --after (exclusive boundary)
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
