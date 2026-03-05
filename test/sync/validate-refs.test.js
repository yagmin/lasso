'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  DRIFT,
  findNameInLines,
  checkNameAtLines,
  estimateNewRange,
  detectNewCode,
} = require('../../src/sync/validate-refs');

// signatureMatches is not exported, but we can test it indirectly
// or we can access it for unit testing via the module internals

describe('validate-refs', () => {
  // ── DRIFT enum ─────────────────────────────────────────────────────────

  describe('DRIFT', () => {
    it('has all 7 expected values', () => {
      assert.strictEqual(DRIFT.SYNCED, 'SYNCED');
      assert.strictEqual(DRIFT.SHIFTED, 'SHIFTED');
      assert.strictEqual(DRIFT.RENAMED, 'RENAMED');
      assert.strictEqual(DRIFT.MOVED, 'MOVED');
      assert.strictEqual(DRIFT.CHANGED, 'CHANGED');
      assert.strictEqual(DRIFT.MISSING, 'MISSING');
      assert.strictEqual(DRIFT.NEW, 'NEW');
    });

    it('has exactly 7 values', () => {
      assert.strictEqual(Object.keys(DRIFT).length, 7);
    });
  });

  // ── findNameInLines ────────────────────────────────────────────────────

  describe('findNameInLines', () => {
    it('finds name with word-boundary matching', () => {
      const lines = ['const x = 1;', 'function myFunc() {', '  return x;', '}'];
      assert.strictEqual(findNameInLines(lines, 'myFunc'), 2);
    });

    it('returns null when name not found', () => {
      const lines = ['const x = 1;', 'const y = 2;'];
      assert.strictEqual(findNameInLines(lines, 'nothere'), null);
    });

    it('returns null for null lines', () => {
      assert.strictEqual(findNameInLines(null, 'foo'), null);
    });

    it('returns null for null name', () => {
      assert.strictEqual(findNameInLines(['some line'], null), null);
    });

    it('does not match partial words', () => {
      const lines = ['const prerender = true;'];
      assert.strictEqual(findNameInLines(lines, 'render'), null);
    });

    it('handles regex-special characters in name', () => {
      const lines = ['const a = obj.method();', 'const b = something;'];
      // The name "obj.method" contains a dot which is special in regex
      // findNameInLines tries exact first, then falls back to bare name
      const result = findNameInLines(lines, 'obj.method');
      // Should find "obj.method" or fall back to "method"
      assert.strictEqual(result, 1);
    });

    it('handles qualified name fallback', () => {
      const lines = ['class MyClass {', '  method() {', '  }', '}'];
      // Looking for "MyClass.method" — should find "method" as bare name fallback
      const result = findNameInLines(lines, 'MyClass.method');
      assert.strictEqual(result, 2);
    });

    it('finds name at first occurrence', () => {
      const lines = ['function foo() {}', 'function bar() {}', 'function foo() {}'];
      assert.strictEqual(findNameInLines(lines, 'foo'), 1);
    });

    it('handles Python-style definitions', () => {
      const lines = ['import os', 'def my_function():', '    pass'];
      assert.strictEqual(findNameInLines(lines, 'my_function'), 2);
    });

    it('handles Go-style definitions', () => {
      const lines = ['package main', '', 'func HandleRequest(w http.ResponseWriter, r *http.Request) {'];
      assert.strictEqual(findNameInLines(lines, 'HandleRequest'), 3);
    });
  });

  // ── checkNameAtLines ───────────────────────────────────────────────────

  describe('checkNameAtLines', () => {
    it('returns found+exact when name is at expected range', () => {
      const lines = ['line1', 'function foo() {', 'line3'];
      const result = checkNameAtLines(lines, 'foo', { start: 2, end: 2 });
      assert.strictEqual(result.found, true);
      assert.strictEqual(result.exact, true);
      assert.strictEqual(result.line, 2);
    });

    it('returns found+not-exact when name is elsewhere', () => {
      const lines = ['line1', 'line2', 'line3', 'function foo() {'];
      const result = checkNameAtLines(lines, 'foo', { start: 1, end: 2 });
      assert.strictEqual(result.found, true);
      assert.strictEqual(result.exact, false);
      assert.strictEqual(result.line, 4);
    });

    it('returns not-found when name is nowhere', () => {
      const lines = ['line1', 'line2', 'line3'];
      const result = checkNameAtLines(lines, 'nothere', { start: 1, end: 3 });
      assert.strictEqual(result.found, false);
      assert.strictEqual(result.line, null);
    });

    it('returns not-found for null inputs', () => {
      assert.deepStrictEqual(
        checkNameAtLines(null, 'foo', { start: 1, end: 1 }),
        { found: false, line: null, exact: false }
      );
      assert.deepStrictEqual(
        checkNameAtLines(['line'], null, { start: 1, end: 1 }),
        { found: false, line: null, exact: false }
      );
      assert.deepStrictEqual(
        checkNameAtLines(['line'], 'foo', null),
        { found: false, line: null, exact: false }
      );
    });

    it('handles qualified name fallback in range check', () => {
      const lines = ['line1', '  method() {', 'line3'];
      const result = checkNameAtLines(lines, 'ClassName.method', { start: 2, end: 2 });
      assert.strictEqual(result.found, true);
    });
  });

  // ── estimateNewRange ───────────────────────────────────────────────────

  describe('estimateNewRange', () => {
    it('preserves width and shifts to new start', () => {
      const result = estimateNewRange({ start: 10, end: 20 }, 30);
      assert.deepStrictEqual(result, { start: 30, end: 40 });
    });

    it('handles single-line range', () => {
      const result = estimateNewRange({ start: 5, end: 5 }, 15);
      assert.deepStrictEqual(result, { start: 15, end: 15 });
    });

    it('returns oldRange when newStartLine is null', () => {
      const oldRange = { start: 10, end: 20 };
      assert.deepStrictEqual(estimateNewRange(oldRange, null), oldRange);
    });

    it('returns oldRange when oldRange is null', () => {
      assert.strictEqual(estimateNewRange(null, 30), null);
    });

    it('handles both null', () => {
      assert.strictEqual(estimateNewRange(null, null), null);
    });
  });

  // ── detectNewCode ──────────────────────────────────────────────────────

  describe('detectNewCode', () => {
    it('returns files not referenced by any nugget', () => {
      const addedFiles = ['src/new.js', 'src/old.js'];
      const refsData = { byFile: { 'src/old.js': ['n-ab12'] } };
      const result = detectNewCode(addedFiles, refsData);
      assert.deepStrictEqual(result, ['src/new.js']);
    });

    it('filters .lasso/ files', () => {
      const addedFiles = ['.lasso/nuggets/new.md', 'src/new.js'];
      const refsData = { byFile: {} };
      const result = detectNewCode(addedFiles, refsData);
      assert.deepStrictEqual(result, ['src/new.js']);
    });

    it('filters non-code files', () => {
      const addedFiles = ['README.md', 'data.json', 'config.yml', 'package-lock.json', 'src/new.js'];
      const refsData = { byFile: {} };
      const result = detectNewCode(addedFiles, refsData);
      assert.deepStrictEqual(result, ['src/new.js']);
    });

    it('returns empty array when all files are referenced', () => {
      const addedFiles = ['src/a.js', 'src/b.js'];
      const refsData = { byFile: { 'src/a.js': ['n-ab12'], 'src/b.js': ['n-cd34'] } };
      const result = detectNewCode(addedFiles, refsData);
      assert.deepStrictEqual(result, []);
    });

    it('returns empty array for empty added files', () => {
      const result = detectNewCode([], { byFile: {} });
      assert.deepStrictEqual(result, []);
    });

    it('handles missing byFile gracefully', () => {
      const result = detectNewCode(['src/a.js'], {});
      assert.deepStrictEqual(result, ['src/a.js']);
    });
  });
});
