'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { mergeDocHistory } = require('../../src/merge/doc-history-merge-driver');

describe('doc-history-merge-driver', () => {
  const empty = { version: 1, documents: {} };

  describe('union of docIds', () => {
    it('unions document IDs from ours and theirs', () => {
      const ancestor = { version: 1, documents: {} };
      const ours = {
        version: 1,
        documents: {
          'n-aaaa': { currentVersion: '1.0.0', revisions: [{ version: '1.0.0', date: '2025-01-01T00:00:00Z', author: 'machine' }] },
        },
      };
      const theirs = {
        version: 1,
        documents: {
          'n-bbbb': { currentVersion: '1.0.0', revisions: [{ version: '1.0.0', date: '2025-01-01T00:00:00Z', author: 'machine' }] },
        },
      };

      const result = mergeDocHistory(ancestor, ours, theirs);

      assert.ok(result.documents['n-aaaa']);
      assert.ok(result.documents['n-bbbb']);
      assert.strictEqual(Object.keys(result.documents).length, 2);
    });

    it('keeps only-ours and only-theirs docs', () => {
      const ours = {
        version: 1,
        documents: {
          'n-ours': { currentVersion: '1.0.0', revisions: [{ version: '1.0.0', date: '2025-01-01T00:00:00Z', author: 'machine' }] },
        },
      };
      const theirs = {
        version: 1,
        documents: {
          'n-theirs': { currentVersion: '1.0.0', revisions: [{ version: '1.0.0', date: '2025-01-01T00:00:00Z', author: 'machine' }] },
        },
      };

      const result = mergeDocHistory(empty, ours, theirs);

      assert.strictEqual(result.documents['n-ours'].currentVersion, '1.0.0');
      assert.strictEqual(result.documents['n-theirs'].currentVersion, '1.0.0');
    });
  });

  describe('revisions union and deduplication', () => {
    it('unions revisions from both sides and deduplicates by version (later date wins)', () => {
      const ancestor = {
        version: 1,
        documents: {
          'n-x': { currentVersion: '1.0.0', revisions: [{ version: '1.0.0', date: '2025-01-01T00:00:00Z', author: 'machine' }] },
        },
      };
      const ours = {
        version: 1,
        documents: {
          'n-x': {
            currentVersion: '1.1.0',
            revisions: [
              { version: '1.0.0', date: '2025-01-01T00:00:00Z', author: 'machine' },
              { version: '1.1.0', date: '2025-01-02T10:00:00Z', author: 'human', summary: 'Ours edit' },
            ],
          },
        },
      };
      const theirs = {
        version: 1,
        documents: {
          'n-x': {
            currentVersion: '1.2.0',
            revisions: [
              { version: '1.0.0', date: '2025-01-01T00:00:00Z', author: 'machine' },
              { version: '1.1.0', date: '2025-01-02T09:00:00Z', author: 'human', summary: 'Theirs edit' },
              { version: '1.2.0', date: '2025-01-03T00:00:00Z', author: 'machine' },
            ],
          },
        },
      };

      const result = mergeDocHistory(ancestor, ours, theirs);

      assert.strictEqual(result.documents['n-x'].revisions.length, 3);
      const v110 = result.documents['n-x'].revisions.find(r => r.version === '1.1.0');
      assert.ok(v110, 'should have 1.1.0');
      assert.strictEqual(v110.date, '2025-01-02T10:00:00Z', 'later date wins');
      assert.strictEqual(result.documents['n-x'].currentVersion, '1.2.0');
    });
  });

  describe('currentVersion takes higher', () => {
    it('sets currentVersion to max of ours and theirs', () => {
      const ours = {
        version: 1,
        documents: {
          'n-y': { currentVersion: '1.2.0', revisions: [{ version: '1.2.0', date: '2025-01-01T00:00:00Z', author: 'machine' }] },
        },
      };
      const theirs = {
        version: 1,
        documents: {
          'n-y': { currentVersion: '1.1.0', revisions: [{ version: '1.1.0', date: '2025-01-01T00:00:00Z', author: 'machine' }] },
        },
      };

      const result = mergeDocHistory(empty, ours, theirs);

      assert.strictEqual(result.documents['n-y'].currentVersion, '1.2.0');
    });

    it('takes theirs when theirs is higher', () => {
      const ours = {
        version: 1,
        documents: {
          'n-z': { currentVersion: '1.0.0', revisions: [{ version: '1.0.0', date: '2025-01-01T00:00:00Z', author: 'machine' }] },
        },
      };
      const theirs = {
        version: 1,
        documents: {
          'n-z': { currentVersion: '2.0.0', revisions: [{ version: '2.0.0', date: '2025-01-02T00:00:00Z', author: 'machine' }] },
        },
      };

      const result = mergeDocHistory(empty, ours, theirs);

      assert.strictEqual(result.documents['n-z'].currentVersion, '2.0.0');
    });
  });

  describe('root version', () => {
    it('uses max of ours and theirs root version', () => {
      const result = mergeDocHistory(
        { version: 1, documents: {} },
        { version: 1, documents: {} },
        { version: 1, documents: {} }
      );
      assert.strictEqual(result.version, 1);
    });
  });

  describe('edge cases', () => {
    it('handles missing documents or revisions', () => {
      const ours = { version: 1, documents: { 'n-a': { currentVersion: '1.0.0', revisions: [] } } };
      const theirs = { version: 1, documents: { 'n-b': {} } };

      const result = mergeDocHistory(empty, ours, theirs);

      assert.strictEqual(result.documents['n-a'].currentVersion, '1.0.0');
      assert.deepStrictEqual(result.documents['n-a'].revisions, []);
      assert.strictEqual(result.documents['n-b'].currentVersion, '0.0.0');
      assert.deepStrictEqual(result.documents['n-b'].revisions, []);
    });

    it('handles null/undefined ancestor and sides', () => {
      const result = mergeDocHistory(null, { version: 1, documents: {} }, { version: 1, documents: {} });
      assert.strictEqual(result.version, 1);
      assert.deepStrictEqual(result.documents, {});
    });
  });
});
