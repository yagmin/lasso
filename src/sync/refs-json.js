'use strict';

const fs = require('fs');
const path = require('path');

const REFS_VERSION = 2;

/**
 * Default empty refs.json structure.
 */
function createEmpty() {
  return {
    version: REFS_VERSION,
    refs: {},
    byFile: {},
  };
}

/**
 * Migrate v1 refs.json to v2.
 * v2 adds per-nugget analysis tracking: lastAnalysis, lastAnalysisCommit.
 */
function migrateV1toV2(data) {
  data.version = REFS_VERSION;
  // v1 refs don't have analysis tracking -- that's fine, they'll get populated on first --analyze
  return data;
}

/**
 * Load refs.json from the .lasso/ directory.
 * Returns the parsed object, or a fresh empty structure if missing/invalid.
 * Handles migration from v1 to v2.
 */
function load(lassoDir) {
  const filePath = path.join(lassoDir, 'refs.json');
  if (!fs.existsSync(filePath)) return createEmpty();

  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object') {
      return createEmpty();
    }

    // Migrate from v1
    if (data.version === 1) {
      return migrateV1toV2(data);
    }

    if (data.version !== REFS_VERSION) {
      return createEmpty();
    }

    // Ensure required fields
    data.refs = data.refs || {};
    data.byFile = data.byFile || {};
    return data;
  } catch (e) {
    return createEmpty();
  }
}

/**
 * Save refs.json to the .lasso/ directory.
 */
function save(lassoDir, data) {
  const filePath = path.join(lassoDir, 'refs.json');
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

/**
 * Rebuild the byFile index from the refs map.
 * byFile maps each file path to an array of nugget IDs that reference it.
 */
function rebuildByFile(data) {
  const byFile = {};

  for (const [nuggetId, nuggetRefs] of Object.entries(data.refs)) {
    const files = new Set();

    for (const f of (nuggetRefs.files || [])) {
      if (f.path) files.add(f.path);
    }
    for (const f of (nuggetRefs.functions || [])) {
      if (f.path) files.add(f.path);
    }
    for (const t of (nuggetRefs.types || [])) {
      if (t.path) files.add(t.path);
    }

    for (const filePath of files) {
      if (!byFile[filePath]) byFile[filePath] = [];
      if (!byFile[filePath].includes(nuggetId)) {
        byFile[filePath].push(nuggetId);
      }
    }
  }

  data.byFile = byFile;
  return data;
}

/**
 * Normalize a function/type name to its bare form.
 * Strips qualified prefixes like "ClassName.method" → "method".
 * The sync tool uses word-boundary matching against source code,
 * so qualified names would fail validation.
 */
function normalizeName(name) {
  if (!name) return name;
  if (name.includes('.')) {
    return name.slice(name.lastIndexOf('.') + 1) || name;
  }
  return name;
}

/**
 * Set code references for a single nugget.
 * Replaces the existing entry entirely.
 * Automatically normalizes function/type names to bare identifiers
 * (strips ClassName. prefixes that LLMs sometimes produce).
 *
 * @param {Object} data - The refs.json data object
 * @param {string} nuggetId - e.g. "n-isah"
 * @param {Object} refs - { files: [...], functions: [...], types: [...] }
 */
function setNuggetRefs(data, nuggetId, refs) {
  data.refs[nuggetId] = {
    files: (refs.files || []).map(f => ({
      path: f.path,
      lines: f.lines || null,
      desc: f.desc || f.description || null,
    })),
    functions: (refs.functions || []).map(f => ({
      name: normalizeName(f.name),
      path: f.path,
      lines: f.lines || null,
      signature: f.signature || null,
    })),
    types: (refs.types || []).map(t => ({
      name: normalizeName(t.name),
      path: t.path,
      lines: t.lines || null,
    })),
  };
  rebuildByFile(data);
  return data;
}

/**
 * Remove a nugget's refs entirely (e.g. on deprecation/deletion).
 */
function removeNuggetRefs(data, nuggetId) {
  delete data.refs[nuggetId];
  rebuildByFile(data);
  return data;
}

/**
 * Get all file paths referenced by a nugget.
 */
function getFilesForNugget(data, nuggetId) {
  const entry = data.refs[nuggetId];
  if (!entry) return [];

  const files = new Set();
  for (const f of (entry.files || [])) files.add(f.path);
  for (const f of (entry.functions || [])) files.add(f.path);
  for (const t of (entry.types || [])) files.add(t.path);
  return [...files];
}

/**
 * Get all nugget IDs that reference a given file path.
 */
function getNuggetsForFile(data, filePath) {
  return data.byFile[filePath] || [];
}

/**
 * Get all refs for a nugget as a flat array suitable for validation.
 * Each entry: { nuggetId, file, lines, linesRaw, name?, signature?, refType }
 */
function getAllRefsFlat(data, nuggetId) {
  const entry = data.refs[nuggetId];
  if (!entry) return [];

  const refs = [];

  for (const f of (entry.files || [])) {
    refs.push({
      nuggetId,
      file: f.path,
      lines: parseLineRange(f.lines),
      linesRaw: f.lines,
      description: f.desc,
      refType: 'primaryFile',
    });
  }

  for (const fn of (entry.functions || [])) {
    refs.push({
      nuggetId,
      file: fn.path,
      lines: parseLineRange(fn.lines),
      linesRaw: fn.lines,
      name: fn.name,
      signature: fn.signature,
      refType: 'function',
    });
  }

  for (const t of (entry.types || [])) {
    refs.push({
      nuggetId,
      file: t.path,
      lines: parseLineRange(t.lines),
      linesRaw: t.lines,
      name: t.name,
      refType: 'type',
    });
  }

  return refs;
}

/**
 * Get all refs across all nuggets as a flat array.
 */
function getAllRefsAll(data) {
  const refs = [];
  for (const nuggetId of Object.keys(data.refs)) {
    refs.push(...getAllRefsFlat(data, nuggetId));
  }
  return refs;
}

/**
 * Update a specific ref's line numbers (used by auto-fix).
 * Finds the matching ref entry and updates its lines field.
 */
function updateRefLines(data, nuggetId, filePath, oldLines, newLines) {
  const entry = data.refs[nuggetId];
  if (!entry) return false;

  const newLinesStr = formatLineRange(newLines);

  for (const arr of [entry.files, entry.functions, entry.types]) {
    for (const ref of (arr || [])) {
      if (ref.path === filePath && ref.lines === oldLines) {
        ref.lines = newLinesStr;
        return true;
      }
    }
  }
  return false;
}

/**
 * Update a ref's file path (used by auto-fix on rename/move).
 */
function updateRefFile(data, nuggetId, oldPath, newPath) {
  const entry = data.refs[nuggetId];
  if (!entry) return false;

  let updated = false;
  for (const arr of [entry.files, entry.functions, entry.types]) {
    for (const ref of (arr || [])) {
      if (ref.path === oldPath) {
        ref.path = newPath;
        updated = true;
      }
    }
  }

  if (updated) rebuildByFile(data);
  return updated;
}

/**
 * Update a function ref's signature.
 */
function updateRefSignature(data, nuggetId, filePath, functionName, newSignature) {
  const entry = data.refs[nuggetId];
  if (!entry) return false;

  for (const fn of (entry.functions || [])) {
    if (fn.path === filePath && fn.name === functionName) {
      fn.signature = newSignature;
      return true;
    }
  }
  return false;
}

// ─── Helpers ───────────────────────────────────────────────────────────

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

function formatLineRange(range) {
  if (!range) return null;
  if (typeof range === 'string') return range;
  if (range.start === range.end) return String(range.start);
  return `${range.start}-${range.end}`;
}

module.exports = {
  REFS_VERSION,
  createEmpty,
  load,
  save,
  rebuildByFile,
  setNuggetRefs,
  removeNuggetRefs,
  getFilesForNugget,
  getNuggetsForFile,
  getAllRefsFlat,
  getAllRefsAll,
  updateRefLines,
  updateRefFile,
  updateRefSignature,
  parseLineRange,
  formatLineRange,
};
