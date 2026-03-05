'use strict';

const fs = require('fs');
const path = require('path');
const parseMarkdown = require('./parse-markdown');
const refsJson = require('./refs-json');
const logger = require('../util/logger');

const DOC_TYPE_DIRS = {
  nuggets: 'nugget',
  processes: 'process',
  tools: 'tool',
  contexts: 'context',
};

/**
 * Rebuild MANIFEST.md tables, Quick Stats, Keyword Index, and Topic Map
 * by scanning all document files in the .lasso/ directory.
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 */
function rebuildManifest(lassoDir) {
  const manifestPath = path.join(lassoDir, 'MANIFEST.md');
  if (!fs.existsSync(manifestPath)) {
    logger.warn('MANIFEST.md not found, skipping rebuild.');
    return;
  }

  let content = fs.readFileSync(manifestPath, 'utf8');
  const allDocs = scanAllDocuments(lassoDir);
  const refsData = refsJson.load(lassoDir);

  // Rebuild Quick Stats
  content = renderManifestSection(content, '## Quick Stats', buildQuickStats(allDocs));

  // Rebuild Topic Map (between Git Repositories and Nuggets)
  content = renderManifestSection(content, '## Topic Map', buildTopicMapSection(allDocs));

  // Rebuild Nuggets table
  content = renderManifestSection(content, '## Nuggets', buildNuggetsTable(allDocs.nuggets, refsData));

  // Rebuild Processes table
  content = renderManifestSection(content, '## Processes', buildProcessesTable(allDocs.processes));

  // Rebuild Tools table
  content = renderManifestSection(content, '## Tools', buildToolsTable(allDocs.tools));

  // Rebuild Contexts table
  content = renderManifestSection(content, '## Contexts', buildContextsTable(allDocs.contexts));

  // Rebuild Category Index
  content = renderManifestSection(content, '## Category Index', buildCategoryIndexSection(allDocs));

  // Rebuild Keyword Index
  content = renderManifestSection(content, '## Keyword Index', buildKeywordIndexSection(allDocs));

  fs.writeFileSync(manifestPath, content, 'utf8');
  logger.info('MANIFEST.md tables rebuilt.');
}

/**
 * Scan all document directories and extract metadata.
 * Returns { nuggets: [...], processes: [...], tools: [...], contexts: [...] }
 */
function scanAllDocuments(lassoDir) {
  const docFiles = parseMarkdown.discoverAllDocFiles(lassoDir);
  const result = { nuggets: [], processes: [], tools: [], contexts: [] };

  for (const [dirName, docType] of Object.entries(DOC_TYPE_DIRS)) {
    for (const filePath of docFiles[dirName]) {
      const meta = parseMarkdown.parseDocument(filePath, docType);
      if (meta && meta.id) {
        if (meta.status === 'draft') continue;
        result[dirName].push(meta);
      }
    }
  }

  return result;
}

/**
 * Extract metadata from a single document file.
 * Delegates to parseMarkdown.parseDocument.
 */
function extractDocMetadata(filePath, docType) {
  return parseMarkdown.parseDocument(filePath, docType);
}

// ─── Section Builders ──────────────────────────────────────────────────

function buildQuickStats(allDocs) {
  const now = new Date().toISOString().split('T')[0];
  const processDate = allDocs.processes.length > 0 ? (latestDate(allDocs.processes) || now) : '-';
  const nuggetDate = allDocs.nuggets.length > 0 ? (latestDate(allDocs.nuggets) || now) : '-';
  const contextDate = allDocs.contexts.length > 0 ? (latestDate(allDocs.contexts) || now) : '-';
  const toolDate = allDocs.tools.length > 0 ? (latestDate(allDocs.tools) || now) : '-';

  return [
    '',
    '| Type | Count | Last Updated |',
    '|------|-------|--------------|',
    `| Processes | ${allDocs.processes.length} | ${processDate} |`,
    `| Nuggets | ${allDocs.nuggets.length} | ${nuggetDate} |`,
    `| Contexts | ${allDocs.contexts.length} | ${contextDate} |`,
    `| Tools | ${allDocs.tools.length} | ${toolDate} |`,
    '',
  ].join('\n');
}

function buildNuggetsTable(nuggets, refsData) {
  const lines = [
    '',
    '| ID | Name | Version | Status | Keywords | Summary | Primary Files | Updated |',
    '|----|------|---------|--------|----------|---------|---------------|---------|',
  ];

  if (nuggets.length === 0) {
    lines.push('| - | *No nuggets defined* | - | - | - | - | - | - |');
  } else {
    for (const n of nuggets) {
      const files = refsData ? refsJson.getFilesForNugget(refsData, n.id) : [];
      const primaryFiles = files.slice(0, 3).join(', ') || '-';
      const summary = truncate(n.summary, 60);
      const version = n.version || '-';
      lines.push(`| ${n.id} | ${n.name} | ${version} | ${n.status} | ${n.keywords} | ${summary} | ${primaryFiles} | ${n.updated || '-'} |`);
    }
  }

  lines.push('');
  return lines.join('\n');
}

function buildProcessesTable(processes) {
  const lines = [
    '',
    '| ID | Name | Version | Status | Keywords | Summary | Components | Updated |',
    '|----|------|---------|--------|----------|---------|------------|---------|',
  ];

  if (processes.length === 0) {
    lines.push('| - | *No processes defined* | - | - | - | - | - | - |');
  } else {
    for (const p of processes) {
      const summary = truncate(p.summary, 60);
      const components = extractDocRefs(p.filePath);
      const version = p.version || '-';
      lines.push(`| ${p.id} | ${p.name} | ${version} | ${p.status} | ${p.keywords} | ${summary} | ${components} | ${p.updated || '-'} |`);
    }
  }

  lines.push('');
  return lines.join('\n');
}

function buildToolsTable(tools) {
  const lines = [
    '',
    '| ID | Name | Version | Status | Keywords | Summary | Type | Used By | Updated |',
    '|----|------|---------|--------|----------|---------|------|---------|---------|',
  ];

  if (tools.length === 0) {
    lines.push('| - | *No tools defined* | - | - | - | - | - | - | - |');
  } else {
    for (const t of tools) {
      const summary = truncate(t.summary, 60);
      const type = extractToolType(t.filePath);
      const usedBy = extractDocRefs(t.filePath, t.id);
      const version = t.version || '-';
      lines.push(`| ${t.id} | ${t.name} | ${version} | ${t.status} | ${t.keywords} | ${summary} | ${type} | ${usedBy} | ${t.updated || '-'} |`);
    }
  }

  lines.push('');
  return lines.join('\n');
}

function buildContextsTable(contexts) {
  const lines = [
    '',
    '| ID | Name | Version | Status | Category | Keywords | Summary | Referenced By | Updated |',
    '|----|------|---------|--------|----------|----------|---------|---------------|---------|',
  ];

  if (contexts.length === 0) {
    lines.push('| - | *No contexts defined* | - | - | - | - | - | - | - |');
  } else {
    for (const c of contexts) {
      const summary = truncate(c.summary, 60);
      const referencedBy = extractDocRefs(c.filePath, c.id);
      const version = c.version || '-';
      lines.push(`| ${c.id} | ${c.name} | ${version} | ${c.status} | ${c.category || '-'} | ${c.keywords} | ${summary} | ${referencedBy} | ${c.updated || '-'} |`);
    }
  }

  lines.push('');
  return lines.join('\n');
}

// ─── Keyword Index ─────────────────────────────────────────────────────

/**
 * Build keyword-to-doc-ID mapping.
 * Only includes keywords that appear in 2+ documents.
 */
function buildKeywordIndex(allDocs) {
  const kwMap = new Map();

  for (const docs of [allDocs.nuggets, allDocs.processes, allDocs.tools, allDocs.contexts]) {
    for (const doc of docs) {
      const keywords = (doc.keywords || '').split(',').map(k => k.trim().toLowerCase()).filter(Boolean);
      for (const kw of keywords) {
        if (!kwMap.has(kw)) kwMap.set(kw, new Set());
        kwMap.get(kw).add(doc.id);
      }
    }
  }

  // Filter to keywords with 2+ docs
  const result = {};
  for (const [kw, ids] of kwMap) {
    if (ids.size >= 2) {
      result[kw] = [...ids].sort();
    }
  }

  return result;
}

function buildKeywordIndexSection(allDocs) {
  const index = buildKeywordIndex(allDocs);
  const keys = Object.keys(index).sort();

  const lines = [
    '',
    '<!--',
    'Cross-cutting keyword index for discovery.',
    'ONLY include keywords that aggregate 2+ IDs -- single-ID lookups use the tables above.',
    'Format: keyword: [IDs]',
    '-->',
    '',
    '```yaml',
  ];

  if (keys.length === 0) {
    lines.push('# No keywords indexed yet');
  } else {
    for (const kw of keys) {
      lines.push(`${kw}: [${index[kw].join(', ')}]`);
    }
  }

  lines.push('```');
  return lines.join('\n');
}

// ─── Category Index ────────────────────────────────────────────────────

/**
 * Build category-to-doc-ID mapping.
 * Includes categories with 1+ documents.
 */
function buildCategoryIndex(allDocs) {
  const catMap = new Map();

  for (const docs of [allDocs.nuggets, allDocs.processes, allDocs.tools, allDocs.contexts]) {
    for (const doc of docs) {
      const category = (doc.category || '').trim().toLowerCase();
      if (!category) continue;
      if (!catMap.has(category)) catMap.set(category, new Set());
      catMap.get(category).add(doc.id);
    }
  }

  const result = {};
  for (const [cat, ids] of catMap) {
    result[cat] = [...ids].sort();
  }

  return result;
}

function buildCategoryIndexSection(allDocs) {
  const index = buildCategoryIndex(allDocs);
  const keys = Object.keys(index).sort();

  const lines = [
    '',
    '<!--',
    'Category index for discovery.',
    'Format: category: [IDs]',
    '-->',
    '',
    '```yaml',
  ];

  if (keys.length === 0) {
    lines.push('# No categories indexed yet');
  } else {
    for (const cat of keys) {
      lines.push(`${cat}: [${index[cat].join(', ')}]`);
    }
  }

  lines.push('```');
  return lines.join('\n');
}

// ─── Topic Map ─────────────────────────────────────────────────────────

/**
 * Build a topic map by grouping docs by keyword co-occurrence.
 * Keywords appearing in 3+ docs become topic candidates.
 */
function buildTopicMap(allDocs) {
  const kwMap = new Map();

  for (const docs of [allDocs.nuggets, allDocs.processes, allDocs.tools, allDocs.contexts]) {
    for (const doc of docs) {
      const keywords = (doc.keywords || '').split(',').map(k => k.trim().toLowerCase()).filter(Boolean);
      for (const kw of keywords) {
        if (!kwMap.has(kw)) kwMap.set(kw, new Set());
        kwMap.get(kw).add(doc.id);
      }
    }
  }

  // Topics are keywords with 3+ docs
  const topics = {};
  for (const [kw, ids] of kwMap) {
    if (ids.size >= 3) {
      // Capitalize first letter for topic name
      const topicName = kw.charAt(0).toUpperCase() + kw.slice(1);
      topics[topicName] = [...ids].sort();
    }
  }

  return topics;
}

function buildTopicMapSection(allDocs) {
  const topics = buildTopicMap(allDocs);
  const topicNames = Object.keys(topics).sort();

  const lines = [
    '',
    '<!--',
    'High-level concern areas grouped by keyword co-occurrence.',
    'Topics are keywords shared by 3+ documents.',
    '-->',
    '',
    '```yaml',
  ];

  if (topicNames.length === 0) {
    lines.push('# No topics detected yet (need 3+ docs sharing a keyword)');
  } else {
    for (const name of topicNames) {
      lines.push(`${name}:`);
      for (const id of topics[name]) {
        lines.push(`  - ${id}`);
      }
    }
  }

  lines.push('```');
  return lines.join('\n');
}

// ─── Section Rendering ─────────────────────────────────────────────────

/**
 * Replace a section in MANIFEST content between its header and the next `---` divider.
 * If the section doesn't exist, it is not added (caller must ensure structure).
 */
function renderManifestSection(content, sectionHeader, newContent) {
  const lines = content.split('\n');
  let sectionStart = -1;
  let sectionEnd = -1;

  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().startsWith(sectionHeader)) {
      sectionStart = i;
      // Find the next --- divider or next ## heading (whichever comes first)
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j].trim() === '---' || (lines[j].match(/^##\s/) && !lines[j].trim().startsWith(sectionHeader))) {
          sectionEnd = j;
          break;
        }
      }
      if (sectionEnd === -1) sectionEnd = lines.length;
      break;
    }
  }

  if (sectionStart === -1) return content;

  // Replace everything between the header line and the divider
  const before = lines.slice(0, sectionStart + 1);
  const after = lines.slice(sectionEnd);

  return [...before, newContent, ...after].join('\n');
}

// ─── Helpers ───────────────────────────────────────────────────────────

function truncate(str, maxLen) {
  if (!str) return '-';
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen - 3) + '...';
}

function latestDate(docs) {
  let latest = '';
  for (const doc of docs) {
    if (doc.updated && doc.updated > latest) latest = doc.updated;
  }
  return latest || null;
}

/**
 * Extract cross-reference doc IDs from a file's content.
 * Returns comma-separated list of IDs found (excluding ownId).
 */
function extractDocRefs(filePath, ownId) {
  if (!filePath || !fs.existsSync(filePath)) return '-';

  const content = fs.readFileSync(filePath, 'utf8');
  const ids = new Set();
  const regex = /\b([nptc]-[a-z0-9]{6})\b/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    if (match[1] !== ownId) {
      ids.add(match[1]);
    }
  }

  return ids.size > 0 ? [...ids].sort().join(', ') : '-';
}

/**
 * Extract tool type from a tool document's Details table.
 */
function extractToolType(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return '-';

  const content = fs.readFileSync(filePath, 'utf8');
  const rows = parseMarkdown.parseTableRows(content, '## Details');
  for (const cells of rows) {
    if (cells.length >= 2 && cells[0].trim().toLowerCase() === 'type') {
      return cells[1].trim();
    }
  }
  return '-';
}

/**
 * Ensure MANIFEST.md exists in the .lasso/ directory.
 * If missing (e.g. after a fresh clone with MANIFEST.md gitignored),
 * copies the template and rebuilds sections from current docs.
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 * @returns {boolean} true if MANIFEST.md was created, false if it already existed
 */
function ensureManifest(lassoDir) {
  const manifestPath = path.join(lassoDir, 'MANIFEST.md');
  if (fs.existsSync(manifestPath)) return false;

  const templatePath = path.join(__dirname, '..', '..', 'lasso', 'MANIFEST.md');
  if (fs.existsSync(templatePath)) {
    fs.copyFileSync(templatePath, manifestPath);
  } else {
    // Fallback: create a minimal MANIFEST.md
    fs.writeFileSync(manifestPath, '# MANIFEST\n\n## Quick Stats\n\n## Nuggets\n\n## Processes\n\n## Tools\n\n## Contexts\n\n## Category Index\n\n## Keyword Index\n\n## Topic Map\n', 'utf8');
  }

  rebuildManifest(lassoDir);
  logger.info('MANIFEST.md regenerated from current documents.');
  return true;
}

module.exports = {
  rebuildManifest,
  ensureManifest,
  scanAllDocuments,
  extractDocMetadata,
  buildKeywordIndex,
  buildCategoryIndex,
  buildTopicMap,
  renderManifestSection,
};
