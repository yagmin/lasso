'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  HISTORY_VERSION,
  createEmpty,
  parseVersion,
  formatVersion,
  bumpVersion,
  recordCreation,
  recordRevision,
  getCurrentVersion,
  getLatestRevision,
  getLatestHumanRevision,
  getLatestMachineRevision,
  getRevisions,
  hasHistory,
  getAllDocIds,
  removeDocument,
  deduplicateRevisions,
} = require('../../src/sync/doc-history');

describe('doc-history', () => {
  // ── createEmpty ────────────────────────────────────────────────────────

  describe('createEmpty', () => {
    it('returns a valid empty structure', () => {
      const empty = createEmpty();
      assert.strictEqual(empty.version, HISTORY_VERSION);
      assert.deepStrictEqual(empty.documents, {});
    });
  });

  // ── parseVersion / formatVersion ───────────────────────────────────────

  describe('parseVersion', () => {
    it('parses valid version string', () => {
      assert.deepStrictEqual(parseVersion('1.2.3'), { major: 1, minor: 2, patch: 3 });
    });

    it('returns 0.0.0 for null', () => {
      assert.deepStrictEqual(parseVersion(null), { major: 0, minor: 0, patch: 0 });
    });

    it('returns 0.0.0 for non-string', () => {
      assert.deepStrictEqual(parseVersion(123), { major: 0, minor: 0, patch: 0 });
    });

    it('handles partial versions', () => {
      assert.deepStrictEqual(parseVersion('1'), { major: 1, minor: 0, patch: 0 });
    });
  });

  describe('formatVersion', () => {
    it('formats version object', () => {
      assert.strictEqual(formatVersion({ major: 1, minor: 2, patch: 3 }), '1.2.3');
    });
  });

  // ── bumpVersion ────────────────────────────────────────────────────────

  describe('bumpVersion', () => {
    it('bumps patch', () => {
      assert.strictEqual(bumpVersion('1.2.3', 'patch'), '1.2.4');
    });

    it('bumps minor (resets patch)', () => {
      assert.strictEqual(bumpVersion('1.2.3', 'minor'), '1.3.0');
    });

    it('bumps major (resets minor and patch)', () => {
      assert.strictEqual(bumpVersion('1.2.3', 'major'), '2.0.0');
    });

    it('defaults to patch for unknown level', () => {
      assert.strictEqual(bumpVersion('1.2.3', 'unknown'), '1.2.4');
    });

    it('handles 0.0.0 base', () => {
      assert.strictEqual(bumpVersion('0.0.0', 'patch'), '0.0.1');
      assert.strictEqual(bumpVersion('0.0.0', 'minor'), '0.1.0');
      assert.strictEqual(bumpVersion('0.0.0', 'major'), '1.0.0');
    });

    it('handles null version', () => {
      assert.strictEqual(bumpVersion(null, 'patch'), '0.0.1');
    });
  });

  // ── recordCreation ─────────────────────────────────────────────────────

  describe('recordCreation', () => {
    it('creates entry with version 1.0.0', () => {
      const data = createEmpty();
      const version = recordCreation(data, 'n-ab12', { author: 'machine', command: 'generate' });
      assert.strictEqual(version, '1.0.0');
      assert.strictEqual(data.documents['n-ab12'].currentVersion, '1.0.0');
    });

    it('sets initial revision entry', () => {
      const data = createEmpty();
      recordCreation(data, 'n-ab12', { author: 'human', summary: 'Created manually' });
      const revisions = data.documents['n-ab12'].revisions;
      assert.strictEqual(revisions.length, 1);
      assert.strictEqual(revisions[0].version, '1.0.0');
      assert.strictEqual(revisions[0].author, 'human');
      assert.strictEqual(revisions[0].summary, 'Created manually');
    });

    it('defaults summary to "Initial creation"', () => {
      const data = createEmpty();
      recordCreation(data, 'n-ab12', { author: 'machine' });
      assert.strictEqual(data.documents['n-ab12'].revisions[0].summary, 'Initial creation');
    });

    it('includes optional fields when provided', () => {
      const data = createEmpty();
      recordCreation(data, 'n-ab12', {
        author: 'machine',
        source: 'cli',
        command: 'generate',
        commit: 'abc123',
      });
      const rev = data.documents['n-ab12'].revisions[0];
      assert.strictEqual(rev.source, 'cli');
      assert.strictEqual(rev.command, 'generate');
      assert.strictEqual(rev.commit, 'abc123');
    });
  });

  // ── recordRevision ─────────────────────────────────────────────────────

  describe('recordRevision', () => {
    it('bumps version and appends revision', () => {
      const data = createEmpty();
      recordCreation(data, 'n-ab12', { author: 'machine' });
      const newVersion = recordRevision(data, 'n-ab12', { author: 'human', summary: 'Updated' });
      assert.strictEqual(newVersion, '1.1.0');
      assert.strictEqual(data.documents['n-ab12'].currentVersion, '1.1.0');
      assert.strictEqual(data.documents['n-ab12'].revisions.length, 2);
    });

    it('creates entry if missing', () => {
      const data = createEmpty();
      const newVersion = recordRevision(data, 'n-new1', { author: 'human', summary: 'First' });
      assert.strictEqual(newVersion, '0.1.0');
      assert.ok(data.documents['n-new1']);
    });

    it('respects bump level', () => {
      const data = createEmpty();
      recordCreation(data, 'n-ab12', { author: 'machine' });
      const v = recordRevision(data, 'n-ab12', { author: 'machine', bump: 'patch', summary: 'Fix' });
      assert.strictEqual(v, '1.0.1');
    });

    it('includes optional fields', () => {
      const data = createEmpty();
      recordCreation(data, 'n-ab12', { author: 'machine' });
      recordRevision(data, 'n-ab12', {
        author: 'machine',
        source: 'cli',
        command: 'revise',
        commit: 'def456',
        summary: 'Updated refs',
      });
      const rev = data.documents['n-ab12'].revisions[1];
      assert.strictEqual(rev.source, 'cli');
      assert.strictEqual(rev.command, 'revise');
      assert.strictEqual(rev.commit, 'def456');
    });
  });

  // ── getCurrentVersion ──────────────────────────────────────────────────

  describe('getCurrentVersion', () => {
    it('returns current version', () => {
      const data = createEmpty();
      recordCreation(data, 'n-ab12', { author: 'machine' });
      assert.strictEqual(getCurrentVersion(data, 'n-ab12'), '1.0.0');
    });

    it('returns null for unknown doc', () => {
      assert.strictEqual(getCurrentVersion(createEmpty(), 'n-xxxx'), null);
    });
  });

  // ── getLatestRevision ──────────────────────────────────────────────────

  describe('getLatestRevision', () => {
    it('returns the last revision', () => {
      const data = createEmpty();
      recordCreation(data, 'n-ab12', { author: 'machine' });
      recordRevision(data, 'n-ab12', { author: 'human', summary: 'Update' });
      const latest = getLatestRevision(data, 'n-ab12');
      assert.strictEqual(latest.version, '1.1.0');
      assert.strictEqual(latest.author, 'human');
    });

    it('returns null for unknown doc', () => {
      assert.strictEqual(getLatestRevision(createEmpty(), 'n-xxxx'), null);
    });
  });

  // ── getLatestHumanRevision ─────────────────────────────────────────────

  describe('getLatestHumanRevision', () => {
    it('returns the latest human revision', () => {
      const data = createEmpty();
      recordCreation(data, 'n-ab12', { author: 'human' });
      recordRevision(data, 'n-ab12', { author: 'machine', summary: 'Auto' });
      recordRevision(data, 'n-ab12', { author: 'human', summary: 'Manual edit' });
      recordRevision(data, 'n-ab12', { author: 'machine', summary: 'Auto again' });
      const latest = getLatestHumanRevision(data, 'n-ab12');
      assert.strictEqual(latest.summary, 'Manual edit');
    });

    it('returns null when no human revisions', () => {
      const data = createEmpty();
      recordCreation(data, 'n-ab12', { author: 'machine' });
      assert.strictEqual(getLatestHumanRevision(data, 'n-ab12'), null);
    });

    it('returns null for unknown doc', () => {
      assert.strictEqual(getLatestHumanRevision(createEmpty(), 'n-xxxx'), null);
    });
  });

  // ── getLatestMachineRevision ───────────────────────────────────────────

  describe('getLatestMachineRevision', () => {
    it('returns the latest machine revision', () => {
      const data = createEmpty();
      recordCreation(data, 'n-ab12', { author: 'machine' });
      recordRevision(data, 'n-ab12', { author: 'human', summary: 'Edit' });
      const latest = getLatestMachineRevision(data, 'n-ab12');
      assert.strictEqual(latest.version, '1.0.0');
    });

    it('returns null when no machine revisions', () => {
      const data = createEmpty();
      recordCreation(data, 'n-ab12', { author: 'human' });
      assert.strictEqual(getLatestMachineRevision(data, 'n-ab12'), null);
    });
  });

  // ── utility functions ──────────────────────────────────────────────────

  describe('getRevisions', () => {
    it('returns all revisions', () => {
      const data = createEmpty();
      recordCreation(data, 'n-ab12', { author: 'machine' });
      recordRevision(data, 'n-ab12', { author: 'human', summary: 'Edit' });
      assert.strictEqual(getRevisions(data, 'n-ab12').length, 2);
    });

    it('returns empty array for unknown doc', () => {
      assert.deepStrictEqual(getRevisions(createEmpty(), 'n-xxxx'), []);
    });
  });

  describe('hasHistory', () => {
    it('returns true when doc has history', () => {
      const data = createEmpty();
      recordCreation(data, 'n-ab12', { author: 'machine' });
      assert.strictEqual(hasHistory(data, 'n-ab12'), true);
    });

    it('returns false for unknown doc', () => {
      assert.strictEqual(hasHistory(createEmpty(), 'n-xxxx'), false);
    });
  });

  describe('getAllDocIds', () => {
    it('returns all document IDs', () => {
      const data = createEmpty();
      recordCreation(data, 'n-ab12', { author: 'machine' });
      recordCreation(data, 'p-cd34', { author: 'machine' });
      assert.deepStrictEqual(getAllDocIds(data).sort(), ['n-ab12', 'p-cd34']);
    });
  });

  describe('removeDocument', () => {
    it('removes document history', () => {
      const data = createEmpty();
      recordCreation(data, 'n-ab12', { author: 'machine' });
      removeDocument(data, 'n-ab12');
      assert.strictEqual(hasHistory(data, 'n-ab12'), false);
    });
  });

  describe('deduplicateRevisions', () => {
    it('returns empty when no revisions', () => {
      const { revisions, currentVersion } = deduplicateRevisions([]);
      assert.deepStrictEqual(revisions, []);
      assert.strictEqual(currentVersion, '0.0.0');
    });

    it('keeps one entry per version, later date wins', () => {
      const revs = [
        { version: '1.0.0', date: '2025-01-01T10:00:00.000Z', author: 'machine' },
        { version: '1.0.0', date: '2025-01-01T12:00:00.000Z', author: 'human' },
        { version: '1.1.0', date: '2025-01-02T00:00:00.000Z', author: 'machine' },
      ];
      const { revisions, currentVersion } = deduplicateRevisions(revs);
      assert.strictEqual(revisions.length, 2);
      assert.strictEqual(revisions[0].version, '1.0.0');
      assert.strictEqual(revisions[0].date, '2025-01-01T12:00:00.000Z');
      assert.strictEqual(revisions[1].version, '1.1.0');
      assert.strictEqual(currentVersion, '1.1.0');
    });

    it('sorts by semver then date', () => {
      const revs = [
        { version: '1.1.0', date: '2025-01-02T00:00:00.000Z' },
        { version: '1.0.0', date: '2025-01-01T00:00:00.000Z' },
      ];
      const { revisions } = deduplicateRevisions(revs);
      assert.strictEqual(revisions[0].version, '1.0.0');
      assert.strictEqual(revisions[1].version, '1.1.0');
    });
  });
});
