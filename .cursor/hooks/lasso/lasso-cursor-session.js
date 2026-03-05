#!/usr/bin/env node
'use strict';

/**
 * Lasso Cursor sessionStart hook — combined context injection.
 *
 * At the start of each Cursor session, this hook:
 * 1. Emits compact orientation index with doc stats, keywords, and lasso find instructions
 * 2. Reports status (pending manual edits + stale docs)
 * 3. Injects pending plan content
 * 4. Injects pending revision content
 * 5. Spawns background change detection (doc + code edits)
 *
 * Reads JSON from stdin, outputs JSON to stdout with { additional_context, continue: true }.
 * Exit 0 always — never blocks session start.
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

function main(payload) {
  const cwd = payload.cwd || process.cwd();

  const lassoDir = findLassoDir(cwd);
  if (!lassoDir) {
    process.stdout.write(JSON.stringify({ continue: true }));
    process.exit(0);
  }

  const projectRoot = path.dirname(lassoDir);
  const parts = [];
  const noSync = isNoSync(lassoDir);

  // 1. Compact orientation index with doc stats, keywords, and search instructions
  const indexText = buildCompactIndex(lassoDir, noSync);
  if (indexText) parts.push(indexText);

  // 2. Status — pending edits summary (skip in no sync mode)
  if (!noSync) {
    const statusText = buildStatus(lassoDir);
    if (statusText) parts.push(statusText);
  }

  // 3. Plans — pending plan injection
  const plansText = buildPlans(lassoDir);
  if (plansText) parts.push(plansText);

  // 4. Revisions — pending revision injection
  const revisionsText = buildRevisions(lassoDir);
  if (revisionsText) parts.push(revisionsText);

  // 5. Notify — spawn background change detection (skip in no sync mode)
  if (!noSync) {
    spawnChangeDetection(lassoDir, projectRoot);
  }

  if (parts.length === 0) {
    process.stdout.write(JSON.stringify({ continue: true }));
  } else {
    process.stdout.write(JSON.stringify({
      additional_context: parts.join('\n\n'),
      continue: true,
    }));
  }
  process.exit(0);
}

// ── Compact Index ────────────────────────────────────────────────────────

function buildCompactIndex(lassoDir, noSync = false) {
  try {
    // Count docs by type
    const counts = { n: 0, p: 0, t: 0, c: 0 };
    const allDocs = [];

    for (const [sub, prefix] of [['nuggets', 'n'], ['processes', 'p'], ['tools', 't'], ['contexts', 'c']]) {
      const dir = path.join(lassoDir, sub);
      if (!fs.existsSync(dir)) continue;
      const files = fs.readdirSync(dir).filter(f => f.endsWith('.md'));
      counts[prefix] = files.length;
      for (const f of files) {
        const id = f.replace('.md', '');
        try {
          const content = fs.readFileSync(path.join(dir, f), 'utf8');
          const keywords = extractField(content, 'Keywords');
          allDocs.push({ id, keywords: keywords || '' });
        } catch (_) {
          allDocs.push({ id, keywords: '' });
        }
      }
    }

    const total = counts.n + counts.p + counts.t + counts.c;
    if (total === 0) return null;

    // Get last sync date (skip in no sync mode)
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
        `${kw}\u2192[${ids.join(',')}]`
      );
      lines.push(`Keywords: ${kwEntries.join(', ')}`);
      if (!isSmall && sortedKeywords.length > 20) {
        lines.push(`  (${sortedKeywords.length - 20} more keywords \u2014 use \`lasso find <query>\` to search)`);
      }
    }

    lines.push('');
    lines.push('Search documentation in terminal:');
    lines.push('  lasso find <query>             \u2014 search docs by keyword (e.g. "lasso find authentication")');
    if (!noSync) {
      lines.push('  lasso find --file <path>       \u2014 find docs covering a source file');
    }
    lines.push('  lasso find --related <id>      \u2014 trace cross-references from a doc');
    lines.push('  lasso find <query> --json      \u2014 machine-readable output');
    lines.push('');
    lines.push('Open the document browser with `lasso browse` (http://localhost:8383).');
    lines.push('Read full docs at .lasso/nuggets/<id>.md, .lasso/processes/<id>.md, etc.');

    return lines.join('\n');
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

// ── Status ──────────────────────────────────────────────────────────────

function buildStatus(lassoDir) {
  let pendingCount = 0;
  const queueFile = path.join(lassoDir, '.state', 'update-queue.json');
  try {
    const data = JSON.parse(fs.readFileSync(queueFile, 'utf8'));
    if (data && Array.isArray(data.items)) {
      pendingCount = data.items.filter(
        i => i.status === 'pending' || i.status === 'grouped' || i.status === 'in-progress'
      ).length;
    }
  } catch (_) {}

  if (pendingCount === 0) return null;

  return `[Lasso Status] ${pendingCount} pending update${pendingCount === 1 ? '' : 's'} — run /lasso-update`;
}

// ── Plans ───────────────────────────────────────────────────────────────

function buildPlans(lassoDir) {
  const plansDir = path.join(lassoDir, 'plans');
  if (!fs.existsSync(plansDir)) return null;

  let entries;
  try {
    entries = fs.readdirSync(plansDir);
  } catch (_) {
    return null;
  }

  const mdFiles = entries
    .filter(f => f.endsWith('.md'))
    .map(f => path.join(plansDir, f));

  // Attempt inline resolution before collecting pending plans
  const projectRoot = path.dirname(lassoDir);
  for (const filePath of mdFiles) {
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      if (extractStatus(content) !== 'pending') continue;
      const meta = parsePlanMetaInline(content);
      if (meta.generated && meta.codeFiles.length > 0) {
        if (checkPlanResolvedInline(meta, projectRoot, lassoDir)) {
          resolvePlanInline(filePath, lassoDir, 'hook');
        }
      }
    } catch (_) {}
  }

  const pending = [];
  for (const filePath of mdFiles) {
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      if (extractStatus(content) === 'pending') {
        pending.push({ file: path.basename(filePath), path: filePath, content });
      }
    } catch (_) {}
  }

  if (pending.length === 0) return null;

  pending.sort((a, b) => b.file.localeCompare(a.file));
  return formatPlans(pending);
}

function formatPlans(pending) {
  const divider = '\u2500'.repeat(60);
  const parts = [];

  if (pending.length <= 3) {
    parts.push(
      `[Lasso] ${pending.length} pending plan${pending.length === 1 ? '' : 's'} \u2014 review before implementing:\n`
    );
    for (const plan of pending) {
      parts.push(`\n${divider}\n${plan.file}\n${divider}\n${plan.content.trimEnd()}\n`);
    }
  } else {
    const primary = pending[0];
    const rest = pending.slice(1);
    parts.push(
      `[Lasso] ${pending.length} pending plans \u2014 showing most recent. Others: ${rest.map(p => p.file).join(', ')}\n`
    );
    parts.push(`\n${divider}\n${primary.file}\n${divider}\n${primary.content.trimEnd()}\n`);
  }

  parts.push(planLifecycleDirective(pending));
  return parts.join('');
}

function planLifecycleDirective(pending) {
  const filePaths = pending.map(p => p.path);
  const fileList = filePaths.map(f => `  - \`${f}\``).join('\n');

  return [
    '',
    '\u2500'.repeat(60),
    'Plan Lifecycle \u2014 Auto-Resolution',
    '\u2500'.repeat(60),
    '',
    'Plans are automatically resolved when Lasso detects the work is complete.',
    'This happens during `lasso update`, `/lasso-update`, or at session start.',
    '',
    'If a plan is NOT auto-resolved, it may indicate incomplete implementation.',
    'Review the Verification Criteria to identify remaining work.',
    '',
    'Pending plan files:',
    fileList,
    ''
  ].join('\n');
}

// ── Revisions ───────────────────────────────────────────────────────────

function buildRevisions(lassoDir) {
  const revisionsDir = path.join(lassoDir, 'revisions');
  if (!fs.existsSync(revisionsDir)) return null;

  let entries;
  try {
    entries = fs.readdirSync(revisionsDir);
  } catch (_) {
    return null;
  }

  const mdFiles = entries
    .filter(f => f.endsWith('.md'))
    .map(f => path.join(revisionsDir, f));

  // Attempt inline resolution before collecting pending revisions
  for (const filePath of mdFiles) {
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      if (extractStatus(content) !== 'pending') continue;
      const meta = parseRevisionMetaInline(content);
      if (meta.generated && meta.staleDocIds.length > 0) {
        if (checkRevisionResolvedInline(meta, lassoDir)) {
          resolveRevisionInline(filePath, lassoDir, 'hook');
        }
      }
    } catch (_) {}
  }

  const pending = [];
  for (const filePath of mdFiles) {
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      if (extractStatus(content) === 'pending') {
        pending.push({ file: path.basename(filePath), path: filePath, content });
      }
    } catch (_) {}
  }

  if (pending.length === 0) return null;

  pending.sort((a, b) => b.file.localeCompare(a.file));
  return formatRevisions(pending, lassoDir);
}

function formatRevisions(pending, lassoDir) {
  const divider = '\u2500'.repeat(60);
  const parts = [];

  if (pending.length <= 3) {
    parts.push(
      `[Lasso] ${pending.length} pending revision${pending.length === 1 ? '' : 's'} \u2014 stale docs need updating:\n`
    );
    for (const plan of pending) {
      parts.push(`\n${divider}\n${plan.file}\n${divider}\n${plan.content.trimEnd()}\n`);
    }
  } else {
    const primary = pending[0];
    const rest = pending.slice(1);
    parts.push(
      `[Lasso] ${pending.length} pending revisions \u2014 showing most recent. Others: ${rest.map(p => p.file).join(', ')}\n`
    );
    parts.push(`\n${divider}\n${primary.file}\n${divider}\n${primary.content.trimEnd()}\n`);
  }

  parts.push(revisionLifecycleDirective(pending, lassoDir));
  return parts.join('');
}

function revisionLifecycleDirective(pending, lassoDir) {
  const filePaths = pending.map(p => p.path);
  const fileList = filePaths.map(f => `  - \`${f}\``).join('\n');

  return [
    '',
    '\u2500'.repeat(60),
    'Revision Lifecycle \u2014 Auto-Resolution',
    '\u2500'.repeat(60),
    '',
    'Revisions are automatically resolved when Lasso detects the work is complete.',
    'This happens during `lasso update`, `/lasso-update`, or at session start.',
    '',
    'If a revision is NOT auto-resolved, it may indicate incomplete revisions.',
    'Review the Stale Documents list to identify remaining work.',
    '',
    'Pending revision plan files:',
    fileList,
    ''
  ].join('\n');
}

// ── Change Detection (background) ───────────────────────────────────────

function spawnChangeDetection(lassoDir, projectRoot) {
  const lassoRelPath = path.relative(projectRoot, lassoDir);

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

    // Capture git diff for removal detection
    let diff = null;
    try {
      diff = execFileSync('git', ['diff', 'HEAD', '--', filePath],
        { cwd: projectRoot, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
      if (!diff) {
        diff = execFileSync('git', ['diff', '--cached', '--', filePath],
          { cwd: projectRoot, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
      }
      // Truncate large diffs to keep state file manageable
      if (diff && diff.length > 8000) diff = diff.slice(0, 8000);
    } catch (_) {}

    const editedAt = new Date().toISOString();
    const idx = docLeadsEntries.findIndex(e => e.docId === docId);
    const entry = { docId, editedAt, diff: diff || null };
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
`;
}

// ── Shared Utilities ────────────────────────────────────────────────────

function extractStatus(content) {
  const match = content.match(/^>\s+\*\*Status:\*\*\s+([\w-]+)/m);
  return match ? match[1] : null;
}

// ── Inline Resolution Helpers ────────────────────────────────────────

function parsePlanMetaInline(content) {
  let generated = null;
  const genMatch = content.match(/^>\s+\*\*Generated:\*\*\s+(.+)$/m);
  if (genMatch) generated = genMatch[1].trim();

  const sourceDocIds = [];
  const srcMatch = content.match(/^>\s+\*\*Source Documents:\*\*\s+(.+)$/m);
  if (srcMatch) {
    sourceDocIds.push(...srcMatch[1].split(',').map(s => s.trim()).filter(Boolean).filter(id => /^[nptc]-[a-z0-9]{6}$/.test(id)));
  }

  const codeFiles = [];
  const codeSection = content.match(/## Code Changes Required\n([\s\S]*?)(?=\n## |\n$|$)/);
  if (codeSection) {
    const fileMatches = codeSection[1].matchAll(/^### (.+)$/gm);
    for (const m of fileMatches) {
      // Strip backticks and bold markers that LLMs commonly add
      const fp = m[1].trim().replace(/^[`*]+|[`*]+$/g, '');
      if (fp && !fp.startsWith('#')) codeFiles.push(fp);
    }
  }

  return { generated, sourceDocIds, codeFiles };
}

function normalizeTimestampForGitInline(timestamp) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(timestamp)) {
    const d = new Date(timestamp + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  }
  return timestamp;
}

function checkPlanResolvedInline(meta, projectRoot, lassoDir) {
  const { execFileSync } = require('child_process');

  let hasCommitAfter = false;
  const afterTs = normalizeTimestampForGitInline(meta.generated);
  for (const codeFile of meta.codeFiles) {
    try {
      const out = execFileSync(
        'git',
        ['log', '--after=' + afterTs, '--oneline', '--', codeFile],
        { cwd: projectRoot, encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'] }
      ).trim();
      if (out.length > 0) { hasCommitAfter = true; break; }
    } catch (_) {}
  }
  if (!hasCommitAfter) return false;

  try {
    const refsData = JSON.parse(fs.readFileSync(path.join(lassoDir, 'refs.json'), 'utf8'));
    const byFile = refsData.byFile || {};
    // Read lastSyncCommit from local sync-state (gitignored)
    let lastSync = null;
    try {
      const syncStatePath = path.join(lassoDir, '.state', 'sync-state.json');
      if (fs.existsSync(syncStatePath)) {
        const syncState = JSON.parse(fs.readFileSync(syncStatePath, 'utf8'));
        lastSync = syncState.lastSyncCommit || null;
      }
    } catch (_) {}
    if (!lastSync) lastSync = refsData.lastSyncCommit;
    if (!lastSync) return false;

    let changedFiles = [];
    try {
      const out = execFileSync(
        'git',
        ['diff', '--name-only', lastSync + '..HEAD'],
        { cwd: projectRoot, encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'] }
      ).trim();
      changedFiles = out ? out.split('\n').filter(Boolean) : [];
    } catch (_) { return false; }

    const staleIds = new Set();
    for (const f of changedFiles) {
      const ids = byFile[f];
      if (ids && Array.isArray(ids)) ids.forEach(id => staleIds.add(id));
    }

    for (const docId of meta.sourceDocIds) {
      if (staleIds.has(docId)) return false;
    }
  } catch (_) { return false; }

  return true;
}

function cleanUpdateQueueInline(lassoDir, docIds) {
  if (!docIds || docIds.length === 0) return;
  const queuePath = path.join(lassoDir, '.state', 'update-queue.json');
  try {
    const data = JSON.parse(fs.readFileSync(queuePath, 'utf8'));
    if (!data || !Array.isArray(data.items)) return;
    const idSet = new Set(docIds);
    let changed = false;
    for (const item of data.items) {
      if (idSet.has(item.docId) && item.status !== 'resolved') {
        item.status = 'resolved';
        item.resolvedAt = new Date().toISOString();
        item.resolution = 'auto-resolved';
        changed = true;
      }
    }
    if (changed) {
      fs.writeFileSync(queuePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
    }
  } catch (_) {}
}

function resolvePlanInline(planPath, lassoDir, source) {
  let content = fs.readFileSync(planPath, 'utf8');
  content = content.replace(/^(>\s+\*\*Status:\*\*)\s+pending/m, '$1 done');
  const resolvedTs = new Date().toISOString();
  content = content.replace(
    /^(>\s+\*\*Status:\*\*\s+done)/m,
    `$1\n> **Resolved:** ${resolvedTs}\n> **Resolved By:** ${source}`
  );
  fs.writeFileSync(planPath, content, 'utf8');

  const meta = parsePlanMetaInline(content);
  if (meta.sourceDocIds.length > 0) {
    cleanUpdateQueueInline(lassoDir, meta.sourceDocIds);
  }
}

function parseRevisionMetaInline(content) {
  let generated = null;
  const genMatch = content.match(/^>\s+Generated:\s+(.+)$/m);
  if (genMatch) generated = genMatch[1].trim();

  const staleDocIds = [];
  const staleMatch = content.match(/^>\s+\*\*Stale Documents:\*\*\s+(.+)$/m);
  if (staleMatch) {
    staleDocIds.push(...staleMatch[1].split(',').map(s => s.trim()).filter(Boolean).filter(id => /^[nptc]-[a-z0-9]{6}$/.test(id)));
  }

  return { generated, staleDocIds };
}

function checkRevisionResolvedInline(meta, lassoDir) {
  const historyPath = path.join(lassoDir, 'doc-history.json');
  let historyData;
  try {
    historyData = JSON.parse(fs.readFileSync(historyPath, 'utf8'));
  } catch (_) { return false; }

  const generatedTime = new Date(meta.generated).getTime();
  if (isNaN(generatedTime)) return false;

  for (const docId of meta.staleDocIds) {
    const doc = historyData.documents && historyData.documents[docId];
    if (!doc || !doc.revisions || doc.revisions.length === 0) return false;
    const latestRevision = doc.revisions[doc.revisions.length - 1];
    const revisionTime = new Date(latestRevision.date).getTime();
    if (isNaN(revisionTime) || revisionTime <= generatedTime) return false;
  }

  return true;
}

function resolveRevisionInline(revisionPath, lassoDir, source) {
  let content = fs.readFileSync(revisionPath, 'utf8');
  content = content.replace(/^(>\s+\*\*Status:\*\*)\s+pending/m, '$1 done');
  const resolvedTs = new Date().toISOString();
  content = content.replace(
    /^(>\s+\*\*Status:\*\*\s+done)/m,
    `$1\n> **Resolved:** ${resolvedTs}\n> **Resolved By:** ${source}`
  );
  fs.writeFileSync(revisionPath, content, 'utf8');

  const meta = parseRevisionMetaInline(content);
  if (meta.staleDocIds.length > 0) {
    cleanUpdateQueueInline(lassoDir, meta.staleDocIds);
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
