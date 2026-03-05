'use strict';

const path = require('path');
const { execFileSync } = require('child_process');
const refsJson = require('./refs-json');
const docHistory = require('./doc-history');

/**
 * Consistency classifications for doc-code relationships.
 */
const CONSISTENCY = {
  MANUAL_EDIT: 'manual-edit',   // Doc explicitly marked as human-edited (bypasses conflict prompt)
  DOC_LEADS: 'doc-leads',       // Doc edited by human more recently than code -- doc is canonical
  CODE_LEADS: 'code-leads',     // Code changed more recently than doc's last human edit
  MIXED: 'mixed',               // Some referenced files newer, some older
  NO_CODE_REFS: 'no-code-refs', // Doc has no code references (treated as doc-leads for planning)
};

/**
 * Get the most recent modification date of a file from git.
 * Returns ISO date string, or null if not available.
 *
 * @param {string} filePath - Workspace-relative file path
 * @param {string} projectRoot - Absolute path to project root
 * @param {string} [sinceCommit] - If provided, only consider commits in sinceCommit..HEAD range
 * @returns {string|null} - ISO date string of last git commit touching this file
 */
function getCodeFileDate(filePath, projectRoot, sinceCommit) {
  try {
    const args = sinceCommit
      ? ['log', '-1', '--format=%aI', `${sinceCommit}..HEAD`, '--', filePath]
      : ['log', '-1', '--format=%aI', '--', filePath];
    const result = execFileSync(
      'git',
      args,
      {
        cwd: projectRoot,
        encoding: 'utf8',
        timeout: 10000,
        stdio: ['pipe', 'pipe', 'pipe'],
      }
    ).trim();
    return result || null;
  } catch (e) {
    return null;
  }
}

/**
 * Check consistency between a set of documents and their referenced code.
 *
 * For each document:
 * 1. Look up the latest human revision date from doc-history.json
 * 2. Look up the code files referenced by the doc from refs.json
 * 3. Get the most recent modification date of those code files from git
 * 4. Classify the relationship
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 * @param {string} projectRoot - Path to project root
 * @param {Array<{id: string, name: string}>} changedDocs - Docs to check
 * @param {Object} historyData - Loaded doc-history.json data
 * @param {Object} refsData - Loaded refs.json data
 * @param {string[]} [pendingManualEdits] - Doc IDs explicitly marked as human-edited (skips heuristics)
 * @returns {Array<Object>} - Consistency results per document
 */
function checkConsistency(lassoDir, projectRoot, changedDocs, historyData, refsData, pendingManualEdits) {
  const manualEditSet = new Set(pendingManualEdits || []);
  const results = [];

  for (const doc of changedDocs) {
    const result = checkOneDocument(doc, projectRoot, historyData, refsData, manualEditSet);
    results.push(result);
  }

  return results;
}

/**
 * Check consistency for a single document.
 *
 * @param {Object} doc - { id, name }
 * @param {string} projectRoot - Path to project root
 * @param {Object} historyData - Loaded doc-history.json data
 * @param {Object} refsData - Loaded refs.json data
 * @param {Set<string>} [manualEditSet] - Set of doc IDs explicitly marked as human-edited
 * @returns {Object} - { docId, docName, classification, docDate, codeDate, conflictingFiles }
 */
function checkOneDocument(doc, projectRoot, historyData, refsData, manualEditSet) {
  const docId = doc.id;
  const docName = doc.name || docId;

  // If this doc was explicitly marked as a manual edit, classify immediately —
  // no timestamp heuristics needed, doc is unconditionally authoritative.
  if (manualEditSet && manualEditSet.has(docId)) {
    const humanRevision = docHistory.getLatestHumanRevision(historyData, docId);
    return {
      docId,
      docName,
      classification: CONSISTENCY.MANUAL_EDIT,
      docDate: humanRevision ? humanRevision.date : null,
      codeDate: null,
      conflictingFiles: [],
    };
  }

  // Get latest human revision date
  const humanRevision = docHistory.getLatestHumanRevision(historyData, docId);
  const docDate = humanRevision ? humanRevision.date : null;

  // Get referenced code files
  // For nuggets, use refs.json directly
  // For other types (processes, tools, contexts), they don't have direct code refs
  const codeFiles = getDocCodeFiles(docId, refsData);

  if (codeFiles.length === 0) {
    return {
      docId,
      docName,
      classification: CONSISTENCY.NO_CODE_REFS,
      docDate,
      codeDate: null,
      conflictingFiles: [],
    };
  }

  if (!docDate) {
    // No human revision recorded -- treat as code-leads since we can't compare
    // (likely a machine-generated doc that hasn't been human-edited)
    const latestCodeDate = getLatestCodeDate(codeFiles, projectRoot);
    return {
      docId,
      docName,
      classification: CONSISTENCY.CODE_LEADS,
      docDate: null,
      codeDate: latestCodeDate,
      conflictingFiles: codeFiles,
    };
  }

  // Compare doc date against each code file date
  const newerFiles = [];   // Code files newer than doc
  const olderFiles = [];   // Code files older than doc (doc leads)
  const unknownFiles = []; // Files with no git date

  for (const filePath of codeFiles) {
    const codeDate = getCodeFileDate(filePath, projectRoot);
    if (!codeDate) {
      unknownFiles.push(filePath);
      continue;
    }

    const codeDateObj = new Date(codeDate);
    const docDateObj = new Date(docDate);

    if (codeDateObj > docDateObj) {
      newerFiles.push({ path: filePath, date: codeDate });
    } else {
      olderFiles.push({ path: filePath, date: codeDate });
    }
  }

  // Classify
  if (newerFiles.length === 0 && unknownFiles.length === 0) {
    // All code files are older than the doc -- doc leads
    return {
      docId,
      docName,
      classification: CONSISTENCY.DOC_LEADS,
      docDate,
      codeDate: olderFiles.length > 0 ? olderFiles[0].date : null,
      conflictingFiles: [],
    };
  }

  if (olderFiles.length === 0 && unknownFiles.length === 0) {
    // All code files are newer than the doc -- code leads
    const latestFile = newerFiles.sort((a, b) => new Date(b.date) - new Date(a.date))[0];
    return {
      docId,
      docName,
      classification: CONSISTENCY.CODE_LEADS,
      docDate,
      codeDate: latestFile.date,
      conflictingFiles: newerFiles.map(f => f.path),
    };
  }

  // Mixed: some newer, some older
  const latestNewer = newerFiles.length > 0
    ? newerFiles.sort((a, b) => new Date(b.date) - new Date(a.date))[0]
    : null;
  return {
    docId,
    docName,
    classification: CONSISTENCY.MIXED,
    docDate,
    codeDate: latestNewer ? latestNewer.date : null,
    conflictingFiles: newerFiles.map(f => f.path).concat(unknownFiles),
  };
}

/**
 * Get code files associated with a document.
 * For nuggets: directly from refs.json
 * For processes/tools/contexts: find nuggets they reference, then get those nuggets' code files
 *
 * @param {string} docId - Document ID (e.g. "n-ab3f", "p-i9j0")
 * @param {Object} refsData - Loaded refs.json data
 * @returns {string[]} - Array of file paths
 */
function getDocCodeFiles(docId, refsData) {
  if (docId.startsWith('n-')) {
    // Nugget: direct code refs
    return refsJson.getFilesForNugget(refsData, docId);
  }

  // For processes/tools/contexts, we don't have direct code refs
  // Return empty -- these will be classified as NO_CODE_REFS
  // Plan generation will still include them as context
  return [];
}

/**
 * Get the latest code modification date across a set of files.
 *
 * @param {string[]} codeFiles - Array of file paths
 * @param {string} projectRoot - Path to project root
 * @param {string} [sinceCommit] - If provided, only consider commits in sinceCommit..HEAD range
 * @returns {string|null} - ISO date of most recent change
 */
function getLatestCodeDate(codeFiles, projectRoot, sinceCommit) {
  let latest = null;
  for (const filePath of codeFiles) {
    const date = getCodeFileDate(filePath, projectRoot, sinceCommit);
    if (date && (!latest || new Date(date) > new Date(latest))) {
      latest = date;
    }
  }
  return latest;
}

/**
 * Partition consistency results by classification.
 *
 * @param {Array} results - From checkConsistency
 * @returns {{ manualEdits: Array, docLeads: Array, codeLeads: Array, mixed: Array, noCodeRefs: Array }}
 */
function partitionResults(results) {
  return {
    manualEdits: results.filter(r => r.classification === CONSISTENCY.MANUAL_EDIT),
    docLeads: results.filter(r => r.classification === CONSISTENCY.DOC_LEADS),
    codeLeads: results.filter(r => r.classification === CONSISTENCY.CODE_LEADS),
    mixed: results.filter(r => r.classification === CONSISTENCY.MIXED),
    noCodeRefs: results.filter(r => r.classification === CONSISTENCY.NO_CODE_REFS),
  };
}

/**
 * Batch wrapper: classify all documents at once.
 * Loads history and refs once, then classifies each doc.
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 * @param {string} projectRoot - Path to project root
 * @param {Array<{id: string, name: string}>} docs - Documents to classify
 * @param {string[]} [pendingManualEdits] - Doc IDs explicitly marked as human-edited
 * @returns {Array<Object>} - Consistency results per document
 */
function classifyAll(lassoDir, projectRoot, docs, pendingManualEdits) {
  const historyPath = path.join(lassoDir, 'doc-history.json');
  let historyData = {};
  try {
    historyData = JSON.parse(require('fs').readFileSync(historyPath, 'utf8'));
  } catch (_) {}

  const refsJsonMod = require('./refs-json');
  const refsData = refsJsonMod.load(lassoDir);

  return checkConsistency(lassoDir, projectRoot, docs, historyData, refsData, pendingManualEdits);
}

module.exports = {
  checkConsistency,
  getLatestCodeDate,
};
