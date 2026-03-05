'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  parseTableRows,
  stripBackticks,
  parseLineRange,
  formatLineRange,
} = require('../../src/sync/parse-markdown');

describe('parse-markdown', () => {
  // ── parseTableRows ─────────────────────────────────────────────────────

  describe('parseTableRows', () => {
    it('extracts data rows from a table section', () => {
      const content = [
        '## Nuggets',
        '',
        '| ID | Name |',
        '|---|---|',
        '| n-ab12 | My Nugget |',
        '| n-cd34 | Other Nugget |',
      ].join('\n');

      const rows = parseTableRows(content, '## Nuggets');
      assert.strictEqual(rows.length, 2);
      assert.deepStrictEqual(rows[0], ['n-ab12', 'My Nugget']);
      assert.deepStrictEqual(rows[1], ['n-cd34', 'Other Nugget']);
    });

    it('skips header and separator rows', () => {
      const content = [
        '## Test Section',
        '',
        '| Col1 | Col2 | Col3 |',
        '|------|------|------|',
        '| a | b | c |',
      ].join('\n');

      const rows = parseTableRows(content, '## Test Section');
      assert.strictEqual(rows.length, 1);
      assert.deepStrictEqual(rows[0], ['a', 'b', 'c']);
    });

    it('stops at next heading', () => {
      const content = [
        '## Section A',
        '',
        '| ID | Name |',
        '|---|---|',
        '| a | b |',
        '',
        '## Section B',
        '',
        '| ID | Name |',
        '|---|---|',
        '| c | d |',
      ].join('\n');

      const rows = parseTableRows(content, '## Section A');
      assert.strictEqual(rows.length, 1);
      assert.deepStrictEqual(rows[0], ['a', 'b']);
    });

    it('returns empty array when section not found', () => {
      const content = '## Other Section\n\nSome text.';
      const rows = parseTableRows(content, '## Missing');
      assert.deepStrictEqual(rows, []);
    });

    it('returns empty array when section has no table', () => {
      const content = '## My Section\n\nJust text, no table.';
      const rows = parseTableRows(content, '## My Section');
      assert.deepStrictEqual(rows, []);
    });

    it('trims cell values', () => {
      const content = [
        '## Data',
        '',
        '| Col |',
        '|-----|',
        '|  spaced  |',
      ].join('\n');

      const rows = parseTableRows(content, '## Data');
      assert.deepStrictEqual(rows[0], ['spaced']);
    });

    it('handles multiple columns', () => {
      const content = [
        '## Multi',
        '',
        '| A | B | C | D | E |',
        '|---|---|---|---|---|',
        '| 1 | 2 | 3 | 4 | 5 |',
      ].join('\n');

      const rows = parseTableRows(content, '## Multi');
      assert.deepStrictEqual(rows[0], ['1', '2', '3', '4', '5']);
    });

    it('handles v3 nugget format (8 columns)', () => {
      const content = [
        '## Nuggets',
        '',
        '| ID | Name | Version | Status | Keywords | Summary | Primary Files | Updated |',
        '|---|---|---|---|---|---|---|---|',
        '| n-ab12 | Auth | 1.2.0 | active | auth, login | Handles auth | src/auth.js | 2024-01-01 |',
      ].join('\n');

      const rows = parseTableRows(content, '## Nuggets');
      assert.strictEqual(rows.length, 1);
      assert.strictEqual(rows[0].length, 8);
      assert.strictEqual(rows[0][0], 'n-ab12');
      assert.strictEqual(rows[0][2], '1.2.0');
    });

    it('handles v2 nugget format (7 columns)', () => {
      const content = [
        '## Nuggets',
        '',
        '| ID | Name | Status | Keywords | Summary | Primary Files | Updated |',
        '|---|---|---|---|---|---|---|',
        '| n-ab12 | Auth | active | auth | Handles auth | src/auth.js | 2024-01-01 |',
      ].join('\n');

      const rows = parseTableRows(content, '## Nuggets');
      assert.strictEqual(rows.length, 1);
      assert.strictEqual(rows[0].length, 7);
    });

    it('handles v1 nugget format (6 columns)', () => {
      const content = [
        '## Nuggets',
        '',
        '| ID | Name | Status | Keywords | Primary Files | Updated |',
        '|---|---|---|---|---|---|',
        '| n-ab12 | Auth | active | auth | src/auth.js | 2024-01-01 |',
      ].join('\n');

      const rows = parseTableRows(content, '## Nuggets');
      assert.strictEqual(rows.length, 1);
      assert.strictEqual(rows[0].length, 6);
    });
  });

  // ── Topic Map YAML extraction ──────────────────────────────────────────

  describe('MANIFEST parsing helpers', () => {
    it('parseTableRows works for Sync State', () => {
      const content = [
        '## Sync State',
        '',
        '| Key | Value |',
        '|---|---|',
        '| Last Sync | 2024-01-01 |',
        '| Last Sync Commit | abc1234 |',
      ].join('\n');

      const rows = parseTableRows(content, '## Sync State');
      assert.strictEqual(rows.length, 2);
      assert.strictEqual(rows[0][0], 'Last Sync');
      assert.strictEqual(rows[0][1], '2024-01-01');
    });

    it('parseTableRows works with legacy Session header', () => {
      const content = [
        '## Session',
        '',
        '| Key | Value |',
        '|---|---|',
        '| Last Sync | never |',
      ].join('\n');

      const rows = parseTableRows(content, '## Session');
      assert.strictEqual(rows.length, 1);
    });
  });

  // ── stripBackticks ─────────────────────────────────────────────────────

  describe('stripBackticks', () => {
    it('strips backtick wrapping', () => {
      assert.strictEqual(stripBackticks('`foo`'), 'foo');
    });

    it('returns string unchanged without backticks', () => {
      assert.strictEqual(stripBackticks('foo'), 'foo');
    });

    it('handles empty string', () => {
      assert.strictEqual(stripBackticks(''), '');
    });

    it('handles null/undefined', () => {
      assert.strictEqual(stripBackticks(null), null);
      assert.strictEqual(stripBackticks(undefined), undefined);
    });

    it('does not strip mismatched backticks', () => {
      assert.strictEqual(stripBackticks('`foo'), '`foo');
      assert.strictEqual(stripBackticks('foo`'), 'foo`');
    });

    it('strips single backtick pair only', () => {
      assert.strictEqual(stripBackticks('``foo``'), '`foo`');
    });
  });

  // ── parseLineRange ─────────────────────────────────────────────────────

  describe('parseLineRange', () => {
    it('parses a range string', () => {
      assert.deepStrictEqual(parseLineRange('30-45'), { start: 30, end: 45 });
    });

    it('parses a single line number', () => {
      assert.deepStrictEqual(parseLineRange('42'), { start: 42, end: 42 });
    });

    it('returns null for null/undefined/empty', () => {
      assert.strictEqual(parseLineRange(null), null);
      assert.strictEqual(parseLineRange(undefined), null);
      assert.strictEqual(parseLineRange(''), null);
    });

    it('returns null for non-numeric input', () => {
      assert.strictEqual(parseLineRange('abc'), null);
    });

    it('returns null for range with NaN parts', () => {
      assert.strictEqual(parseLineRange('abc-def'), null);
    });

    it('trims whitespace', () => {
      assert.deepStrictEqual(parseLineRange(' 10 - 20 '), { start: 10, end: 20 });
    });
  });

  // ── formatLineRange ────────────────────────────────────────────────────

  describe('formatLineRange', () => {
    it('formats a range object', () => {
      assert.strictEqual(formatLineRange({ start: 30, end: 45 }), '30-45');
    });

    it('formats a single-line range', () => {
      assert.strictEqual(formatLineRange({ start: 42, end: 42 }), '42');
    });

    it('returns empty string for null', () => {
      assert.strictEqual(formatLineRange(null), '');
    });

    it('passes through strings', () => {
      assert.strictEqual(formatLineRange('10-20'), '10-20');
    });

    it('round-trips with parseLineRange', () => {
      assert.strictEqual(formatLineRange(parseLineRange('30-45')), '30-45');
      assert.strictEqual(formatLineRange(parseLineRange('42')), '42');
    });
  });
});
