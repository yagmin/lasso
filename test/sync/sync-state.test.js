'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const syncState = require('../../src/sync/sync-state');

describe('sync-state', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-sync-state-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('createEmpty', () => {
    it('returns object with null fields', () => {
      const empty = syncState.createEmpty();
      assert.deepStrictEqual(empty, {
        lastSync: null,
        lastSyncCommit: null,
        repoCommits: null,
      });
    });
  });

  describe('load', () => {
    it('returns empty state when no files exist', () => {
      const result = syncState.load(tmpDir);
      assert.deepStrictEqual(result, syncState.createEmpty());
    });

    it('reads from .state/sync-state.json when it exists', () => {
      const stateDir = path.join(tmpDir, '.state');
      fs.mkdirSync(stateDir, { recursive: true });
      const data = { lastSync: '2025-01-01T00:00:00Z', lastSyncCommit: 'abc123', repoCommits: null };
      fs.writeFileSync(path.join(stateDir, 'sync-state.json'), JSON.stringify(data));

      const result = syncState.load(tmpDir);
      assert.strictEqual(result.lastSync, '2025-01-01T00:00:00Z');
      assert.strictEqual(result.lastSyncCommit, 'abc123');
    });

    it('migrates from refs.json when sync-state.json is missing', () => {
      const refsData = {
        version: '1.0.0',
        lastSync: '2024-12-01T00:00:00Z',
        lastSyncCommit: 'def456',
        refs: {},
        byFile: {},
      };
      fs.writeFileSync(path.join(tmpDir, 'refs.json'), JSON.stringify(refsData));

      const result = syncState.load(tmpDir);
      assert.strictEqual(result.lastSync, '2024-12-01T00:00:00Z');
      assert.strictEqual(result.lastSyncCommit, 'def456');

      // Should have written sync-state.json for future loads
      assert.ok(fs.existsSync(path.join(tmpDir, '.state', 'sync-state.json')));
    });

    it('does not migrate from refs.json when it has no sync fields', () => {
      const refsData = { version: '1.0.0', refs: {}, byFile: {} };
      fs.writeFileSync(path.join(tmpDir, 'refs.json'), JSON.stringify(refsData));

      const result = syncState.load(tmpDir);
      assert.deepStrictEqual(result, syncState.createEmpty());
    });
  });

  describe('save', () => {
    it('writes to .state/sync-state.json', () => {
      const data = { lastSync: '2025-02-01T00:00:00Z', lastSyncCommit: 'xyz789', repoCommits: null };
      syncState.save(tmpDir, data);

      const filePath = path.join(tmpDir, '.state', 'sync-state.json');
      assert.ok(fs.existsSync(filePath));
      const loaded = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      assert.strictEqual(loaded.lastSyncCommit, 'xyz789');
    });

    it('creates .state/ directory if missing', () => {
      syncState.save(tmpDir, syncState.createEmpty());
      assert.ok(fs.existsSync(path.join(tmpDir, '.state')));
    });
  });

  describe('updateSyncState', () => {
    it('sets lastSync timestamp and commitHash', () => {
      const data = syncState.createEmpty();
      syncState.updateSyncState(data, 'abc123', null);
      assert.strictEqual(data.lastSyncCommit, 'abc123');
      assert.ok(data.lastSync); // ISO timestamp set
    });

    it('updates repoCommits when provided', () => {
      const data = syncState.createEmpty();
      const repos = { frontend: 'aaa', backend: 'bbb' };
      syncState.updateSyncState(data, null, repos);
      assert.deepStrictEqual(data.repoCommits, repos);
    });
  });
});
