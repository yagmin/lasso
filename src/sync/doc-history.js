'use strict';

const fs = require('fs');
const path = require('path');

const { compare: semverCompare } = require('../util/semver');
const HISTORY_VERSION = 1;

/**
 * Default empty doc-history.json structure.
 */
function createEmpty() {
  return {
    version: HISTORY_VERSION,
    documents: {},
  };
}

/**
 * Load doc-history.json from the .lasso/ directory.
 * Returns the parsed object, or a fresh empty structure if missing/invalid.
 */
function load(lassoDir) {
  const filePath = path.join(lassoDir, 'doc-history.json');
  if (!fs.existsSync(filePath)) return createEmpty();

  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object') {
      return createEmpty();
    }

    if (data.version !== HISTORY_VERSION) {
      return createEmpty();
    }

    // Ensure required fields
    data.documents = data.documents || {};
    return data;
  } catch (e) {
    return createEmpty();
  }
}

/**
 * Save doc-history.json to the .lasso/ directory.
 */
function save(lassoDir, data) {
  const filePath = path.join(lassoDir, 'doc-history.json');
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

// ─── Version Arithmetic ────────────────────────────────────────────────

/**
 * Parse a semver string into { major, minor, patch }.
 * Returns { major: 0, minor: 0, patch: 0 } on failure.
 */
function parseVersion(versionStr) {
  if (!versionStr || typeof versionStr !== 'string') {
    return { major: 0, minor: 0, patch: 0 };
  }
  const parts = versionStr.split('.').map(n => parseInt(n, 10));
  return {
    major: isNaN(parts[0]) ? 0 : parts[0],
    minor: isNaN(parts[1]) ? 0 : parts[1],
    patch: isNaN(parts[2]) ? 0 : parts[2],
  };
}

/**
 * Format a version object as a semver string.
 */
function formatVersion(v) {
  return `${v.major}.${v.minor}.${v.patch}`;
}

/**
 * Bump a version string by the given level.
 * @param {string} currentVersion - e.g. "1.2.3"
 * @param {'major'|'minor'|'patch'} level - bump level
 * @returns {string} - e.g. "2.0.0", "1.3.0", or "1.2.4"
 */
function bumpVersion(currentVersion, level) {
  const v = parseVersion(currentVersion);
  if (level === 'major') {
    v.major++;
    v.minor = 0;
    v.patch = 0;
  } else if (level === 'minor') {
    v.minor++;
    v.patch = 0;
  } else {
    v.patch++;
  }
  return formatVersion(v);
}

// ─── Document Revision Tracking ────────────────────────────────────────

/**
 * Record a new revision for a document.
 *
 * @param {Object} data - The doc-history.json data object
 * @param {string} docId - e.g. "n-ab3f2k", "p-i9j0x2"
 * @param {Object} options
 * @param {string} options.author - "human" or "machine"
 * @param {'browser'|'editor'|'cli'|'machine'} [options.source] - Where the edit originated
 * @param {string} [options.command] - Command that generated the change (e.g. "generate", "revise")
 * @param {string} [options.summary] - Human-readable summary of the change
 * @param {string} [options.commit] - Git commit hash
 * @param {'major'|'minor'|'patch'} [options.bump] - Version bump level (default: "minor" for human, context-dependent for machine)
 * @returns {string} - The new version string
 */
function recordRevision(data, docId, options) {
  const { author, source, command, summary, commit } = options;
  const bump = options.bump || (author === 'human' ? 'minor' : 'minor');

  if (!data.documents[docId]) {
    data.documents[docId] = {
      currentVersion: '0.0.0',
      revisions: [],
    };
  }

  const doc = data.documents[docId];
  const newVersion = bumpVersion(doc.currentVersion, bump);

  const revision = {
    version: newVersion,
    date: new Date().toISOString(),
    author,
  };

  if (source) revision.source = source;
  if (commit) revision.commit = commit;
  if (command) revision.command = command;
  if (summary) revision.summary = summary;

  doc.revisions.push(revision);
  doc.currentVersion = newVersion;

  return newVersion;
}

/**
 * Record initial creation of a document (major version 1.0.0).
 *
 * @param {Object} data - The doc-history.json data object
 * @param {string} docId - e.g. "n-ab3f2k"
 * @param {Object} options
 * @param {string} options.author - "human" or "machine"
 * @param {'browser'|'editor'|'cli'|'machine'} [options.source] - Where the edit originated
 * @param {string} [options.command] - e.g. "generate"
 * @param {string} [options.summary] - e.g. "Initial creation"
 * @param {string} [options.commit] - Git commit hash
 * @returns {string} - "1.0.0"
 */
function recordCreation(data, docId, options) {
  const { author, source, command, summary, commit } = options;

  data.documents[docId] = {
    currentVersion: '1.0.0',
    revisions: [{
      version: '1.0.0',
      date: new Date().toISOString(),
      author,
      ...(source && { source }),
      ...(commit && { commit }),
      ...(command && { command }),
      summary: summary || 'Initial creation',
    }],
  };

  return '1.0.0';
}

/**
 * Get the current version for a document.
 * Returns null if no history exists.
 */
function getCurrentVersion(data, docId) {
  const doc = data.documents[docId];
  return doc ? doc.currentVersion : null;
}

/**
 * Get the latest revision entry for a document.
 * Returns null if no history exists.
 */
function getLatestRevision(data, docId) {
  const doc = data.documents[docId];
  if (!doc || !doc.revisions || doc.revisions.length === 0) return null;
  return doc.revisions[doc.revisions.length - 1];
}

/**
 * Get the latest human revision entry for a document.
 * Returns null if no human revision exists.
 */
function getLatestHumanRevision(data, docId) {
  const doc = data.documents[docId];
  if (!doc || !doc.revisions || doc.revisions.length === 0) return null;

  for (let i = doc.revisions.length - 1; i >= 0; i--) {
    if (doc.revisions[i].author === 'human') {
      return doc.revisions[i];
    }
  }
  return null;
}

/**
 * Get the latest machine revision entry for a document.
 * Returns null if no machine revision exists.
 */
function getLatestMachineRevision(data, docId) {
  const doc = data.documents[docId];
  if (!doc || !doc.revisions || doc.revisions.length === 0) return null;

  for (let i = doc.revisions.length - 1; i >= 0; i--) {
    if (doc.revisions[i].author === 'machine') {
      return doc.revisions[i];
    }
  }
  return null;
}

/**
 * Get all revision entries for a document.
 * Returns empty array if no history exists.
 */
function getRevisions(data, docId) {
  const doc = data.documents[docId];
  if (!doc || !doc.revisions) return [];
  return doc.revisions;
}

/**
 * Check if a document has any history at all.
 */
function hasHistory(data, docId) {
  return !!data.documents[docId];
}

/**
 * Get all document IDs that have history.
 */
function getAllDocIds(data) {
  return Object.keys(data.documents);
}

/**
 * Remove history for a document (e.g. on deletion/deprecation).
 */
function removeDocument(data, docId) {
  delete data.documents[docId];
}

/**
 * Deduplicate revision entries by version; keep one per version (later date wins).
 * Returns sorted revisions and the max version string. Used by merge driver and merge-check --fix.
 *
 * @param {Array<{ version: string, date?: string, [key: string]: unknown }>} revisions
 * @returns {{ revisions: Array, currentVersion: string }}
 */
function deduplicateRevisions(revisions) {
  if (!Array.isArray(revisions) || revisions.length === 0) {
    return { revisions: [], currentVersion: '0.0.0' };
  }
  const byVersion = new Map();
  for (const r of revisions) {
    const v = r && r.version != null ? String(r.version) : '0.0.0';
    const existing = byVersion.get(v);
    const rDate = r.date || '';
    const existingDate = existing && existing.date ? existing.date : '';
    if (!existing || rDate > existingDate) {
      byVersion.set(v, r);
    }
  }
  const sorted = [...byVersion.values()].sort((a, b) => {
    const c = semverCompare(a.version, b.version);
    if (c !== 0) return c;
    return (a.date || '').localeCompare(b.date || '');
  });
  let maxVer = '0.0.0';
  for (const r of sorted) {
    if (semverCompare(r.version, maxVer) > 0) maxVer = r.version;
  }
  return { revisions: sorted, currentVersion: maxVer };
}

module.exports = {
  HISTORY_VERSION,
  createEmpty,
  load,
  save,
  parseVersion,
  formatVersion,
  bumpVersion,
  recordRevision,
  recordCreation,
  getCurrentVersion,
  getLatestRevision,
  getLatestHumanRevision,
  getLatestMachineRevision,
  getRevisions,
  hasHistory,
  getAllDocIds,
  removeDocument,
  deduplicateRevisions,
};
