'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { mergeAssertions, rebuildIndexesInline } = require('../../src/merge/assertions-merge-driver');

function empty() {
  return { version: 1, assertions: {}, byDoc: {}, byFile: {} };
}

describe('assertions-merge-driver', () => {
  describe('union merge — new keys from each branch', () => {
    it('adds keys that only exist in theirs', () => {
      const ancestor = empty();
      const ours = { version: 1, assertions: { 'a-aaaa': { docId: 'n-x', codeRef: { file: 'a.js' } } }, byDoc: {}, byFile: {} };
      const theirs = { version: 1, assertions: { 'a-bbbb': { docId: 'n-y', codeRef: { file: 'b.js' } } }, byDoc: {}, byFile: {} };

      const result = mergeAssertions(ancestor, ours, theirs);

      assert.ok(result.assertions['a-aaaa']);
      assert.ok(result.assertions['a-bbbb']);
      assert.strictEqual(Object.keys(result.assertions).length, 2);
    });

    it('adds keys that only exist in ours', () => {
      const ancestor = empty();
      const ours = { version: 1, assertions: { 'a-cccc': { docId: 'n-z' } }, byDoc: {}, byFile: {} };
      const theirs = empty();

      const result = mergeAssertions(ancestor, ours, theirs);

      assert.ok(result.assertions['a-cccc']);
      assert.strictEqual(Object.keys(result.assertions).length, 1);
    });

    it('merges new keys from both branches simultaneously', () => {
      const ancestor = { version: 1, assertions: { 'a-base': { docId: 'n-b' } }, byDoc: {}, byFile: {} };
      const ours = { version: 1, assertions: { 'a-base': { docId: 'n-b' }, 'a-ours': { docId: 'n-o', codeRef: { file: 'ours.js' } } }, byDoc: {}, byFile: {} };
      const theirs = { version: 1, assertions: { 'a-base': { docId: 'n-b' }, 'a-them': { docId: 'n-t', codeRef: { file: 'them.js' } } }, byDoc: {}, byFile: {} };

      const result = mergeAssertions(ancestor, ours, theirs);

      assert.ok(result.assertions['a-base']);
      assert.ok(result.assertions['a-ours']);
      assert.ok(result.assertions['a-them']);
      assert.strictEqual(Object.keys(result.assertions).length, 3);
    });
  });

  describe('conflict resolution — both sides modify same key', () => {
    it('keeps ours when both modified the same key', () => {
      const ancestor = { version: 1, assertions: { 'a-aaaa': { docId: 'n-x', codeRef: { file: 'old.js' } } }, byDoc: {}, byFile: {} };
      const ours = { version: 1, assertions: { 'a-aaaa': { docId: 'n-x', codeRef: { file: 'ours.js' }, text: 'ours' } }, byDoc: {}, byFile: {} };
      const theirs = { version: 1, assertions: { 'a-aaaa': { docId: 'n-x', codeRef: { file: 'theirs.js' }, text: 'theirs' } }, byDoc: {}, byFile: {} };

      const result = mergeAssertions(ancestor, ours, theirs);

      assert.strictEqual(result.assertions['a-aaaa'].text, 'ours');
      assert.strictEqual(result.assertions['a-aaaa'].codeRef.file, 'ours.js');
    });

    it('takes theirs when only theirs changed', () => {
      const ancestor = { version: 1, assertions: { 'a-aaaa': { docId: 'n-x', codeRef: { file: 'old.js' } } }, byDoc: {}, byFile: {} };
      const ours = { version: 1, assertions: { 'a-aaaa': { docId: 'n-x', codeRef: { file: 'old.js' } } }, byDoc: {}, byFile: {} };
      const theirs = { version: 1, assertions: { 'a-aaaa': { docId: 'n-x', codeRef: { file: 'new.js' } } }, byDoc: {}, byFile: {} };

      const result = mergeAssertions(ancestor, ours, theirs);

      assert.strictEqual(result.assertions['a-aaaa'].codeRef.file, 'new.js');
    });

    it('keeps ours when only ours changed', () => {
      const ancestor = { version: 1, assertions: { 'a-aaaa': { docId: 'n-x', codeRef: { file: 'old.js' } } }, byDoc: {}, byFile: {} };
      const ours = { version: 1, assertions: { 'a-aaaa': { docId: 'n-x', codeRef: { file: 'new.js' } } }, byDoc: {}, byFile: {} };
      const theirs = { version: 1, assertions: { 'a-aaaa': { docId: 'n-x', codeRef: { file: 'old.js' } } }, byDoc: {}, byFile: {} };

      const result = mergeAssertions(ancestor, ours, theirs);

      assert.strictEqual(result.assertions['a-aaaa'].codeRef.file, 'new.js');
    });

    it('keeps ours when new key in both ours and theirs (not in ancestor)', () => {
      const ancestor = empty();
      const ours = { version: 1, assertions: { 'a-same': { docId: 'n-x', codeRef: { file: 'ours.js' } } }, byDoc: {}, byFile: {} };
      const theirs = { version: 1, assertions: { 'a-same': { docId: 'n-x', codeRef: { file: 'theirs.js' } } }, byDoc: {}, byFile: {} };

      const result = mergeAssertions(ancestor, ours, theirs);

      assert.strictEqual(result.assertions['a-same'].codeRef.file, 'ours.js');
    });
  });

  describe('deletion handling', () => {
    it('honors deletion when theirs deleted and ours unchanged', () => {
      const ancestor = { version: 1, assertions: { 'a-del': { docId: 'n-x', codeRef: { file: 'x.js' } } }, byDoc: {}, byFile: {} };
      const ours = { version: 1, assertions: { 'a-del': { docId: 'n-x', codeRef: { file: 'x.js' } } }, byDoc: {}, byFile: {} };
      const theirs = empty();

      const result = mergeAssertions(ancestor, ours, theirs);

      assert.strictEqual(result.assertions['a-del'], undefined);
    });

    it('honors deletion when ours deleted and theirs unchanged', () => {
      const ancestor = { version: 1, assertions: { 'a-del': { docId: 'n-x', codeRef: { file: 'x.js' } } }, byDoc: {}, byFile: {} };
      const ours = empty();
      const theirs = { version: 1, assertions: { 'a-del': { docId: 'n-x', codeRef: { file: 'x.js' } } }, byDoc: {}, byFile: {} };

      const result = mergeAssertions(ancestor, ours, theirs);

      assert.strictEqual(result.assertions['a-del'], undefined);
    });

    it('keeps theirs modification when ours deleted but theirs modified', () => {
      const ancestor = { version: 1, assertions: { 'a-del': { docId: 'n-x', codeRef: { file: 'x.js' } } }, byDoc: {}, byFile: {} };
      const ours = empty();
      const theirs = { version: 1, assertions: { 'a-del': { docId: 'n-x', codeRef: { file: 'modified.js' } } }, byDoc: {}, byFile: {} };

      const result = mergeAssertions(ancestor, ours, theirs);

      assert.ok(result.assertions['a-del']);
      assert.strictEqual(result.assertions['a-del'].codeRef.file, 'modified.js');
    });

    it('keeps ours modification when theirs deleted but ours modified', () => {
      const ancestor = { version: 1, assertions: { 'a-del': { docId: 'n-x', codeRef: { file: 'x.js' } } }, byDoc: {}, byFile: {} };
      const ours = { version: 1, assertions: { 'a-del': { docId: 'n-x', codeRef: { file: 'modified.js' } } }, byDoc: {}, byFile: {} };
      const theirs = empty();

      const result = mergeAssertions(ancestor, ours, theirs);

      assert.ok(result.assertions['a-del']);
      assert.strictEqual(result.assertions['a-del'].codeRef.file, 'modified.js');
    });

    it('omits key when both sides deleted', () => {
      const ancestor = { version: 1, assertions: { 'a-del': { docId: 'n-x' } }, byDoc: {}, byFile: {} };
      const ours = empty();
      const theirs = empty();

      const result = mergeAssertions(ancestor, ours, theirs);

      assert.strictEqual(result.assertions['a-del'], undefined);
    });
  });

  describe('version and indexes', () => {
    it('sets version to ASSERTIONS_VERSION (1)', () => {
      const result = mergeAssertions(empty(), empty(), empty());
      assert.strictEqual(result.version, 1);
    });

    it('rebuilds byDoc and byFile from merged assertions', () => {
      const ancestor = empty();
      const ours = {
        version: 1,
        assertions: {
          'a-aaaaaa': { docId: 'n-d1', codeRef: { file: 'src/a.js' } },
        },
        byDoc: {},
        byFile: {},
      };
      const theirs = {
        version: 1,
        assertions: {
          'a-bbbbbb': { docId: 'n-d2', codeRef: { file: 'src/b.js' } },
        },
        byDoc: {},
        byFile: {},
      };

      const result = mergeAssertions(ancestor, ours, theirs);

      assert.deepStrictEqual(result.byDoc['n-d1'], ['a-aaaaaa']);
      assert.deepStrictEqual(result.byDoc['n-d2'], ['a-bbbbbb']);
      assert.deepStrictEqual(result.byFile['src/a.js'], ['a-aaaaaa']);
      assert.deepStrictEqual(result.byFile['src/b.js'], ['a-bbbbbb']);
    });
  });

  describe('edge cases', () => {
    it('handles null/undefined ancestor', () => {
      const result = mergeAssertions(null, { version: 1, assertions: {}, byDoc: {}, byFile: {} }, { version: 1, assertions: {}, byDoc: {}, byFile: {} });
      assert.strictEqual(result.version, 1);
      assert.deepStrictEqual(result.assertions, {});
    });
  });

  describe('rebuildIndexesInline', () => {
    it('builds byDoc and byFile from assertions', () => {
      const data = {
        version: 1,
        assertions: {
          'a-111111': { docId: 'n-d1', codeRef: { file: 'a.js' } },
          'a-222222': { docId: 'n-d1', codeRef: { file: 'b.js' } },
          'a-333333': { docId: 'n-d2', codeRef: { file: 'a.js' } },
        },
        byDoc: {},
        byFile: {},
      };

      rebuildIndexesInline(data);

      assert.deepStrictEqual(data.byDoc['n-d1'], ['a-111111', 'a-222222']);
      assert.deepStrictEqual(data.byDoc['n-d2'], ['a-333333']);
      assert.deepStrictEqual(data.byFile['a.js'], ['a-111111', 'a-333333']);
      assert.deepStrictEqual(data.byFile['b.js'], ['a-222222']);
    });

    it('handles assertions with no docId or codeRef', () => {
      const data = {
        version: 1,
        assertions: { 'a-1': {} },
        byDoc: {},
        byFile: {},
      };

      rebuildIndexesInline(data);

      assert.deepStrictEqual(data.byDoc, {});
      assert.deepStrictEqual(data.byFile, {});
    });
  });
});
