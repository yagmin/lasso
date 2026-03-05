'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Document status read/write utility.
 *
 * Manages the Status field in Lasso document frontmatter and enforces
 * valid status transitions.
 */

const VALID_STATUSES = ['draft', 'active', 'pending-review', 'conflict', 'deprecated'];

/**
 * Map of valid transitions: from → Set of allowed targets.
 */
const TRANSITIONS = {
  'draft':          new Set(['active']),
  'active':         new Set(['draft', 'pending-review', 'conflict', 'deprecated']),
  'pending-review': new Set(['active', 'draft', 'conflict', 'deprecated']),
  'conflict':       new Set(['active', 'draft', 'deprecated']),
  'deprecated':     new Set([]), // terminal state
};

const STATUS_LINE_RE = /^(>\s*\*\*Status:\*\*\s*)(\w[\w-]*)(.*)/m;
const VERSION_LINE_RE = /^(>\s*\*\*Version:\*\*\s*.+)$/m;
const UPDATED_LINE_RE = /^(>\s*\*\*Updated:\*\*\s*)(.+)$/m;

/**
 * Read the Status value from a document's frontmatter.
 * Returns 'draft' if no Status line is found.
 *
 * @param {string} filePath - Absolute path to the document
 * @returns {string} The current status value
 */
function readDocumentStatus(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  const match = content.match(/\*\*Status:\*\*\s*(\w[\w-]*)/);
  return match ? match[1].trim() : 'draft';
}

/**
 * Update the Status field in a document's frontmatter.
 * If no Status line exists, inserts one after the Version line.
 * Also updates the Updated field to the current date.
 *
 * @param {string} filePath - Absolute path to the document
 * @param {string} newStatus - The new status value
 * @returns {{ success: boolean, oldStatus: string, newStatus: string }}
 */
function updateDocumentStatus(filePath, newStatus) {
  let content = fs.readFileSync(filePath, 'utf8');
  const statusMatch = content.match(/\*\*Status:\*\*\s*(\w[\w-]*)/);
  const oldStatus = statusMatch ? statusMatch[1].trim() : 'draft';

  if (oldStatus === newStatus) {
    return { success: true, oldStatus, newStatus };
  }

  const today = new Date().toISOString().slice(0, 10);

  if (STATUS_LINE_RE.test(content)) {
    // Replace existing Status line value
    content = content.replace(STATUS_LINE_RE, `$1${newStatus}$3`);
  } else {
    // No Status line — insert after Version line
    if (VERSION_LINE_RE.test(content)) {
      content = content.replace(VERSION_LINE_RE, `$1\n> **Status:** ${newStatus}`);
    } else {
      // No Version line either — prepend Status after the first blockquote line
      const firstBq = content.match(/^(>.*\n)/m);
      if (firstBq) {
        content = content.replace(firstBq[0], `${firstBq[0]}> **Status:** ${newStatus}\n`);
      } else {
        // Last resort: prepend
        content = `> **Status:** ${newStatus}\n\n${content}`;
      }
    }
  }

  // Update the Updated field
  if (UPDATED_LINE_RE.test(content)) {
    content = content.replace(UPDATED_LINE_RE, `$1${today}`);
  }

  fs.writeFileSync(filePath, content, 'utf8');

  return { success: true, oldStatus, newStatus };
}

/**
 * Check whether a status transition is valid.
 *
 * @param {string} from - Current status
 * @param {string} to - Target status
 * @returns {boolean}
 */
function isValidTransition(from, to) {
  const allowed = TRANSITIONS[from];
  if (!allowed) return false;
  return allowed.has(to);
}

/**
 * Apply multiple status transitions.
 *
 * @param {{ filePath: string, newStatus: string }[]} updates
 * @returns {{ filePath: string, success: boolean, oldStatus: string, newStatus: string }[]}
 */
function batchUpdateStatus(updates) {
  const results = [];
  for (const { filePath, newStatus } of updates) {
    const result = updateDocumentStatus(filePath, newStatus);
    results.push({ filePath, ...result });
  }
  return results;
}

/**
 * Check whether a document file has draft status.
 *
 * @param {string} filePath - Absolute path to the document
 * @returns {boolean}
 */
function isDraft(filePath) {
  return readDocumentStatus(filePath) === 'draft';
}

/**
 * Scan all doc directories and return the Set of doc IDs that are drafts.
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 * @returns {Set<string>}
 */
function loadDraftDocIds(lassoDir) {
  const draftIds = new Set();
  const dirs = ['nuggets', 'processes', 'tools', 'contexts'];
  for (const sub of dirs) {
    const dir = path.join(lassoDir, sub);
    if (!fs.existsSync(dir)) continue;
    let files;
    try { files = fs.readdirSync(dir); } catch (_) { continue; }
    for (const f of files) {
      if (!f.endsWith('.md')) continue;
      const filePath = path.join(dir, f);
      if (readDocumentStatus(filePath) === 'draft') {
        draftIds.add(f.replace('.md', ''));
      }
    }
  }
  return draftIds;
}

module.exports = {
  VALID_STATUSES,
  TRANSITIONS,
  readDocumentStatus,
  updateDocumentStatus,
  isValidTransition,
  batchUpdateStatus,
  isDraft,
  loadDraftDocIds,
};
