'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  REFS_VERSION,
  createEmpty,
  rebuildByFile,
  setNuggetRefs,
  removeNuggetRefs,
  getFilesForNugget,
  getNuggetsForFile,
  getAllRefsFlat,
  updateRefLines,
  updateRefFile,
  updateRefSignature,
  parseLineRange,
  formatLineRange,
} = require('../../src/sync/refs-json');

// v1 → v2 migration
const { migrateV1toV2 } = (() => {
  // migrateV1toV2 is not exported but we can test it indirectly
  // Actually it IS used internally; let's test via createEmpty + manual version set
  return { migrateV1toV2: null };
})();

describe('refs-json', () => {
  // ── createEmpty ────────────────────────────────────────────────────────

  describe('createEmpty', () => {
    it('returns a valid empty structure', () => {
      const empty = createEmpty();
      assert.strictEqual(empty.version, REFS_VERSION);
      // lastSync/lastSyncCommit moved to sync-state.js (local-only)
      assert.deepStrictEqual(empty.refs, {});
      assert.deepStrictEqual(empty.byFile, {});
    });

    it('returns a new object each time', () => {
      const a = createEmpty();
      const b = createEmpty();
      assert.notStrictEqual(a, b);
      assert.notStrictEqual(a.refs, b.refs);
    });
  });

  // ── normalizeName (tested via setNuggetRefs) ──────────────────────────

  describe('normalizeName (via setNuggetRefs)', () => {
    it('strips dot-qualified prefix from function names', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [],
        functions: [{ name: 'ClassName.method', path: 'src/foo.js', lines: '10-20' }],
        types: [],
      });
      assert.strictEqual(data.refs['n-ab12'].functions[0].name, 'method');
    });

    it('keeps bare names unchanged', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [],
        functions: [{ name: 'myFunction', path: 'src/foo.js' }],
        types: [],
      });
      assert.strictEqual(data.refs['n-ab12'].functions[0].name, 'myFunction');
    });

    it('handles empty name gracefully', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [],
        functions: [{ name: '', path: 'src/foo.js' }],
        types: [],
      });
      assert.strictEqual(data.refs['n-ab12'].functions[0].name, '');
    });

    it('normalizes type names too', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [],
        functions: [],
        types: [{ name: 'Module.MyType', path: 'src/types.ts' }],
      });
      assert.strictEqual(data.refs['n-ab12'].types[0].name, 'MyType');
    });
  });

  // ── setNuggetRefs ──────────────────────────────────────────────────────

  describe('setNuggetRefs', () => {
    it('stores file refs correctly', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [{ path: 'src/main.js', lines: '1-50', desc: 'Main entry' }],
        functions: [],
        types: [],
      });
      assert.strictEqual(data.refs['n-ab12'].files.length, 1);
      assert.strictEqual(data.refs['n-ab12'].files[0].path, 'src/main.js');
      assert.strictEqual(data.refs['n-ab12'].files[0].lines, '1-50');
      assert.strictEqual(data.refs['n-ab12'].files[0].desc, 'Main entry');
    });

    it('stores function refs correctly', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [],
        functions: [{ name: 'doStuff', path: 'src/util.js', lines: '10-20', signature: 'function doStuff(a, b)' }],
        types: [],
      });
      const fn = data.refs['n-ab12'].functions[0];
      assert.strictEqual(fn.name, 'doStuff');
      assert.strictEqual(fn.path, 'src/util.js');
      assert.strictEqual(fn.lines, '10-20');
      assert.strictEqual(fn.signature, 'function doStuff(a, b)');
    });

    it('stores type refs correctly', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [],
        functions: [],
        types: [{ name: 'UserConfig', path: 'src/types.ts', lines: '5-15' }],
      });
      assert.strictEqual(data.refs['n-ab12'].types[0].name, 'UserConfig');
    });

    it('defaults missing fields to null', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [{ path: 'src/main.js' }],
        functions: [{ name: 'foo', path: 'src/foo.js' }],
        types: [{ name: 'Bar', path: 'src/bar.ts' }],
      });
      assert.strictEqual(data.refs['n-ab12'].files[0].lines, null);
      assert.strictEqual(data.refs['n-ab12'].files[0].desc, null);
      assert.strictEqual(data.refs['n-ab12'].functions[0].lines, null);
      assert.strictEqual(data.refs['n-ab12'].functions[0].signature, null);
      assert.strictEqual(data.refs['n-ab12'].types[0].lines, null);
    });

    it('handles missing arrays gracefully', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {});
      assert.deepStrictEqual(data.refs['n-ab12'].files, []);
      assert.deepStrictEqual(data.refs['n-ab12'].functions, []);
      assert.deepStrictEqual(data.refs['n-ab12'].types, []);
    });

    it('rebuilds byFile index', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [{ path: 'src/main.js' }],
        functions: [{ name: 'foo', path: 'src/util.js' }],
        types: [],
      });
      assert.deepStrictEqual(data.byFile['src/main.js'], ['n-ab12']);
      assert.deepStrictEqual(data.byFile['src/util.js'], ['n-ab12']);
    });

    it('uses description field as fallback for desc', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [{ path: 'src/main.js', description: 'Fallback desc' }],
        functions: [],
        types: [],
      });
      assert.strictEqual(data.refs['n-ab12'].files[0].desc, 'Fallback desc');
    });
  });

  // ── rebuildByFile ──────────────────────────────────────────────────────

  describe('rebuildByFile', () => {
    it('builds inverse index from refs', () => {
      const data = createEmpty();
      data.refs = {
        'n-ab12': {
          files: [{ path: 'src/a.js' }],
          functions: [{ name: 'foo', path: 'src/b.js' }],
          types: [],
        },
        'n-cd34': {
          files: [{ path: 'src/a.js' }],
          functions: [],
          types: [{ name: 'X', path: 'src/c.js' }],
        },
      };
      rebuildByFile(data);
      assert.deepStrictEqual(data.byFile['src/a.js'].sort(), ['n-ab12', 'n-cd34']);
      assert.deepStrictEqual(data.byFile['src/b.js'], ['n-ab12']);
      assert.deepStrictEqual(data.byFile['src/c.js'], ['n-cd34']);
    });

    it('deduplicates nugget IDs per file', () => {
      const data = createEmpty();
      data.refs = {
        'n-ab12': {
          files: [{ path: 'src/a.js' }],
          functions: [{ name: 'foo', path: 'src/a.js' }],
          types: [{ name: 'Bar', path: 'src/a.js' }],
        },
      };
      rebuildByFile(data);
      assert.strictEqual(data.byFile['src/a.js'].length, 1);
    });

    it('handles empty refs', () => {
      const data = createEmpty();
      rebuildByFile(data);
      assert.deepStrictEqual(data.byFile, {});
    });
  });

  // ── getAllRefsFlat ──────────────────────────────────────────────────────

  describe('getAllRefsFlat', () => {
    it('flattens all ref types with refType tag', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [{ path: 'src/a.js', lines: '1-10', desc: 'entry' }],
        functions: [{ name: 'foo', path: 'src/b.js', lines: '20-30', signature: 'function foo()' }],
        types: [{ name: 'Bar', path: 'src/c.js', lines: '5' }],
      });
      const flat = getAllRefsFlat(data, 'n-ab12');
      assert.strictEqual(flat.length, 3);

      const fileRef = flat.find(r => r.refType === 'primaryFile');
      assert.ok(fileRef);
      assert.strictEqual(fileRef.file, 'src/a.js');
      assert.strictEqual(fileRef.nuggetId, 'n-ab12');

      const fnRef = flat.find(r => r.refType === 'function');
      assert.ok(fnRef);
      assert.strictEqual(fnRef.name, 'foo');
      assert.strictEqual(fnRef.signature, 'function foo()');

      const typeRef = flat.find(r => r.refType === 'type');
      assert.ok(typeRef);
      assert.strictEqual(typeRef.name, 'Bar');
    });

    it('returns empty array for unknown nugget', () => {
      const data = createEmpty();
      assert.deepStrictEqual(getAllRefsFlat(data, 'n-xxxx'), []);
    });

    it('parses line ranges in flat refs', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [{ path: 'src/a.js', lines: '10-20' }],
        functions: [],
        types: [],
      });
      const flat = getAllRefsFlat(data, 'n-ab12');
      assert.deepStrictEqual(flat[0].lines, { start: 10, end: 20 });
      assert.strictEqual(flat[0].linesRaw, '10-20');
    });
  });

  // ── updateRefLines ─────────────────────────────────────────────────────

  describe('updateRefLines', () => {
    it('updates matching ref lines', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [{ path: 'src/a.js', lines: '10-20' }],
        functions: [],
        types: [],
      });
      const result = updateRefLines(data, 'n-ab12', 'src/a.js', '10-20', { start: 15, end: 25 });
      assert.strictEqual(result, true);
      assert.strictEqual(data.refs['n-ab12'].files[0].lines, '15-25');
    });

    it('returns false when no match found', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [{ path: 'src/a.js', lines: '10-20' }],
        functions: [],
        types: [],
      });
      const result = updateRefLines(data, 'n-ab12', 'src/other.js', '10-20', { start: 15, end: 25 });
      assert.strictEqual(result, false);
    });

    it('returns false for unknown nugget', () => {
      const data = createEmpty();
      const result = updateRefLines(data, 'n-xxxx', 'src/a.js', '10-20', { start: 1, end: 1 });
      assert.strictEqual(result, false);
    });

    it('formats single-line ranges', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [],
        functions: [{ name: 'foo', path: 'src/a.js', lines: '10' }],
        types: [],
      });
      const result = updateRefLines(data, 'n-ab12', 'src/a.js', '10', { start: 15, end: 15 });
      assert.strictEqual(result, true);
      assert.strictEqual(data.refs['n-ab12'].functions[0].lines, '15');
    });
  });

  // ── updateRefFile ──────────────────────────────────────────────────────

  describe('updateRefFile', () => {
    it('updates file path and rebuilds byFile', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [{ path: 'src/old.js' }],
        functions: [],
        types: [],
      });
      const result = updateRefFile(data, 'n-ab12', 'src/old.js', 'src/new.js');
      assert.strictEqual(result, true);
      assert.strictEqual(data.refs['n-ab12'].files[0].path, 'src/new.js');
      assert.deepStrictEqual(data.byFile['src/new.js'], ['n-ab12']);
      assert.strictEqual(data.byFile['src/old.js'], undefined);
    });

    it('returns false when path not found', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [{ path: 'src/a.js' }],
        functions: [],
        types: [],
      });
      const result = updateRefFile(data, 'n-ab12', 'src/notexist.js', 'src/new.js');
      assert.strictEqual(result, false);
    });

    it('returns false for unknown nugget', () => {
      const data = createEmpty();
      const result = updateRefFile(data, 'n-xxxx', 'src/a.js', 'src/b.js');
      assert.strictEqual(result, false);
    });

    it('updates all ref types with matching path', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [{ path: 'src/old.js' }],
        functions: [{ name: 'foo', path: 'src/old.js' }],
        types: [{ name: 'Bar', path: 'src/old.js' }],
      });
      const result = updateRefFile(data, 'n-ab12', 'src/old.js', 'src/new.js');
      assert.strictEqual(result, true);
      assert.strictEqual(data.refs['n-ab12'].files[0].path, 'src/new.js');
      assert.strictEqual(data.refs['n-ab12'].functions[0].path, 'src/new.js');
      assert.strictEqual(data.refs['n-ab12'].types[0].path, 'src/new.js');
    });
  });

  // ── updateRefSignature ─────────────────────────────────────────────────

  describe('updateRefSignature', () => {
    it('updates matching function signature', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [],
        functions: [{ name: 'foo', path: 'src/a.js', signature: 'function foo()' }],
        types: [],
      });
      const result = updateRefSignature(data, 'n-ab12', 'src/a.js', 'foo', 'function foo(x, y)');
      assert.strictEqual(result, true);
      assert.strictEqual(data.refs['n-ab12'].functions[0].signature, 'function foo(x, y)');
    });

    it('returns false when function not found', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [],
        functions: [{ name: 'foo', path: 'src/a.js' }],
        types: [],
      });
      const result = updateRefSignature(data, 'n-ab12', 'src/a.js', 'bar', 'function bar()');
      assert.strictEqual(result, false);
    });

    it('returns false for unknown nugget', () => {
      const data = createEmpty();
      const result = updateRefSignature(data, 'n-xxxx', 'src/a.js', 'foo', 'sig');
      assert.strictEqual(result, false);
    });
  });

  // ── parseLineRange ─────────────────────────────────────────────────────

  describe('parseLineRange', () => {
    it('parses a range string', () => {
      assert.deepStrictEqual(parseLineRange('10-20'), { start: 10, end: 20 });
    });

    it('parses a single line number', () => {
      assert.deepStrictEqual(parseLineRange('42'), { start: 42, end: 42 });
    });

    it('returns null for null input', () => {
      assert.strictEqual(parseLineRange(null), null);
    });

    it('returns null for empty string', () => {
      assert.strictEqual(parseLineRange(''), null);
    });

    it('returns null for non-numeric string', () => {
      assert.strictEqual(parseLineRange('abc'), null);
    });

    it('returns null for range with non-numeric parts', () => {
      assert.strictEqual(parseLineRange('abc-def'), null);
    });

    it('handles whitespace', () => {
      assert.deepStrictEqual(parseLineRange(' 10 - 20 '), { start: 10, end: 20 });
    });

    it('handles numeric input via String coercion', () => {
      assert.deepStrictEqual(parseLineRange(42), { start: 42, end: 42 });
    });
  });

  // ── formatLineRange ────────────────────────────────────────────────────

  describe('formatLineRange', () => {
    it('formats a range object', () => {
      assert.strictEqual(formatLineRange({ start: 10, end: 20 }), '10-20');
    });

    it('formats a single-line range', () => {
      assert.strictEqual(formatLineRange({ start: 42, end: 42 }), '42');
    });

    it('returns null for null input', () => {
      assert.strictEqual(formatLineRange(null), null);
    });

    it('passes through strings', () => {
      assert.strictEqual(formatLineRange('10-20'), '10-20');
    });

    it('round-trips with parseLineRange', () => {
      assert.strictEqual(formatLineRange(parseLineRange('10-20')), '10-20');
      assert.strictEqual(formatLineRange(parseLineRange('42')), '42');
    });
  });

  // ── removeNuggetRefs ───────────────────────────────────────────────────

  describe('removeNuggetRefs', () => {
    it('removes refs and rebuilds byFile', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [{ path: 'src/a.js' }],
        functions: [],
        types: [],
      });
      removeNuggetRefs(data, 'n-ab12');
      assert.strictEqual(data.refs['n-ab12'], undefined);
      assert.strictEqual(data.byFile['src/a.js'], undefined);
    });
  });

  // ── getFilesForNugget / getNuggetsForFile ──────────────────────────────

  describe('getFilesForNugget', () => {
    it('returns all unique file paths', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [{ path: 'src/a.js' }],
        functions: [{ name: 'foo', path: 'src/a.js' }, { name: 'bar', path: 'src/b.js' }],
        types: [{ name: 'X', path: 'src/c.js' }],
      });
      const files = getFilesForNugget(data, 'n-ab12');
      assert.deepStrictEqual(files.sort(), ['src/a.js', 'src/b.js', 'src/c.js']);
    });

    it('returns empty array for unknown nugget', () => {
      assert.deepStrictEqual(getFilesForNugget(createEmpty(), 'n-xxxx'), []);
    });
  });

  describe('getNuggetsForFile', () => {
    it('returns nugget IDs for a file', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [{ path: 'src/a.js' }],
        functions: [],
        types: [],
      });
      setNuggetRefs(data, 'n-cd34', {
        files: [{ path: 'src/a.js' }],
        functions: [],
        types: [],
      });
      const nuggets = getNuggetsForFile(data, 'src/a.js');
      assert.deepStrictEqual(nuggets.sort(), ['n-ab12', 'n-cd34']);
    });

    it('returns empty array for unknown file', () => {
      assert.deepStrictEqual(getNuggetsForFile(createEmpty(), 'unknown.js'), []);
    });
  });
});
