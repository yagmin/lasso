'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { mergeRefs, rebuildByFileInline } = require('../../src/merge/refs-merge-driver');

describe('refs-merge-driver', () => {
  // ── mergeRefs: union of new keys ──────────────────────────────────────

  describe('union merge — new keys from each branch', () => {
    it('adds keys that only exist in theirs', () => {
      const ancestor = { version: 2, refs: {}, byFile: {} };
      const ours = { version: 2, refs: { 'n-aaaa': { files: [{ path: 'a.js' }] } }, byFile: {} };
      const theirs = { version: 2, refs: { 'n-bbbb': { files: [{ path: 'b.js' }] } }, byFile: {} };

      const result = mergeRefs(ancestor, ours, theirs);

      assert.ok(result.refs['n-aaaa'], 'should keep ours key');
      assert.ok(result.refs['n-bbbb'], 'should add theirs key');
      assert.strictEqual(Object.keys(result.refs).length, 2);
    });

    it('adds keys that only exist in ours', () => {
      const ancestor = { version: 2, refs: {}, byFile: {} };
      const ours = { version: 2, refs: { 'n-cccc': { files: [] } }, byFile: {} };
      const theirs = { version: 2, refs: {}, byFile: {} };

      const result = mergeRefs(ancestor, ours, theirs);

      assert.ok(result.refs['n-cccc']);
      assert.strictEqual(Object.keys(result.refs).length, 1);
    });

    it('merges new keys from both branches simultaneously', () => {
      const ancestor = { version: 2, refs: { 'n-base': { files: [] } }, byFile: {} };
      const ours = {
        version: 2,
        refs: { 'n-base': { files: [] }, 'n-ours': { files: [{ path: 'ours.js' }] } },
        byFile: {},
      };
      const theirs = {
        version: 2,
        refs: { 'n-base': { files: [] }, 'n-them': { files: [{ path: 'them.js' }] } },
        byFile: {},
      };

      const result = mergeRefs(ancestor, ours, theirs);

      assert.ok(result.refs['n-base']);
      assert.ok(result.refs['n-ours']);
      assert.ok(result.refs['n-them']);
      assert.strictEqual(Object.keys(result.refs).length, 3);
    });
  });

  // ── mergeRefs: conflict resolution ────────────────────────────────────

  describe('conflict resolution — both sides modify same key', () => {
    it('keeps ours when both modified the same key', () => {
      const ancestor = { version: 2, refs: { 'n-aaaa': { files: [{ path: 'old.js' }] } }, byFile: {} };
      const ours = { version: 2, refs: { 'n-aaaa': { files: [{ path: 'ours.js' }] } }, byFile: {} };
      const theirs = { version: 2, refs: { 'n-aaaa': { files: [{ path: 'theirs.js' }] } }, byFile: {} };

      const result = mergeRefs(ancestor, ours, theirs);

      assert.deepStrictEqual(result.refs['n-aaaa'].files, [{ path: 'ours.js' }]);
    });

    it('takes theirs when only theirs changed', () => {
      const ancestor = { version: 2, refs: { 'n-aaaa': { files: [{ path: 'old.js' }] } }, byFile: {} };
      const ours = { version: 2, refs: { 'n-aaaa': { files: [{ path: 'old.js' }] } }, byFile: {} };
      const theirs = { version: 2, refs: { 'n-aaaa': { files: [{ path: 'new.js' }] } }, byFile: {} };

      const result = mergeRefs(ancestor, ours, theirs);

      assert.deepStrictEqual(result.refs['n-aaaa'].files, [{ path: 'new.js' }]);
    });

    it('keeps ours when only ours changed', () => {
      const ancestor = { version: 2, refs: { 'n-aaaa': { files: [{ path: 'old.js' }] } }, byFile: {} };
      const ours = { version: 2, refs: { 'n-aaaa': { files: [{ path: 'new.js' }] } }, byFile: {} };
      const theirs = { version: 2, refs: { 'n-aaaa': { files: [{ path: 'old.js' }] } }, byFile: {} };

      const result = mergeRefs(ancestor, ours, theirs);

      assert.deepStrictEqual(result.refs['n-aaaa'].files, [{ path: 'new.js' }]);
    });

    it('keeps ours when neither side changed', () => {
      const ancestor = { version: 2, refs: { 'n-aaaa': { files: [{ path: 'same.js' }] } }, byFile: {} };
      const ours = { version: 2, refs: { 'n-aaaa': { files: [{ path: 'same.js' }] } }, byFile: {} };
      const theirs = { version: 2, refs: { 'n-aaaa': { files: [{ path: 'same.js' }] } }, byFile: {} };

      const result = mergeRefs(ancestor, ours, theirs);

      assert.deepStrictEqual(result.refs['n-aaaa'].files, [{ path: 'same.js' }]);
    });
  });

  // ── mergeRefs: deletions ──────────────────────────────────────────────

  describe('deletion handling', () => {
    it('honors deletion when theirs deleted and ours unchanged', () => {
      const ancestor = { version: 2, refs: { 'n-del': { files: [{ path: 'x.js' }] } }, byFile: {} };
      const ours = { version: 2, refs: { 'n-del': { files: [{ path: 'x.js' }] } }, byFile: {} };
      const theirs = { version: 2, refs: {}, byFile: {} };

      const result = mergeRefs(ancestor, ours, theirs);

      assert.strictEqual(result.refs['n-del'], undefined, 'should be deleted');
    });

    it('honors deletion when ours deleted and theirs unchanged', () => {
      const ancestor = { version: 2, refs: { 'n-del': { files: [{ path: 'x.js' }] } }, byFile: {} };
      const ours = { version: 2, refs: {}, byFile: {} };
      const theirs = { version: 2, refs: { 'n-del': { files: [{ path: 'x.js' }] } }, byFile: {} };

      const result = mergeRefs(ancestor, ours, theirs);

      assert.strictEqual(result.refs['n-del'], undefined, 'should be deleted');
    });

    it('keeps theirs modification when ours deleted but theirs modified', () => {
      const ancestor = { version: 2, refs: { 'n-del': { files: [{ path: 'x.js' }] } }, byFile: {} };
      const ours = { version: 2, refs: {}, byFile: {} };
      const theirs = { version: 2, refs: { 'n-del': { files: [{ path: 'modified.js' }] } }, byFile: {} };

      const result = mergeRefs(ancestor, ours, theirs);

      assert.ok(result.refs['n-del'], 'should keep theirs modification');
      assert.deepStrictEqual(result.refs['n-del'].files, [{ path: 'modified.js' }]);
    });

    it('keeps ours modification when theirs deleted but ours modified', () => {
      const ancestor = { version: 2, refs: { 'n-del': { files: [{ path: 'x.js' }] } }, byFile: {} };
      const ours = { version: 2, refs: { 'n-del': { files: [{ path: 'modified.js' }] } }, byFile: {} };
      const theirs = { version: 2, refs: {}, byFile: {} };

      const result = mergeRefs(ancestor, ours, theirs);

      assert.ok(result.refs['n-del'], 'should keep ours modification');
      assert.deepStrictEqual(result.refs['n-del'].files, [{ path: 'modified.js' }]);
    });

    it('omits key when both sides deleted', () => {
      const ancestor = { version: 2, refs: { 'n-del': { files: [{ path: 'x.js' }] } }, byFile: {} };
      const ours = { version: 2, refs: {}, byFile: {} };
      const theirs = { version: 2, refs: {}, byFile: {} };

      const result = mergeRefs(ancestor, ours, theirs);

      assert.strictEqual(result.refs['n-del'], undefined);
    });
  });

  // ── mergeRefs: version handling ───────────────────────────────────────

  describe('version handling', () => {
    it('takes the max version', () => {
      const ancestor = { version: 1, refs: {}, byFile: {} };
      const ours = { version: 2, refs: {}, byFile: {} };
      const theirs = { version: 3, refs: {}, byFile: {} };

      const result = mergeRefs(ancestor, ours, theirs);

      assert.strictEqual(result.version, 3);
    });

    it('handles missing version gracefully', () => {
      const result = mergeRefs({}, { refs: {} }, { refs: {} });
      assert.strictEqual(result.version, 0);
    });
  });

  // ── mergeRefs: byFile rebuild ─────────────────────────────────────────

  describe('byFile rebuild', () => {
    it('rebuilds byFile from merged refs', () => {
      const ancestor = { version: 2, refs: {}, byFile: {} };
      const ours = {
        version: 2,
        refs: { 'n-aaaa': { files: [{ path: 'src/a.js' }], functions: [{ path: 'src/a.js', name: 'foo' }] } },
        byFile: {},
      };
      const theirs = {
        version: 2,
        refs: { 'n-bbbb': { files: [{ path: 'src/b.js' }], types: [{ path: 'src/b.js', name: 'Bar' }] } },
        byFile: {},
      };

      const result = mergeRefs(ancestor, ours, theirs);

      assert.deepStrictEqual(result.byFile['src/a.js'], ['n-aaaa']);
      assert.deepStrictEqual(result.byFile['src/b.js'], ['n-bbbb']);
    });
  });

  // ── mergeRefs: edge cases ─────────────────────────────────────────────

  describe('edge cases', () => {
    it('handles empty ancestor', () => {
      const ancestor = { version: 2, refs: {}, byFile: {} };
      const ours = { version: 2, refs: { 'n-aaaa': { files: [] } }, byFile: {} };
      const theirs = { version: 2, refs: { 'n-bbbb': { files: [] } }, byFile: {} };

      const result = mergeRefs(ancestor, ours, theirs);

      assert.strictEqual(Object.keys(result.refs).length, 2);
    });

    it('handles null/undefined fields gracefully', () => {
      const result = mergeRefs(null, { version: 2 }, { version: 2 });
      assert.deepStrictEqual(result.refs, {});
    });

    it('handles new key in both ours and theirs (not in ancestor) — ours wins', () => {
      const ancestor = { version: 2, refs: {}, byFile: {} };
      const ours = { version: 2, refs: { 'n-same': { files: [{ path: 'ours.js' }] } }, byFile: {} };
      const theirs = { version: 2, refs: { 'n-same': { files: [{ path: 'theirs.js' }] } }, byFile: {} };

      const result = mergeRefs(ancestor, ours, theirs);

      assert.deepStrictEqual(result.refs['n-same'].files, [{ path: 'ours.js' }]);
    });
  });

  // ── rebuildByFileInline ───────────────────────────────────────────────

  describe('rebuildByFileInline', () => {
    it('builds byFile from files, functions, and types', () => {
      const data = {
        version: 2,
        refs: {
          'n-aaaa': {
            files: [{ path: 'a.js' }],
            functions: [{ path: 'a.js', name: 'fn' }, { path: 'b.js', name: 'gn' }],
            types: [{ path: 'c.js', name: 'T' }],
          },
        },
        byFile: {},
      };

      rebuildByFileInline(data);

      assert.deepStrictEqual(data.byFile['a.js'], ['n-aaaa']);
      assert.deepStrictEqual(data.byFile['b.js'], ['n-aaaa']);
      assert.deepStrictEqual(data.byFile['c.js'], ['n-aaaa']);
    });

    it('handles refs with no files/functions/types', () => {
      const data = {
        version: 2,
        refs: { 'n-aaaa': {} },
        byFile: {},
      };

      rebuildByFileInline(data);

      assert.deepStrictEqual(data.byFile, {});
    });
  });
});
