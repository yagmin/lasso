'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Parse a markdown table section into rows of cell arrays.
 * Skips header separator rows (|---|) and the header row itself.
 * Returns array of cell arrays, each cell trimmed.
 */
function parseTableRows(content, sectionHeader) {
  const lines = content.split('\n');
  const rows = [];
  let inSection = false;
  let headerSeen = false;
  let separatorSeen = false;

  for (const line of lines) {
    // Detect section start
    if (line.trim().startsWith(sectionHeader)) {
      inSection = true;
      headerSeen = false;
      separatorSeen = false;
      continue;
    }

    // End of section on next heading
    if (inSection && /^#{1,6}\s/.test(line.trim()) && !line.trim().startsWith(sectionHeader)) {
      break;
    }

    if (!inSection) continue;

    // Skip non-table lines
    if (!line.trim().startsWith('|')) continue;

    // Skip separator row (|---|---|)
    if (line.includes('---')) {
      separatorSeen = true;
      continue;
    }

    // First table row is the header
    if (!headerSeen) {
      headerSeen = true;
      continue;
    }

    // Parse data row
    const cells = line.split('|').map(c => c.trim()).filter(c => c);
    if (cells.length > 0) {
      rows.push(cells);
    }
  }

  return rows;
}

/**
 * Strip backtick wrapping from a string: `foo` -> foo
 */
function stripBackticks(s) {
  if (s && s.startsWith('`') && s.endsWith('`')) {
    return s.slice(1, -1);
  }
  return s;
}

/**
 * Parse a line range string like "30-45" or "42" into { start, end }.
 */
function parseLineRange(rangeStr) {
  if (!rangeStr) return null;
  const clean = String(rangeStr).trim();
  if (clean.includes('-')) {
    const [start, end] = clean.split('-').map(n => parseInt(n.trim(), 10));
    if (isNaN(start) || isNaN(end)) return null;
    return { start, end };
  }
  const num = parseInt(clean, 10);
  if (isNaN(num)) return null;
  return { start: num, end: num };
}

/**
 * Format a line range back to string: { start: 30, end: 45 } -> "30-45"
 */
function formatLineRange(range) {
  if (!range) return '';
  if (typeof range === 'string') return range;
  if (range.start === range.end) return String(range.start);
  return `${range.start}-${range.end}`;
}

// ─── MANIFEST Parsing ──────────────────────────────────────────────────

/**
 * Parse MANIFEST.md and extract sync state, git repos, and all document lists.
 */
function parseManifest(lassoDir) {
  const manifestPath = path.join(lassoDir, 'MANIFEST.md');
  if (!fs.existsSync(manifestPath)) return null;

  const content = fs.readFileSync(manifestPath, 'utf8');

  return {
    session: parseManifestSyncState(content),
    gitRepos: parseManifestGitRepos(content),
    nuggets: parseManifestNuggets(content),
    processes: parseManifestProcesses(content),
    tools: parseManifestTools(content),
    contexts: parseManifestContexts(content),
    topicMap: parseManifestTopicMap(content),
    keywordIndex: parseManifestKeywordIndex(content),
    categoryIndex: parseManifestCategoryIndex(content),
    quickStats: parseManifestQuickStats(content),
    raw: content,
  };
}

function parseManifestSyncState(content) {
  const state = {};

  // Try new format first (## Sync State), fall back to old format (## Session)
  let rows = parseTableRows(content, '## Sync State');
  if (rows.length === 0) {
    rows = parseTableRows(content, '## Session');
  }

  for (const cells of rows) {
    if (cells.length >= 2) {
      const key = cells[0].trim();
      const value = cells[1].trim();
      if (key === 'Last Sync') state.lastSync = value === 'never' ? null : value;
      if (key === 'Last Sync Commit') state.lastSyncCommit = (value === 'none' || value === 'see') ? null : value;
    }
  }
  return state;
}

function parseManifestGitRepos(content) {
  const repos = [];
  const rows = parseTableRows(content, '## Git Repositories');
  for (const cells of rows) {
    if (cells.length >= 3 && cells[0] !== '-' && !cells[0].startsWith('<!--') && !cells[1].includes('No repositories')) {
      repos.push({
        prefix: cells[0].trim(),
        repoPath: cells[1].trim(),
        lastSyncCommit: cells[2].trim() === 'none' ? null : cells[2].trim(),
      });
    }
  }
  return repos;
}

function parseManifestNuggets(content) {
  const nuggets = [];
  const rows = parseTableRows(content, '## Nuggets');
  for (const cells of rows) {
    if (cells[0] === '-' || (cells[1] && cells[1].includes('No nuggets'))) continue;
    // v3 format (8 cols): ID | Name | Version | Status | Keywords | Summary | Primary Files | Updated
    // v2 format (7 cols): ID | Name | Status | Keywords | Summary | Primary Files | Updated
    // v1 format (6 cols): ID | Name | Status | Keywords | Primary Files | Updated
    if (cells.length >= 8) {
      nuggets.push({
        id: cells[0].trim(),
        name: cells[1].trim(),
        version: cells[2].trim(),
        status: cells[3].trim(),
        keywords: cells[4].trim(),
        summary: cells[5].trim(),
        primaryFiles: cells[6].trim(),
        updated: cells[7].trim(),
      });
    } else if (cells.length >= 7) {
      nuggets.push({
        id: cells[0].trim(),
        name: cells[1].trim(),
        version: null,
        status: cells[2].trim(),
        keywords: cells[3].trim(),
        summary: cells[4].trim(),
        primaryFiles: cells[5].trim(),
        updated: cells[6].trim(),
      });
    } else if (cells.length >= 6) {
      nuggets.push({
        id: cells[0].trim(),
        name: cells[1].trim(),
        version: null,
        status: cells[2].trim(),
        keywords: cells[3].trim(),
        summary: '',
        primaryFiles: cells[4].trim(),
        updated: cells[5].trim(),
      });
    }
  }
  return nuggets;
}

function parseManifestProcesses(content) {
  const processes = [];
  const rows = parseTableRows(content, '## Processes');
  for (const cells of rows) {
    if (cells[0] === '-' || (cells[1] && cells[1].includes('No processes'))) continue;
    // v3 format (8 cols): ID | Name | Version | Status | Keywords | Summary | Components | Updated
    // v2 format (7 cols): ID | Name | Status | Keywords | Summary | Components | Updated
    // v1 format (6 cols): ID | Name | Status | Keywords | Nuggets Used | Updated
    if (cells.length >= 8) {
      processes.push({
        id: cells[0].trim(),
        name: cells[1].trim(),
        version: cells[2].trim(),
        status: cells[3].trim(),
        keywords: cells[4].trim(),
        summary: cells[5].trim(),
        components: cells[6].trim(),
        updated: cells[7].trim(),
      });
    } else if (cells.length >= 7) {
      processes.push({
        id: cells[0].trim(),
        name: cells[1].trim(),
        version: null,
        status: cells[2].trim(),
        keywords: cells[3].trim(),
        summary: cells[4].trim(),
        components: cells[5].trim(),
        updated: cells[6].trim(),
      });
    } else if (cells.length >= 6) {
      processes.push({
        id: cells[0].trim(),
        name: cells[1].trim(),
        version: null,
        status: cells[2].trim(),
        keywords: cells[3].trim(),
        summary: '',
        components: cells[4].trim(),
        updated: cells[5].trim(),
      });
    }
  }
  return processes;
}

function parseManifestTools(content) {
  const tools = [];
  const rows = parseTableRows(content, '## Tools');
  for (const cells of rows) {
    if (cells[0] === '-' || (cells[1] && cells[1].includes('No tools'))) continue;
    // v3 format (9 cols): ID | Name | Version | Status | Keywords | Summary | Type | Used By | Updated
    // v2 format (8 cols): ID | Name | Status | Keywords | Summary | Type | Used By | Updated
    // v1 format (7 cols): ID | Name | Status | Keywords | Type | Processes Using | Updated
    if (cells.length >= 9) {
      tools.push({
        id: cells[0].trim(),
        name: cells[1].trim(),
        version: cells[2].trim(),
        status: cells[3].trim(),
        keywords: cells[4].trim(),
        summary: cells[5].trim(),
        type: cells[6].trim(),
        usedBy: cells[7].trim(),
        updated: cells[8].trim(),
      });
    } else if (cells.length >= 8) {
      tools.push({
        id: cells[0].trim(),
        name: cells[1].trim(),
        version: null,
        status: cells[2].trim(),
        keywords: cells[3].trim(),
        summary: cells[4].trim(),
        type: cells[5].trim(),
        usedBy: cells[6].trim(),
        updated: cells[7].trim(),
      });
    } else if (cells.length >= 7) {
      tools.push({
        id: cells[0].trim(),
        name: cells[1].trim(),
        version: null,
        status: cells[2].trim(),
        keywords: cells[3].trim(),
        summary: '',
        type: cells[4].trim(),
        usedBy: cells[5].trim(),
        updated: cells[6].trim(),
      });
    }
  }
  return tools;
}

function parseManifestContexts(content) {
  const contexts = [];
  const rows = parseTableRows(content, '## Contexts');
  for (const cells of rows) {
    if (cells[0] === '-' || (cells[1] && cells[1].includes('No contexts'))) continue;
    // v3 format (9 cols): ID | Name | Version | Status | Category | Keywords | Summary | Referenced By | Updated
    // v2 format (8 cols): ID | Name | Status | Category | Keywords | Summary | Referenced By | Updated
    // v1 format (7 cols): ID | Name | Status | Category | Keywords | Referenced By | Updated
    if (cells.length >= 9) {
      contexts.push({
        id: cells[0].trim(),
        name: cells[1].trim(),
        version: cells[2].trim(),
        status: cells[3].trim(),
        category: cells[4].trim(),
        keywords: cells[5].trim(),
        summary: cells[6].trim(),
        referencedBy: cells[7].trim(),
        updated: cells[8].trim(),
      });
    } else if (cells.length >= 8) {
      contexts.push({
        id: cells[0].trim(),
        name: cells[1].trim(),
        version: null,
        status: cells[2].trim(),
        category: cells[3].trim(),
        keywords: cells[4].trim(),
        summary: cells[5].trim(),
        referencedBy: cells[6].trim(),
        updated: cells[7].trim(),
      });
    } else if (cells.length >= 7) {
      contexts.push({
        id: cells[0].trim(),
        name: cells[1].trim(),
        version: null,
        status: cells[2].trim(),
        category: cells[3].trim(),
        keywords: cells[4].trim(),
        summary: '',
        referencedBy: cells[5].trim(),
        updated: cells[6].trim(),
      });
    }
  }
  return contexts;
}

/**
 * Parse the Topic Map YAML block from MANIFEST.
 * Returns an object mapping topic names to arrays of doc IDs, or empty object.
 */
function parseManifestTopicMap(content) {
  const topicMap = {};
  // Find the Topic Map section and its YAML block
  const topicSection = content.match(/## Topic Map[\s\S]*?```yaml\n([\s\S]*?)```/);
  if (!topicSection) return topicMap;

  const yaml = topicSection[1];
  let currentTopic = null;
  for (const line of yaml.split('\n')) {
    const topicMatch = line.match(/^(\w[\w\s&/-]*?):\s*$/);
    if (topicMatch) {
      currentTopic = topicMatch[1].trim();
      topicMap[currentTopic] = [];
      continue;
    }
      if (currentTopic) {
        const idMatch = line.match(/^\s*-\s*([nptc]-[a-z0-9]{6})/);
      if (idMatch) {
        topicMap[currentTopic].push(idMatch[1]);
      }
    }
  }
  return topicMap;
}

/**
 * Parse the Keyword Index YAML block from MANIFEST.
 * Returns an object mapping keywords to arrays of doc IDs, or empty object.
 */
function parseManifestKeywordIndex(content) {
  const index = {};
  // Find the Keyword Index section and its YAML block
  const kwSection = content.match(/## Keyword Index[\s\S]*?```yaml\n([\s\S]*?)```/);
  if (!kwSection) return index;

  const yaml = kwSection[1];
  for (const line of yaml.split('\n')) {
    const match = line.match(/^(\w[\w\s-]*?):\s*\[([^\]]*)\]/);
    if (match) {
      const keyword = match[1].trim();
      const ids = match[2].split(',').map(s => s.trim()).filter(s => /^[nptc]-[a-z0-9]{6}$/.test(s));
      if (ids.length > 0) {
        index[keyword] = ids;
      }
    }
  }
  return index;
}

/**
 * Parse the Category Index YAML block from MANIFEST.
 * Returns an object mapping categories to arrays of doc IDs, or empty object.
 */
function parseManifestCategoryIndex(content) {
  const index = {};
  const catSection = content.match(/## Category Index[\s\S]*?```yaml\n([\s\S]*?)```/);
  if (!catSection) return index;

  const yaml = catSection[1];
  for (const line of yaml.split('\n')) {
    const match = line.match(/^(\w[\w\s-]*?):\s*\[([^\]]*)\]/);
    if (match) {
      const category = match[1].trim();
      const ids = match[2].split(',').map(s => s.trim()).filter(s => /^[nptc]-[a-z0-9]{6}$/.test(s));
      if (ids.length > 0) {
        index[category] = ids;
      }
    }
  }
  return index;
}

function parseManifestQuickStats(content) {
  const stats = {};
  const rows = parseTableRows(content, '## Quick Stats');
  for (const cells of rows) {
    if (cells.length >= 2) {
      const type = cells[0].trim().toLowerCase();
      const count = parseInt(cells[1].trim(), 10) || 0;
      stats[type] = count;
    }
  }
  return stats;
}

// ─── Document Parsing (All Types) ──────────────────────────────────────

/**
 * Doc type to title prefix mapping.
 */
const DOC_TITLE_PREFIXES = {
  nugget: 'Nugget',
  process: 'Process',
  tool: 'Tool',
  context: 'Context',
};

/**
 * Parse any document file and extract metadata.
 * Returns { id, name, status, summary, keywords, updated, category, filePath }
 */
function parseDocument(filePath, docType) {
  if (!fs.existsSync(filePath)) return null;

  const content = fs.readFileSync(filePath, 'utf8');
  const prefix = { nugget: 'n', process: 'p', tool: 't', context: 'c' }[docType] || 'n';

  // Extract ID: > **ID:** X-XXXX
  const idMatch = content.match(new RegExp(`\\*\\*ID:\\*\\*\\s*(${prefix}-\\w+)`));
  const id = idMatch ? idMatch[1] : null;

  // Extract name from title: # Type: Name
  const titlePrefix = DOC_TITLE_PREFIXES[docType] || 'Nugget';
  const nameMatch = content.match(new RegExp(`^#\\s+${titlePrefix}:\\s*(.+)`, 'm'));
  const name = nameMatch ? nameMatch[1].trim() : null;

  // Extract status: > **Status:** active
  const statusMatch = content.match(/\*\*Status:\*\*\s*(\w[\w-]*)/);
  const status = statusMatch ? statusMatch[1].trim() : 'draft';

  // Extract version: > **Version:** 1.2.3
  const versionMatch = content.match(/\*\*Version:\*\*\s*([\d.]+)/);
  const version = versionMatch ? versionMatch[1].trim() : null;

  // Extract updated: > **Updated:** DATE
  const updatedMatch = content.match(/\*\*Updated:\*\*\s*(.+)/);
  const updated = updatedMatch ? updatedMatch[1].trim() : '';

  // Extract keywords: > **Keywords:** kw1, kw2
  const kwMatch = content.match(/\*\*Keywords:\*\*\s*(.+)/);
  const keywords = kwMatch ? kwMatch[1].trim() : inferKeywords(name);

  // Extract category (contexts only): > **Category:** architecture
  const catMatch = content.match(/\*\*Category:\*\*\s*(\w[\w\s-]*)/);
  const category = catMatch ? catMatch[1].trim() : '';

  // Extract summary: first sentence of Purpose or Summary section
  const summary = extractSummary(content);

  return { id, name, status, summary, keywords, updated, version, category, filePath };
}

/**
 * Extract the first sentence from the Purpose or Summary section.
 */
function extractSummary(content) {
  // Look for ## Purpose or ## Summary section
  const sectionMatch = content.match(/^##\s+(?:Purpose|Summary)\s*\n\n?([\s\S]*?)(?=\n##|\n---|\n$)/m);
  if (!sectionMatch) return '';

  const sectionText = sectionMatch[1].trim();
  // Ignore template placeholders
  if (sectionText.startsWith('{')) return '';

  // First sentence (up to period, or first line if no period)
  const sentenceMatch = sectionText.match(/^(.+?\.)\s/);
  if (sentenceMatch) return sentenceMatch[1];

  // Just take the first line
  const firstLine = sectionText.split('\n')[0].trim();
  return firstLine.length > 120 ? firstLine.slice(0, 117) + '...' : firstLine;
}

/**
 * Infer keywords from a document name when no explicit keywords are set.
 */
function inferKeywords(name) {
  if (!name) return '';
  // Split PascalCase and kebab-case, lowercase, filter short words
  return name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter(w => w.length > 2)
    .join(', ');
}

// ─── Document Discovery ────────────────────────────────────────────────

const DOC_TYPE_DIRS = {
  nuggets: 'nugget',
  processes: 'process',
  tools: 'tool',
  contexts: 'context',
};

/**
 * Discover all document files across all four type directories.
 * Returns { nuggets: [paths], processes: [paths], tools: [paths], contexts: [paths] }
 */
function discoverAllDocFiles(lassoDir) {
  const result = { nuggets: [], processes: [], tools: [], contexts: [] };

  for (const dirName of Object.keys(result)) {
    const dir = path.join(lassoDir, dirName);
    if (!fs.existsSync(dir)) continue;

    result[dirName] = fs.readdirSync(dir)
      .filter(f => f.endsWith('.md') && f !== '.gitkeep')
      .map(f => path.join(dir, f));
  }

  return result;
}

// ─── Nugget Parsing ──────────────────────────────────────────────────

/**
 * Parse a single nugget file and extract metadata.
 * Code references are now in refs.json, so this only extracts ID, name, and file path.
 * Returns { id, name, filePath }
 */
function parseNugget(filePath) {
  if (!fs.existsSync(filePath)) return null;

  const content = fs.readFileSync(filePath, 'utf8');

  // Extract ID from header block: > **ID:** n-XXXX
  const idMatch = content.match(/\*\*ID:\*\*\s*(n-\w+)/);
  const id = idMatch ? idMatch[1] : null;

  // Extract name from title: # Nugget: Name
  const nameMatch = content.match(/^#\s+Nugget:\s*(.+)/m);
  const name = nameMatch ? nameMatch[1].trim() : null;

  return {
    id,
    name,
    filePath,
  };
}

// ─── Nugget Discovery ──────────────────────────────────────────────────

/**
 * Find all nugget files in the .lasso/nuggets/ directory.
 */
function discoverNuggetFiles(lassoDir) {
  const nuggetsDir = path.join(lassoDir, 'nuggets');
  if (!fs.existsSync(nuggetsDir)) return [];

  return fs.readdirSync(nuggetsDir)
    .filter(f => f.endsWith('.md') && f !== '.gitkeep')
    .map(f => path.join(nuggetsDir, f));
}

// ─── Process Discovery ─────────────────────────────────────────────────

/**
 * Find all process files in the .lasso/processes/ directory.
 */
function discoverProcessFiles(lassoDir) {
  const processesDir = path.join(lassoDir, 'processes');
  if (!fs.existsSync(processesDir)) return [];

  return fs.readdirSync(processesDir)
    .filter(f => f.endsWith('.md') && f !== '.gitkeep')
    .map(f => path.join(processesDir, f));
}

/**
 * Parse a single process file and extract metadata.
 * Returns { id, name, filePath }
 */
function parseProcess(filePath) {
  if (!fs.existsSync(filePath)) return null;

  const content = fs.readFileSync(filePath, 'utf8');

  // Extract ID from header block: > **ID:** p-XXXX
  const idMatch = content.match(/\*\*ID:\*\*\s*(p-\w+)/);
  const id = idMatch ? idMatch[1] : null;

  // Extract name from title: # Process: Name
  const nameMatch = content.match(/^#\s+Process:\s*(.+)/m);
  const name = nameMatch ? nameMatch[1].trim() : null;

  return { id, name, filePath };
}

/**
 * Load and parse specific nuggets by ID.
 * If nuggetIds is null/empty, load all nuggets.
 * Returns array of parsed nuggets (metadata only; refs are in refs.json).
 */
function loadNuggets(lassoDir, nuggetIds) {
  const files = discoverNuggetFiles(lassoDir);
  const nuggets = [];

  for (const filePath of files) {
    const nugget = parseNugget(filePath);
    if (!nugget || !nugget.id) continue;

    // If specific IDs requested, filter
    if (nuggetIds && nuggetIds.length > 0) {
      if (!nuggetIds.includes(nugget.id)) continue;
    }

    nuggets.push(nugget);
  }

  return nuggets;
}

module.exports = {
  parseManifest,
  parseDocument,
  discoverAllDocFiles,
  parseNugget,
  discoverNuggetFiles,
  loadNuggets,
  discoverProcessFiles,
  parseProcess,
  parseLineRange,
  formatLineRange,
  stripBackticks,
  parseTableRows,
};
