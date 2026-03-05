'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { parseDiffNameStatus } = require('../../src/sync/git-ops');

describe('git-ops', () => {
  describe('parseDiffNameStatus', () => {
    it('parses M (modified) status', () => {
      const output = 'M\tsrc/foo.js';
      const entries = parseDiffNameStatus(output);
      assert.strictEqual(entries.length, 1);
      assert.strictEqual(entries[0].status, 'M');
      assert.strictEqual(entries[0].oldPath, 'src/foo.js');
      assert.strictEqual(entries[0].newPath, 'src/foo.js');
      assert.strictEqual(entries[0].similarity, null);
    });

    it('parses A (added) status', () => {
      const output = 'A\tsrc/new.js';
      const entries = parseDiffNameStatus(output);
      assert.strictEqual(entries.length, 1);
      assert.strictEqual(entries[0].status, 'A');
      assert.strictEqual(entries[0].oldPath, 'src/new.js');
    });

    it('parses D (deleted) status', () => {
      const output = 'D\tsrc/old.js';
      const entries = parseDiffNameStatus(output);
      assert.strictEqual(entries.length, 1);
      assert.strictEqual(entries[0].status, 'D');
      assert.strictEqual(entries[0].oldPath, 'src/old.js');
    });

    it('parses R (renamed) with similarity score', () => {
      const output = 'R095\tsrc/old.js\tsrc/new.js';
      const entries = parseDiffNameStatus(output);
      assert.strictEqual(entries.length, 1);
      assert.strictEqual(entries[0].status, 'R');
      assert.strictEqual(entries[0].similarity, 95);
      assert.strictEqual(entries[0].oldPath, 'src/old.js');
      assert.strictEqual(entries[0].newPath, 'src/new.js');
    });

    it('parses C (copied) with similarity score', () => {
      const output = 'C080\tsrc/orig.js\tsrc/copy.js';
      const entries = parseDiffNameStatus(output);
      assert.strictEqual(entries.length, 1);
      assert.strictEqual(entries[0].status, 'C');
      assert.strictEqual(entries[0].similarity, 80);
      assert.strictEqual(entries[0].oldPath, 'src/orig.js');
      assert.strictEqual(entries[0].newPath, 'src/copy.js');
    });

    it('returns empty array for null input', () => {
      assert.deepStrictEqual(parseDiffNameStatus(null), []);
    });

    it('returns empty array for empty string', () => {
      assert.deepStrictEqual(parseDiffNameStatus(''), []);
    });

    it('skips blank lines', () => {
      const output = 'M\tsrc/foo.js\n\nA\tsrc/bar.js\n';
      const entries = parseDiffNameStatus(output);
      assert.strictEqual(entries.length, 2);
    });

    it('handles multiple entries', () => {
      const output = [
        'M\tsrc/foo.js',
        'A\tsrc/new.js',
        'D\tsrc/old.js',
        'R100\tsrc/orig.js\tsrc/renamed.js',
      ].join('\n');
      const entries = parseDiffNameStatus(output);
      assert.strictEqual(entries.length, 4);
      assert.strictEqual(entries[0].status, 'M');
      assert.strictEqual(entries[1].status, 'A');
      assert.strictEqual(entries[2].status, 'D');
      assert.strictEqual(entries[3].status, 'R');
    });
  });
});
