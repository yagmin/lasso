'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { applyAutoFixes } = require('../../src/sync/auto-fix');
const { createEmpty, setNuggetRefs } = require('../../src/sync/refs-json');
const { DRIFT } = require('../../src/sync/validate-refs');

describe('auto-fix', () => {
  describe('applyAutoFixes', () => {
    it('skips SYNCED results', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [{ path: 'src/a.js', lines: '10-20' }],
        functions: [],
        types: [],
      });
      const results = [{ classification: DRIFT.SYNCED, ref: { nuggetId: 'n-ab12' }, details: {} }];
      const fixes = applyAutoFixes(data, results);
      assert.strictEqual(fixes.length, 0);
    });

    it('skips MISSING results', () => {
      const data = createEmpty();
      const results = [{ classification: DRIFT.MISSING, ref: { nuggetId: 'n-ab12' }, details: {} }];
      const fixes = applyAutoFixes(data, results);
      assert.strictEqual(fixes.length, 0);
    });

    it('skips NEW results', () => {
      const data = createEmpty();
      const results = [{ classification: DRIFT.NEW, ref: { nuggetId: 'n-ab12' }, details: {} }];
      const fixes = applyAutoFixes(data, results);
      assert.strictEqual(fixes.length, 0);
    });

    it('fixes SHIFTED: updates line numbers', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [{ path: 'src/a.js', lines: '10-20' }],
        functions: [],
        types: [],
      });
      const results = [{
        classification: DRIFT.SHIFTED,
        ref: { nuggetId: 'n-ab12', file: 'src/a.js', linesRaw: '10-20', refType: 'primaryFile' },
        details: { newLines: { start: 15, end: 25 }, oldLines: { start: 10, end: 20 }, oldLinesRaw: '10-20' },
      }];
      const fixes = applyAutoFixes(data, results);
      assert.strictEqual(fixes.length, 1);
      assert.strictEqual(fixes[0].type, 'SHIFTED');
      assert.strictEqual(fixes[0].newLines, '15-25');
      assert.strictEqual(data.refs['n-ab12'].files[0].lines, '15-25');
    });

    it('fixes SHIFTED with signature change', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [],
        functions: [{ name: 'foo', path: 'src/a.js', lines: '10-20', signature: 'function foo()' }],
        types: [],
      });
      const results = [{
        classification: DRIFT.SHIFTED,
        ref: { nuggetId: 'n-ab12', file: 'src/a.js', linesRaw: '10-20', name: 'foo', refType: 'function' },
        details: {
          newLines: { start: 15, end: 25 },
          signatureChanged: true,
          oldSignature: 'function foo()',
          newSignature: 'function foo(x, y)',
        },
      }];
      const fixes = applyAutoFixes(data, results);
      assert.strictEqual(fixes.length, 1);
      assert.strictEqual(fixes[0].newSignature, 'function foo(x, y)');
      assert.strictEqual(data.refs['n-ab12'].functions[0].signature, 'function foo(x, y)');
    });

    it('fixes RENAMED: updates file path', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [{ path: 'src/old.js' }],
        functions: [],
        types: [],
      });
      const results = [{
        classification: DRIFT.RENAMED,
        ref: { nuggetId: 'n-ab12', file: 'src/old.js', linesRaw: null, refType: 'primaryFile' },
        details: { newFile: 'src/new.js' },
      }];
      const fixes = applyAutoFixes(data, results);
      assert.strictEqual(fixes.length, 1);
      assert.strictEqual(fixes[0].type, 'RENAMED');
      assert.strictEqual(fixes[0].newFile, 'src/new.js');
      assert.strictEqual(data.refs['n-ab12'].files[0].path, 'src/new.js');
    });

    it('fixes RENAMED with shifted lines', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [],
        functions: [{ name: 'foo', path: 'src/old.js', lines: '10-20' }],
        types: [],
      });
      const results = [{
        classification: DRIFT.RENAMED,
        ref: { nuggetId: 'n-ab12', file: 'src/old.js', linesRaw: '10-20', name: 'foo', refType: 'function' },
        details: { newFile: 'src/new.js', shifted: true, newLines: { start: 15, end: 25 } },
      }];
      const fixes = applyAutoFixes(data, results);
      assert.strictEqual(fixes.length, 1);
      assert.strictEqual(fixes[0].newFile, 'src/new.js');
      assert.strictEqual(data.refs['n-ab12'].functions[0].path, 'src/new.js');
    });

    it('fixes MOVED: updates file path and lines', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [{ path: 'src/old.js', lines: '10-20' }],
        functions: [],
        types: [],
      });
      const results = [{
        classification: DRIFT.MOVED,
        ref: { nuggetId: 'n-ab12', file: 'src/old.js', linesRaw: '10-20', refType: 'primaryFile' },
        details: { oldFile: 'src/old.js', newFile: 'src/new-location.js', newLines: { start: 5, end: 15 } },
      }];
      const fixes = applyAutoFixes(data, results);
      assert.strictEqual(fixes.length, 1);
      assert.strictEqual(fixes[0].type, 'MOVED');
      assert.strictEqual(data.refs['n-ab12'].files[0].path, 'src/new-location.js');
    });

    it('fixes CHANGED: updates signature for function refs only', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [],
        functions: [{ name: 'foo', path: 'src/a.js', lines: '10-20', signature: 'function foo()' }],
        types: [],
      });
      const results = [{
        classification: DRIFT.CHANGED,
        ref: { nuggetId: 'n-ab12', file: 'src/a.js', name: 'foo', refType: 'function' },
        details: { oldSignature: 'function foo()', newSignature: 'function foo(x)' },
      }];
      const fixes = applyAutoFixes(data, results);
      assert.strictEqual(fixes.length, 1);
      assert.strictEqual(fixes[0].type, 'CHANGED');
      assert.strictEqual(data.refs['n-ab12'].functions[0].signature, 'function foo(x)');
    });

    it('skips CHANGED for non-function refs', () => {
      const data = createEmpty();
      setNuggetRefs(data, 'n-ab12', {
        files: [{ path: 'src/a.js' }],
        functions: [],
        types: [],
      });
      const results = [{
        classification: DRIFT.CHANGED,
        ref: { nuggetId: 'n-ab12', file: 'src/a.js', refType: 'primaryFile' },
        details: { newSignature: 'something' },
      }];
      const fixes = applyAutoFixes(data, results);
      assert.strictEqual(fixes.length, 0);
    });
  });
});
