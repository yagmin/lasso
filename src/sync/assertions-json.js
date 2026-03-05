'use strict';

const fs = require('fs');
const path = require('path');

const ASSERTIONS_VERSION = 1;

/** Assertion IDs must match this format (a- + 6 chars a-z0-9). */
const ASSERTION_ID_REGEX = /^a-[a-z0-9]{6}$/;

/**
 * Default empty assertions.json structure.
 */
function createEmpty() {
  return {
    version: ASSERTIONS_VERSION,
    assertions: {},
    byDoc: {},
    byFile: {},
  };
}

/**
 * Load assertions.json from the .lasso/ directory.
 * Returns the parsed object, or a fresh empty structure if missing/invalid.
 * One-time migration: if the canonical file is missing, check .lasso/.state/assertions.json
 * and move it to .lasso/assertions.json so assertions live in the codebase like refs.json.
 */
function load(lassoDir) {
  const filePath = path.join(lassoDir, 'assertions.json');
  if (!fs.existsSync(filePath)) {
    // One-time migration from legacy .state location
    const statePath = path.join(lassoDir, '.state', 'assertions.json');
    if (fs.existsSync(statePath)) {
      try {
        const raw = fs.readFileSync(statePath, 'utf8');
        const data = JSON.parse(raw);
        if (data && typeof data === 'object' && data.version === ASSERTIONS_VERSION) {
          data.assertions = data.assertions || {};
          data.byDoc = data.byDoc || {};
          data.byFile = data.byFile || {};
          save(lassoDir, data);
          try {
            fs.unlinkSync(statePath);
          } catch (_) {}
          return data;
        }
      } catch (_) {}
    }
    return createEmpty();
  }

  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object') {
      return createEmpty();
    }

    if (data.version !== ASSERTIONS_VERSION) {
      return createEmpty();
    }

    // Ensure required fields
    data.assertions = data.assertions || {};
    data.byDoc = data.byDoc || {};
    data.byFile = data.byFile || {};
    return data;
  } catch (e) {
    return createEmpty();
  }
}

/**
 * Save assertions.json to the .lasso/ directory.
 */
function save(lassoDir, data) {
  const filePath = path.join(lassoDir, 'assertions.json');
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

/**
 * Rebuild byDoc and byFile indexes from the assertions map.
 * byDoc maps each docId to an array of assertion IDs.
 * byFile maps each file path to an array of assertion IDs.
 */
function rebuildIndexes(data) {
  const byDoc = {};
  const byFile = {};

  for (const [assertionId, assertion] of Object.entries(data.assertions)) {
    if (!ASSERTION_ID_REGEX.test(assertionId)) continue;
    // byDoc index
    const docId = assertion.docId;
    if (docId) {
      if (!byDoc[docId]) byDoc[docId] = [];
      if (!byDoc[docId].includes(assertionId)) {
        byDoc[docId].push(assertionId);
      }
    }

    // byFile index
    const codeRef = assertion.codeRef;
    if (codeRef && codeRef.file) {
      const filePath = codeRef.file;
      if (!byFile[filePath]) byFile[filePath] = [];
      if (!byFile[filePath].includes(assertionId)) {
        byFile[filePath].push(assertionId);
      }
    }
  }

  data.byDoc = byDoc;
  data.byFile = byFile;
  return data;
}

/**
 * Get assertion entries for a given file path from the byFile index.
 * Returns an array of { id, ...assertion } objects.
 */
function getAssertionsForFile(data, filePath) {
  const ids = data.byFile[filePath] || [];
  return ids
    .map(id => {
      const assertion = data.assertions[id];
      return assertion ? { id, ...assertion } : null;
    })
    .filter(Boolean);
}

/**
 * Get assertion entries for a given docId from the byDoc index.
 * Returns an array of { id, ...assertion } objects.
 */
function getAssertionsForDoc(data, docId) {
  const ids = data.byDoc[docId] || [];
  return ids
    .map(id => {
      const assertion = data.assertions[id];
      return assertion ? { id, ...assertion } : null;
    })
    .filter(Boolean);
}

/**
 * Get assertion entries for a file from the byFile index, excluding those belonging to a given doc.
 * Used for cross-doc consistency: find assertions in other nuggets that document the same code.
 *
 * @param {Object} data - Loaded assertions.json data
 * @param {string} filePath - Code file path
 * @param {string} excludeDocId - Doc ID to exclude (e.g. the edited nugget)
 * @returns {Array<{ id, docId, text, codeRef, ... }>}
 */
function getAssertionsForFileExcludingDoc(data, filePath, excludeDocId) {
  const list = getAssertionsForFile(data, filePath);
  return list.filter(a => a.docId !== excludeDocId);
}

module.exports = {
  ASSERTIONS_VERSION,
  createEmpty,
  load,
  save,
  rebuildIndexes,
  getAssertionsForFile,
  getAssertionsForDoc,
  getAssertionsForFileExcludingDoc,
};
