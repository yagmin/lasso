'use strict';

const fs = require('fs');
const path = require('path');
const fileLock = require('../util/file-lock');

/**
 * Local sync state — stored in .lasso/.state/sync-state.json (gitignored).
 *
 * This file tracks per-developer sync position, keeping it out of the
 * git-tracked refs.json so that multiple developers don't conflict on
 * lastSyncCommit.
 *
 * Shape:
 * {
 *   "lastSync": "ISO timestamp",
 *   "lastSyncCommit": "abc123",
 *   "repoCommits": { "prefix": "hash", ... }   // multi-repo only
 * }
 */

function stateFilePath(lassoDir) {
  return path.join(lassoDir, '.state', 'sync-state.json');
}

function createEmpty() {
  return {
    lastSync: null,
    lastSyncCommit: null,
    repoCommits: null,
  };
}

/**
 * Load sync state from .lasso/.state/sync-state.json.
 * Returns empty state if missing or invalid.
 *
 * Falls back to reading lastSync/lastSyncCommit from refs.json for
 * backward compatibility (migration from pre-team-support versions).
 */
function load(lassoDir) {
  const filePath = stateFilePath(lassoDir);

  if (fs.existsSync(filePath)) {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const data = JSON.parse(raw);
      if (data && typeof data === 'object') {
        return {
          lastSync: data.lastSync || null,
          lastSyncCommit: data.lastSyncCommit || null,
          repoCommits: data.repoCommits || null,
        };
      }
    } catch (_) {}
  }

  // Backward compat: migrate from refs.json if sync-state.json doesn't exist
  const refsPath = path.join(lassoDir, 'refs.json');
  if (fs.existsSync(refsPath)) {
    try {
      const refsData = JSON.parse(fs.readFileSync(refsPath, 'utf8'));
      if (refsData && (refsData.lastSync || refsData.lastSyncCommit)) {
        const migrated = {
          lastSync: refsData.lastSync || null,
          lastSyncCommit: refsData.lastSyncCommit || null,
          repoCommits: refsData.repoCommits || null,
        };
        // Write the migrated state so future loads don't re-read refs.json
        save(lassoDir, migrated);
        return migrated;
      }
    } catch (_) {}
  }

  return createEmpty();
}

/**
 * Save sync state to .lasso/.state/sync-state.json.
 */
function save(lassoDir, data) {
  const filePath = stateFilePath(lassoDir);
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  fileLock.withLock(filePath, () => {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  });
}

/**
 * Update sync metadata (called after a successful sync).
 */
function updateSyncState(data, commitHash, repoCommits) {
  data.lastSync = new Date().toISOString();
  if (commitHash) {
    data.lastSyncCommit = commitHash;
  }
  if (repoCommits) {
    data.repoCommits = repoCommits;
  }
  return data;
}

module.exports = {
  load,
  save,
  updateSyncState,
  createEmpty,
};
