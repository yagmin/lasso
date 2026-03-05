#!/usr/bin/env node
'use strict';

/**
 * Lasso PreToolUse hook — automatic context injection for tracked files.
 *
 * When Claude Code reads or edits a file, this hook checks refs.json byFile
 * and injects a compact summary of any matching Lasso documents.
 *
 * Session deduplication: once a doc summary has been injected, it won't be
 * re-injected for subsequent file accesses in the same session. The session
 * tracking file (.lasso/.state/.session-{id}.json) is reset at SessionStart
 * by lasso-notify.js.
 *
 * Always injects compact ~6-line summaries per doc.
 *
 * Input (stdin): Claude Code hook payload JSON
 * Output (stdout): Lasso document summary/content for matched docs, or empty
 * Exit 0 always — never blocks the tool call.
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
  const filePath = payload.tool_input?.file_path;
  if (!filePath || !path.isAbsolute(filePath)) process.exit(0);

  const toolName = payload.tool_name || '';
  const isWriteOrEdit = toolName === 'Edit' || toolName === 'Write';

  const lassoDir = findLassoDir(filePath);
  if (!lassoDir) process.exit(0);

  if (isNoSync(lassoDir)) process.exit(0);

  const refsPath = path.join(lassoDir, 'refs.json');
  if (!fs.existsSync(refsPath)) process.exit(0);

  let refs;
  try {
    refs = JSON.parse(fs.readFileSync(refsPath, 'utf8'));
  } catch (_) {
    process.exit(0);
  }

  const byFile = refs.byFile || {};
  const projectRoot = path.dirname(lassoDir);
  const relPath = path.relative(projectRoot, filePath);

  const docIds = (byFile[relPath] || []).filter(id => !isDocDraft(lassoDir, id));
  if (docIds.length === 0) process.exit(0);

  // Session deduplication: filter out already-injected docs
  // Use session-scoped filename matching $CLAUDE_SESSION_ID or most recent
  const sessionPath = resolveSessionPath(lassoDir);
  const sessionData = loadSessionData(sessionPath);
  const injected = sessionData.injected;
  const crossRefPrompted = sessionData.crossRefPrompted;
  const intentKeywords = sessionData.intentKeywords;
  const assertionInjectedFiles = sessionData.assertionInjectedFiles;
  const newDocIds = docIds.filter(id => !injected.has(id));

  // Load staleness data from update-queue
  const stalenessMap = loadStalenessMap(lassoDir);

  // Emit doc summaries for new (not yet injected) docs
  if (newDocIds.length > 0) {
    if (intentKeywords && intentKeywords.length > 0) {
      emitSummaryWithRelevanceGate(lassoDir, relPath, newDocIds, intentKeywords, stalenessMap);
    } else {
      emitSummary(lassoDir, relPath, newDocIds, stalenessMap);
    }

    // Record newly injected doc IDs
    for (const id of newDocIds) injected.add(id);
  }

  // Assertion injection for this file
  emitAssertions(lassoDir, relPath, sessionData, intentKeywords, stalenessMap);

  // Cross-reference prompt on Edit/Write
  if (isWriteOrEdit) {
    const uncheckedDocIds = docIds.filter(id => !crossRefPrompted.has(id));
    if (uncheckedDocIds.length > 0) {
      const manifest = parseManifestLite(lassoDir);
      const crossRefParts = [];
      for (const docId of uncheckedDocIds) {
        const related = findRelatedDocs(docId, manifest, refs, lassoDir);
        if (related.length > 0) {
          crossRefParts.push(`[Lasso] \u26a0 Editing tracked file. Doc ${docId} has cross-refs: ${related.join(', ')}.`);
          crossRefParts.push(`  Run \`lasso find --related ${docId}\` to check constraints before modifying.`);
        }
        crossRefPrompted.add(docId);
      }
      if (crossRefParts.length > 0) {
        process.stdout.write('\n' + crossRefParts.join('\n') + '\n');
      }
    }
  }

  saveSessionData(sessionPath, injected, crossRefPrompted, intentKeywords, assertionInjectedFiles);

  process.exit(0);
}

// ── Staleness helpers ─────────────────────────────────────────────────────

/**
 * Load update-queue.json and return a Map<docId, { direction, changedFiles }>
 * for non-resolved items (pending, grouped, in-progress).
 */
function loadStalenessMap(lassoDir) {
  const queuePath = path.join(lassoDir, '.state', 'update-queue.json');
  try {
    const data = JSON.parse(fs.readFileSync(queuePath, 'utf8'));
    const map = new Map();
    for (const item of (data.items || [])) {
      if (item.status === 'resolved' || item.status === 'skipped') continue;
      map.set(item.docId, {
        direction: item.direction,
        changedFiles: item.changedFiles || [],
      });
    }
    return map;
  } catch (_) {
    return new Map();
  }
}

/**
 * Format a staleness warning line based on direction.
 */
function formatStalenessWarning(staleInfo) {
  switch (staleInfo.direction) {
    case 'code-leads': {
      const files = staleInfo.changedFiles.length > 0
        ? ` Changed: ${staleInfo.changedFiles.join(', ')}`
        : '';
      return `\u26a0 STALE (code changed) \u2014 trust source code over this doc.${files}`;
    }
    case 'doc-leads':
      return '\u26a0 STALE (doc edited) \u2014 doc may describe intended changes not yet in code.';
    case 'both':
      return '\u26a0 STALE (doc+code diverged) \u2014 both changed independently. Read both carefully.';
    default:
      return null;
  }
}

// ── Assertion injection ───────────────────────────────────────────────────

// Module-level cache for assertions.json (mtime-checked)
let _assertionsCache = null;
let _assertionsCacheMtime = 0;

function loadAssertionsCached(lassoDir) {
  const filePath = path.join(lassoDir, 'assertions.json');
  try {
    const stat = fs.statSync(filePath);
    if (_assertionsCache && stat.mtimeMs === _assertionsCacheMtime) {
      return _assertionsCache;
    }
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    _assertionsCache = data;
    _assertionsCacheMtime = stat.mtimeMs;
    return data;
  } catch (_) {
    return null;
  }
}

/**
 * Emit assertion lines for a file being accessed.
 * Shows status indicators and deduplicates per-session.
 */
function emitAssertions(lassoDir, relPath, sessionData, intentKeywords, stalenessMap) {
  const assertionInjectedFiles = sessionData.assertionInjectedFiles;

  // Skip if already injected for this file in this session
  if (assertionInjectedFiles.has(relPath)) return;

  const data = loadAssertionsCached(lassoDir);
  if (!data || !data.byFile) return;

  const assertionIds = data.byFile[relPath];
  if (!assertionIds || assertionIds.length === 0) return;

  // Determine which assertions to show based on relevance gating
  const docPassedGate = !intentKeywords || intentKeywords.length === 0;
  const assertions = [];

  for (const id of assertionIds) {
    const assertion = data.assertions[id];
    if (!assertion) continue;
    if (assertion.docId && isDocDraft(lassoDir, assertion.docId)) continue;

    if (docPassedGate) {
      // No relevance gate or doc passed — show all assertions
      assertions.push({ id, ...assertion });
    } else {
      // Doc didn't pass relevance gate — only show stale/invalid as warnings
      if (assertion.status === 'stale' || assertion.status === 'invalid') {
        assertions.push({ id, ...assertion });
      }
    }
  }

  if (assertions.length === 0) return;

  // Cap at 10 assertions per file
  const capped = assertions.slice(0, 10);

  const statusIcon = {
    valid: '\u2713',
    stale: '\u26a0',
    invalid: '\u2717',
    unvalidated: '?',
  };

  const lines = [`[Lasso] Assertions for ${relPath}:`];
  for (const a of capped) {
    const icon = statusIcon[a.status] || '?';
    const truncText = a.text.length > 80 ? a.text.slice(0, 77) + '...' : a.text;
    lines.push(`  ${icon} "${truncText}" (${a.docId}, ${a.status})`);
  }

  if (assertions.length > 10) {
    lines.push(`  ... and ${assertions.length - 10} more`);
  }

  process.stdout.write('\n' + lines.join('\n') + '\n');

  // Mark as injected for this file
  assertionInjectedFiles.add(relPath);
}

// ── Summary mode ──────────────────────────────────────────────────────────

function emitSummary(lassoDir, relPath, docIds, stalenessMap) {
  const refs = JSON.parse(fs.readFileSync(path.join(lassoDir, 'refs.json'), 'utf8'));
  const manifest = parseManifestLite(lassoDir);
  const parts = [];

  for (const docId of docIds) {
    const docPath = findDocPath(lassoDir, docId);
    if (!docPath) continue;

    let content;
    try {
      content = fs.readFileSync(docPath, 'utf8');
    } catch (_) {
      continue;
    }

    const name = extractField(content, 'Name') || extractTitle(content) || docId;
    const summary = extractField(content, 'Summary') || extractField(content, 'Purpose') || '';
    const keywords = extractField(content, 'Keywords') || '';
    const relDocPath = path.relative(path.dirname(lassoDir), docPath);

    // Find related docs from manifest
    const related = findRelatedDocs(docId, manifest, refs, lassoDir);

    // Extract section names from ## headers
    const sectionNames = [];
    const sectionRegex = /^## (.+)$/gm;
    let secMatch;
    while ((secMatch = sectionRegex.exec(content)) !== null) {
      sectionNames.push(secMatch[1].trim());
    }

    const lines = [`[Lasso] Doc ${docId} covers ${relPath}:`];
    const staleInfo = stalenessMap && stalenessMap.get(docId);
    if (staleInfo) {
      const warning = formatStalenessWarning(staleInfo);
      if (warning) lines.push(`  ${warning}`);
    }
    lines.push(`  Name: ${name}`);
    if (summary) lines.push(`  Summary: ${summary}`);
    if (keywords) lines.push(`  Keywords: ${keywords}`);
    if (sectionNames.length > 0) lines.push(`  Sections: ${sectionNames.join(', ')}`);
    if (related.length > 0) lines.push(`  Related: ${related.join(', ')}`);
    lines.push(`  Full doc: ${relDocPath}`);
    lines.push(`  Read section: lasso find --doc ${docId} --section "<name>"`);

    parts.push(lines.join('\n'));
  }

  if (parts.length === 0) return;

  // Append refs note (derived from git)
  const refsNote = getRefsNote(lassoDir);
  if (refsNote) parts.push(refsNote);

  process.stdout.write(parts.join('\n\n') + '\n');
}

// ── Summary mode with relevance gate ──────────────────────────────────────

function emitSummaryWithRelevanceGate(lassoDir, relPath, docIds, intentKeywords, stalenessMap) {
  const refs = JSON.parse(fs.readFileSync(path.join(lassoDir, 'refs.json'), 'utf8'));
  const manifest = parseManifestLite(lassoDir);
  const parts = [];

  for (const docId of docIds) {
    const docPath = findDocPath(lassoDir, docId);
    if (!docPath) continue;

    let content;
    try {
      content = fs.readFileSync(docPath, 'utf8');
    } catch (_) {
      continue;
    }

    const name = extractField(content, 'Name') || extractTitle(content) || docId;
    const keywords = extractField(content, 'Keywords') || '';

    // Score: check overlap between doc keywords and intent keywords
    const docKws = keywords.toLowerCase().split(/[,;]+/).map(k => k.trim()).filter(Boolean);
    const nameLower = name.toLowerCase();
    const overlap = intentKeywords.filter(ik =>
      docKws.some(dk => dk.includes(ik) || ik.includes(dk)) || nameLower.includes(ik)
    );

    if (overlap.length > 0) {
      // Relevant — full summary (same as emitSummary per-doc logic)
      const summary = extractField(content, 'Summary') || extractField(content, 'Purpose') || '';
      const relDocPath = path.relative(path.dirname(lassoDir), docPath);
      const related = findRelatedDocs(docId, manifest, refs, lassoDir);

      const sectionNames = [];
      const sectionRegex = /^## (.+)$/gm;
      let secMatch;
      while ((secMatch = sectionRegex.exec(content)) !== null) {
        sectionNames.push(secMatch[1].trim());
      }

      const lines = [`[Lasso] Doc ${docId} covers ${relPath}:`];
      const staleInfo = stalenessMap && stalenessMap.get(docId);
      if (staleInfo) {
        const warning = formatStalenessWarning(staleInfo);
        if (warning) lines.push(`  ${warning}`);
      }
      lines.push(`  Name: ${name}`);
      if (summary) lines.push(`  Summary: ${summary}`);
      if (keywords) lines.push(`  Keywords: ${keywords}`);
      if (sectionNames.length > 0) lines.push(`  Sections: ${sectionNames.join(', ')}`);
      if (related.length > 0) lines.push(`  Related: ${related.join(', ')}`);
      lines.push(`  Full doc: ${relDocPath}`);
      lines.push(`  Read section: lasso find --doc ${docId} --section "<name>"`);

      parts.push(lines.join('\n'));
    } else {
      // Not matching current task — compact 1-line pointer
      const staleInfo = stalenessMap && stalenessMap.get(docId);
      const staleTag = staleInfo ? ', STALE' : '';
      parts.push(`[Lasso] Doc ${docId} covers this file (not matching current task${staleTag}). Details: lasso find --file ${relPath}`);
    }
  }

  if (parts.length === 0) return;

  const refsNote = getRefsNote(lassoDir);
  if (refsNote) parts.push(refsNote);

  process.stdout.write(parts.join('\n\n') + '\n');
}

// ── Helpers ───────────────────────────────────────────────────────────────

/**
 * Resolve the session file path for the current session.
 * Uses $CLAUDE_SESSION_ID when set, else falls back to most recent .session-*.json.
 */
function resolveSessionPath(lassoDir) {
  const stateDir = path.join(lassoDir, '.state');
  const sessionId = process.env.CLAUDE_SESSION_ID;

  if (sessionId) {
    return path.join(stateDir, `.session-${sessionId}.json`);
  }

  // Fall back to most recent session file
  try {
    const files = fs.readdirSync(stateDir)
      .filter(f => f.startsWith('.session-') && f.endsWith('.json'));
    if (files.length === 0) {
      return path.join(stateDir, '.session-default.json');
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
    return newest ? path.join(stateDir, newest) : path.join(stateDir, '.session-default.json');
  } catch (_) {
    return path.join(stateDir, '.session-default.json');
  }
}

function loadSessionData(sessionPath) {
  try {
    const data = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));
    return {
      injected: new Set(Array.isArray(data.injected) ? data.injected : []),
      crossRefPrompted: new Set(Array.isArray(data.crossRefPrompted) ? data.crossRefPrompted : []),
      intentKeywords: Array.isArray(data.intentKeywords) ? data.intentKeywords : null,
      assertionInjectedFiles: new Set(Array.isArray(data.assertionInjectedFiles) ? data.assertionInjectedFiles : []),
    };
  } catch (_) {
    return { injected: new Set(), crossRefPrompted: new Set(), intentKeywords: null, assertionInjectedFiles: new Set() };
  }
}

function saveSessionData(sessionPath, injectedSet, crossRefPromptedSet, intentKeywords, assertionInjectedFiles) {
  try {
    const dir = path.dirname(sessionPath);
    fs.mkdirSync(dir, { recursive: true });
    const data = {
      injected: [...injectedSet],
      crossRefPrompted: [...crossRefPromptedSet],
      assertionInjectedFiles: [...(assertionInjectedFiles || [])],
      updatedAt: new Date().toISOString(),
    };
    if (intentKeywords) data.intentKeywords = intentKeywords;
    fs.writeFileSync(sessionPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  } catch (_) {}
}

/**
 * Extract a field value from markdown frontmatter or bold-field format.
 * Matches: "Field: value" in YAML frontmatter or "**Field:** value" in body.
 */
function extractField(content, fieldName) {
  // Try YAML frontmatter first
  const yamlMatch = content.match(new RegExp(`^${fieldName.toLowerCase()}:\\s+(.+)`, 'mi'));
  if (yamlMatch) return yamlMatch[1].trim();

  // Try bold markdown field
  const boldMatch = content.match(new RegExp(`\\*\\*${fieldName}:\\*\\*\\s+(.+)`, 'i'));
  if (boldMatch) return boldMatch[1].trim();

  return null;
}

/**
 * Extract the first H1 or H2 title from markdown.
 */
function extractTitle(content) {
  const match = content.match(/^#{1,2}\s+(.+)/m);
  return match ? match[1].trim() : null;
}

/**
 * Light MANIFEST.md parse — extract doc entries with id, name, type.
 */
function parseManifestLite(lassoDir) {
  const manifestPath = path.join(lassoDir, 'MANIFEST.md');
  try {
    const content = fs.readFileSync(manifestPath, 'utf8');
    const entries = new Map();
    // Match table rows: | id | name | ... |
    const rows = content.match(/^\|[^|]+\|[^|]+\|.+$/gm);
    if (!rows) return entries;
    for (const row of rows) {
      const cells = row.split('|').map(c => c.trim()).filter(Boolean);
    if (cells.length >= 2 && /^[nptc]-[a-z0-9]{6}$/.test(cells[0])) {
        entries.set(cells[0], { id: cells[0], name: cells[1] });
      }
    }
    return entries;
  } catch (_) {
    return new Map();
  }
}

/**
 * Find related docs for a given docId by checking refs.json cross-references.
 */
function findRelatedDocs(docId, manifest, refs, lassoDir) {
  const related = [];
  const byDoc = refs.byDoc || {};
  const docRefs = byDoc[docId];
  if (!docRefs) return related;

  // Find other docs that share files with this doc
  const files = docRefs.files || [];
  const byFile = refs.byFile || {};
  const relatedIds = new Set();

  for (const file of files) {
    const ids = byFile[file];
    if (!ids) continue;
    for (const id of ids) {
      if (id !== docId) relatedIds.add(id);
    }
  }

  for (const id of relatedIds) {
    const draftTag = lassoDir && isDocDraft(lassoDir, id) ? ' [DRAFT]' : '';
    const entry = manifest.get(id);
    if (entry) {
      related.push(`${id} (${entry.name})${draftTag}`);
    } else {
      related.push(`${id}${draftTag}`);
    }
  }

  return related.slice(0, 5); // Cap at 5 related docs
}

function getRefsNote(lassoDir) {
  try {
    const projectRoot = path.dirname(lassoDir);
    const parseMarkdown = require(path.join(__dirname, '..', '..', 'src', 'sync', 'parse-markdown'));
    const gitOps = require(path.join(__dirname, '..', '..', 'src', 'sync', 'git-ops'));
    const manifest = parseMarkdown.parseManifest(lassoDir);
    const gitRepos = manifest && manifest.gitRepos ? manifest.gitRepos : null;
    const gitContext = gitOps.detectGitContext(projectRoot, gitRepos);

    if (gitContext.mode === 'no-git') {
      return '[Lasso: no git — code references may not reflect current codebase]';
    }
    // Read lastSync from local sync-state (gitignored)
    let lastSync = 'unknown';
    const syncStatePath = path.join(lassoDir, '.state', 'sync-state.json');
    try {
      if (fs.existsSync(syncStatePath)) {
        const syncState = JSON.parse(fs.readFileSync(syncStatePath, 'utf8'));
        if (syncState.lastSync) lastSync = syncState.lastSync;
      }
    } catch (_) {}
    // Backward compat: fall back to refs.json
    if (lastSync === 'unknown') {
      const refsPath = path.join(lassoDir, 'refs.json');
      try {
        if (fs.existsSync(refsPath)) {
          const refs = JSON.parse(fs.readFileSync(refsPath, 'utf8'));
          if (refs.lastSync) lastSync = refs.lastSync;
        }
      } catch (_) {}
    }
    return `[Lasso: refs valid as of ${lastSync}]`;
  } catch (_) {
    return null;
  }
}

function findLassoDir(filePath) {
  let dir = path.dirname(filePath);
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

function findDocPath(lassoDir, docId) {
  for (const sub of ['nuggets', 'processes', 'tools', 'contexts']) {
    const p = path.join(lassoDir, sub, `${docId}.md`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function isDocDraft(lassoDir, docId) {
  const docPath = findDocPath(lassoDir, docId);
  if (!docPath) return false;
  try {
    const content = fs.readFileSync(docPath, 'utf8');
    const match = content.match(/\*\*Status:\*\*\s*(\w[\w-]*)/);
    return match ? match[1].trim() === 'draft' : false;
  } catch (_) {
    return false;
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
