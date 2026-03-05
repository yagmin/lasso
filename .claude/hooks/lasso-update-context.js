#!/usr/bin/env node
'use strict';

/**
 * Lasso SessionStart hook — unified pending update + plan + revision injection.
 *
 * At the start of each Claude Code conversation:
 * 1. Reads update-queue.json for pending items → summarizes groups
 * 2. Scans .lasso/plans/ for pending plans → injects content
 * 3. Scans .lasso/revisions/ for pending revisions → injects content (backward compat)
 *
 * Input (stdin): Claude Code hook payload JSON (expects payload.cwd)
 * Output (stdout): Pending update summary + plan/revision content, or empty
 * Exit 0 always — never blocks session start.
 */

const fs = require('fs');
const path = require('path');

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

function main(payload) {
  let cwd;
  try {
    cwd = payload.cwd || process.cwd();
  } catch (_) {
    cwd = process.cwd();
  }

  const lassoDir = findLassoDir(cwd);
  if (!lassoDir) process.exit(0);

  const noSync = isNoSync(lassoDir);
  const projectRoot = path.dirname(lassoDir);
  const parts = [];

  // 1. Update queue summary (skip in no sync mode)
  if (!noSync) {
    const queueSummary = buildQueueSummary(lassoDir);
    if (queueSummary) parts.push(queueSummary);
  }

  // 2. Pending plans (with inline resolution)
  const plansText = buildPlans(lassoDir, projectRoot);
  if (plansText) parts.push(plansText);

  // 3. Pending revisions (backward compat, with inline resolution)
  const revisionsText = buildRevisions(lassoDir);
  if (revisionsText) parts.push(revisionsText);

  if (parts.length > 0) {
    process.stdout.write(parts.join('\n\n'));
  }
  process.exit(0);
}

// ── Update Queue Summary ─────────────────────────────────────────────────

function buildQueueSummary(lassoDir) {
  const queuePath = path.join(lassoDir, '.state', 'update-queue.json');
  try {
    const data = JSON.parse(fs.readFileSync(queuePath, 'utf8'));
    if (!data || !Array.isArray(data.items)) return null;

    const pending = data.items.filter(
      i => i.status === 'pending' || i.status === 'grouped' || i.status === 'in-progress'
    );
    if (pending.length === 0) return null;

    const pendingGroups = (data.groups || []).filter(g => g.status === 'pending');

    const lines = [];
    lines.push(`[Lasso] ${pending.length} pending update${pending.length === 1 ? '' : 's'} — run /lasso-update to resolve`);

    if (pendingGroups.length > 0) {
      lines.push('');
      for (const group of pendingGroups) {
        const items = group.itemIds
          .map(id => data.items.find(i => i.id === id))
          .filter(Boolean);
        const docList = items.map(i => `${i.docId} ${i.docName}`).join(', ');
        lines.push(`  [${group.action}] ${group.label}: ${docList}`);
      }
    } else {
      // Show ungrouped items
      const byDirection = {};
      for (const item of pending) {
        const dir = item.direction || 'unknown';
        if (!byDirection[dir]) byDirection[dir] = [];
        byDirection[dir].push(item);
      }
      lines.push('');
      for (const [dir, items] of Object.entries(byDirection)) {
        const label = { 'code-leads': 'stale from code', 'doc-leads': 'edited docs', 'both': 'both changed' }[dir] || dir;
        lines.push(`  ${items.length} ${label}: ${items.map(i => i.docId).join(', ')}`);
      }
    }

    return lines.join('\n');
  } catch (_) {
    return null;
  }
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

// ── Plans ───────────────────────────────────────────────────────────────

function buildPlans(lassoDir, projectRoot) {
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

  // Attempt inline resolution before collecting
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
  const divider = '─'.repeat(60);
  const parts = [];

  if (pending.length <= 3) {
    parts.push(
      `[Lasso] ${pending.length} pending plan${pending.length === 1 ? '' : 's'} — review before implementing:\n`
    );
    for (const plan of pending) {
      parts.push(`\n${divider}\n📋 ${plan.file}\n${divider}\n${plan.content.trimEnd()}\n`);
    }
  } else {
    const primary = pending[0];
    const rest = pending.slice(1);
    parts.push(
      `[Lasso] ${pending.length} pending plans — showing most recent. Others: ${rest.map(p => p.file).join(', ')}\n`
    );
    parts.push(`\n${divider}\n📋 ${primary.file}\n${divider}\n${primary.content.trimEnd()}\n`);
  }

  parts.push(lifecycleDirective(pending, 'plan'));
  return parts.join('');
}

// ── Revisions (backward compat) ─────────────────────────────────────────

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

  // Attempt inline resolution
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
  return formatRevisions(pending);
}

function formatRevisions(pending) {
  const divider = '─'.repeat(60);
  const parts = [];

  if (pending.length <= 3) {
    parts.push(
      `[Lasso] ${pending.length} pending revision${pending.length === 1 ? '' : 's'} — stale docs need updating:\n`
    );
    for (const plan of pending) {
      parts.push(`\n${divider}\n🔄 ${plan.file}\n${divider}\n${plan.content.trimEnd()}\n`);
    }
  } else {
    const primary = pending[0];
    const rest = pending.slice(1);
    parts.push(
      `[Lasso] ${pending.length} pending revisions — showing most recent. Others: ${rest.map(p => p.file).join(', ')}\n`
    );
    parts.push(`\n${divider}\n🔄 ${primary.file}\n${divider}\n${primary.content.trimEnd()}\n`);
  }

  parts.push(lifecycleDirective(pending, 'revision'));
  return parts.join('');
}

// ── Shared Helpers ──────────────────────────────────────────────────────

function lifecycleDirective(pending, type) {
  const filePaths = pending.map(p => p.path);
  const fileList = filePaths.map(f => `  - \`${f}\``).join('\n');
  const label = type === 'plan' ? 'Plan' : 'Revision';

  return [
    '',
    '─'.repeat(60),
    `⚙️  ${label} Lifecycle — Auto-Resolution`,
    '─'.repeat(60),
    '',
    `${label}s are automatically resolved when Lasso detects the work is complete.`,
    'This happens during `lasso update`, `/lasso-update`, or at session start.',
    '',
    `If a ${type} is NOT auto-resolved, it may indicate incomplete work.`,
    `Review the ${type === 'plan' ? 'Verification Criteria' : 'Stale Documents list'} to identify remaining work.`,
    '',
    `Pending ${type} files:`,
    fileList,
    ''
  ].join('\n');
}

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
    const lastSync = refsData.lastSyncCommit;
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
  cleanUpdateQueue(lassoDir, meta.sourceDocIds);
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
  cleanUpdateQueue(lassoDir, meta.staleDocIds);
}

function cleanUpdateQueue(lassoDir, docIds) {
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
