'use strict';

const fs = require('fs');
const path = require('path');
const { generateId } = require('../util/id-gen');
const fileLock = require('../util/file-lock');

// State file location: .lasso/.state/update-queue.json
// Shape:
// {
//   "version": 1,
//   "createdAt": "ISO",
//   "lastScanCommit": "abc123",
//   "lastDocScanTime": null|1234567890,  // epoch ms — mtime cutoff for doc-leads detection
//   "items": [
//     {
//       "id": "uq-001",
//       "docId": "n-ab3f",
//       "docName": "Auth Module",
//       "direction": "code-leads"|"doc-leads"|"both",
//       "status": "pending"|"grouped"|"in-progress"|"resolved"|"skipped",
//       "groupId": null,
//       "detectedAt": "ISO",
//       "resolvedAt": null,
//       "codeDate": "ISO"|null,
//       "docDate": "ISO"|null,
//       "changedFiles": ["src/auth.js"],
//       "docDiff": "unified diff or null",
//       "resolution": null|"doc-updated"|"code-planned"|"doc-removed"|"auto-resolved"|"skipped"
//     }
//   ],
//   "groups": [
//     {
//       "id": "grp-001",
//       "label": "Deleted authentication helpers",
//       "action": "remove-docs"|"update-docs"|"plan-code"|"update-cascade",
//       "itemIds": ["uq-005", "uq-006"],
//       "status": "pending"|"resolved",
//       "blockedBy": []
//     }
//   ]
// }

function stateFilePath(lassoDir) {
  return path.join(lassoDir, '.state', 'update-queue.json');
}

function emptyState() {
  return {
    version: 1,
    createdAt: new Date().toISOString(),
    lastScanCommit: null,
    lastDocScanTime: null,
    items: [],
    groups: [],
  };
}

function load(lassoDir) {
  const filePath = stateFilePath(lassoDir);
  if (!fs.existsSync(filePath)) return emptyState();
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const data = JSON.parse(raw);
    if (!data || !Array.isArray(data.items)) return emptyState();
    if (!Array.isArray(data.groups)) data.groups = [];
    return data;
  } catch (e) {
    return emptyState();
  }
}

function save(lassoDir, data) {
  const filePath = stateFilePath(lassoDir);
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  fileLock.withLock(filePath, () => {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  });
}

/**
 * Generate a unique item ID (uq-XXXX).
 * Checks existing items to avoid collisions.
 */
function nextItemId(data) {
  const existing = new Set(data.items.map(i => i.id));
  let id;
  do {
    id = `uq-${generateId()}`;
  } while (existing.has(id));
  return id;
}

/**
 * Generate a unique group ID (grp-XXXX).
 */
function nextGroupId(data) {
  const existing = new Set(data.groups.map(g => g.id));
  let id;
  do {
    id = `grp-${generateId()}`;
  } while (existing.has(id));
  return id;
}

/**
 * Add or upsert an item in the queue.
 * If an item for the same docId already exists and is pending, it is updated.
 *
 * @param {Object} data - The queue state (mutated in place)
 * @param {Object} item - { docId, docName, direction, codeDate, docDate, changedFiles, docDiff }
 * @returns {Object} - The added/updated item
 */
function addItem(data, item) {
  const existing = data.items.find(
    i => i.docId === item.docId && (i.status === 'pending' || i.status === 'grouped')
  );

  if (existing) {
    // Upsert: merge changedFiles, update direction/dates
    if (item.direction) existing.direction = item.direction;
    if (item.codeDate) existing.codeDate = item.codeDate;
    if (item.docDate) existing.docDate = item.docDate;
    if (item.docDiff) existing.docDiff = item.docDiff;
    if (item.docName) existing.docName = item.docName;
    if (item.changedFiles) {
      const merged = new Set(existing.changedFiles || []);
      for (const f of item.changedFiles) merged.add(f);
      existing.changedFiles = [...merged];
    }
    existing.detectedAt = new Date().toISOString();
    return existing;
  }

  const newItem = {
    id: nextItemId(data),
    docId: item.docId,
    docName: item.docName || item.docId,
    direction: item.direction || 'code-leads',
    status: 'pending',
    groupId: null,
    detectedAt: new Date().toISOString(),
    resolvedAt: null,
    codeDate: item.codeDate || null,
    docDate: item.docDate || null,
    changedFiles: item.changedFiles || [],
    docDiff: item.docDiff || null,
    resolution: null,
  };
  data.items.push(newItem);
  return newItem;
}

/**
 * Resolve an item by its ID or docId.
 *
 * @param {Object} data - The queue state (mutated in place)
 * @param {string} idOrDocId - Item ID (uq-*) or document ID (n-*)
 * @param {string} resolution - One of: doc-updated, code-planned, doc-removed, auto-resolved, skipped
 */
function resolveItem(data, idOrDocId, resolution) {
  const item = data.items.find(
    i => (i.id === idOrDocId || i.docId === idOrDocId) && i.status !== 'resolved' && i.status !== 'skipped'
  );
  if (!item) return;
  item.status = resolution === 'skipped' ? 'skipped' : 'resolved';
  item.resolvedAt = new Date().toISOString();
  item.resolution = resolution;
}

/**
 * Add a group to the queue.
 *
 * @param {Object} data - The queue state (mutated in place)
 * @param {Object} group - { label, action, itemIds, blockedBy }
 * @returns {Object} - The added group
 */
function addGroup(data, group) {
  const newGroup = {
    id: nextGroupId(data),
    label: group.label,
    action: group.action,
    itemIds: group.itemIds || [],
    status: 'pending',
    blockedBy: group.blockedBy || [],
  };
  data.groups.push(newGroup);

  // Mark items as grouped
  for (const itemId of newGroup.itemIds) {
    const item = data.items.find(i => i.id === itemId);
    if (item && item.status === 'pending') {
      item.status = 'grouped';
      item.groupId = newGroup.id;
    }
  }

  return newGroup;
}

/**
 * Get group IDs in blockedBy that are not yet resolved.
 *
 * @param {Object} data - The queue state
 * @param {Object} group - Group with blockedBy array
 * @returns {string[]} - IDs of blocking groups that are still pending
 */
function getUnresolvedBlockingGroupIds(data, group) {
  const blockedBy = group.blockedBy || [];
  const resolvedIds = new Set(
    data.groups.filter(g => g.status === 'resolved').map(g => g.id)
  );
  return blockedBy.filter(id => !resolvedIds.has(id));
}

/**
 * Whether a group is blocked from resolution (has unresolved dependencies).
 *
 * @param {Object} data - The queue state
 * @param {Object} group - Group with blockedBy array
 * @returns {boolean}
 */
function isGroupBlocked(data, group) {
  return getUnresolvedBlockingGroupIds(data, group).length > 0;
}

/**
 * Resolve a group and all its items.
 * Does nothing and returns false if the group is blocked by unresolved groups.
 *
 * @param {Object} data - The queue state (mutated in place)
 * @param {string} groupId - Group ID
 * @param {string} resolution - Resolution type for items
 * @returns {boolean} - true if resolved, false if not found or blocked
 */
function resolveGroup(data, groupId, resolution) {
  const group = data.groups.find(g => g.id === groupId);
  if (!group) return false;
  if (isGroupBlocked(data, group)) return false;

  group.status = 'resolved';

  for (const itemId of group.itemIds) {
    resolveItem(data, itemId, resolution);
  }
  return true;
}

/**
 * Get all pending items (not resolved or skipped).
 *
 * @param {Object} data - The queue state
 * @returns {Array} - Pending items
 */
function getPending(data) {
  return data.items.filter(
    i => i.status === 'pending' || i.status === 'grouped' || i.status === 'in-progress'
  );
}

/**
 * Get pending doc IDs.
 *
 * @param {Object} data - The queue state
 * @returns {string[]}
 */
function getPendingDocIds(data) {
  return getPending(data).map(i => i.docId);
}

/**
 * Get summary statistics.
 *
 * @param {Object} data - The queue state
 * @returns {{ total, pending, resolved, skipped, groups: { total, pending, resolved } }}
 */
function getStats(data) {
  return {
    total: data.items.length,
    pending: data.items.filter(i => i.status === 'pending' || i.status === 'grouped' || i.status === 'in-progress').length,
    resolved: data.items.filter(i => i.status === 'resolved').length,
    skipped: data.items.filter(i => i.status === 'skipped').length,
    groups: {
      total: data.groups.length,
      pending: data.groups.filter(g => g.status === 'pending').length,
      resolved: data.groups.filter(g => g.status === 'resolved').length,
    },
  };
}

/**
 * Check if there are any pending items.
 *
 * @param {string} lassoDir
 * @returns {boolean}
 */
function hasPending(lassoDir) {
  const filePath = stateFilePath(lassoDir);
  if (!fs.existsSync(filePath)) return false;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const data = JSON.parse(raw);
    if (!data || !Array.isArray(data.items)) return false;
    return data.items.some(
      i => i.status === 'pending' || i.status === 'grouped' || i.status === 'in-progress'
    );
  } catch (e) {
    return false;
  }
}

module.exports = {
  load,
  save,
  addItem,
  resolveItem,
  addGroup,
  resolveGroup,
  getUnresolvedBlockingGroupIds,
  isGroupBlocked,
  getPending,
  getPendingDocIds,
  getStats,
  hasPending,
};
