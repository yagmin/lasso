'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { parse, compare, format, isBoundary, boundaryVersionsInRange } = require('../../src/util/semver');

describe('semver', () => {
  // ── parse ──────────────────────────────────────────────────────────────

  describe('parse', () => {
    it('parses a valid version string', () => {
      assert.deepStrictEqual(parse('1.2.3'), { major: 1, minor: 2, patch: 3 });
    });

    it('parses a zero version', () => {
      assert.deepStrictEqual(parse('0.0.0'), { major: 0, minor: 0, patch: 0 });
    });

    it('parses large version numbers', () => {
      assert.deepStrictEqual(parse('100.200.300'), { major: 100, minor: 200, patch: 300 });
    });

    it('returns 0.0.0 for null', () => {
      assert.deepStrictEqual(parse(null), { major: 0, minor: 0, patch: 0 });
    });

    it('returns 0.0.0 for undefined', () => {
      assert.deepStrictEqual(parse(undefined), { major: 0, minor: 0, patch: 0 });
    });

    it('returns 0.0.0 for empty string', () => {
      assert.deepStrictEqual(parse(''), { major: 0, minor: 0, patch: 0 });
    });

    it('returns 0.0.0 for whitespace-only string', () => {
      assert.deepStrictEqual(parse('   '), { major: 0, minor: 0, patch: 0 });
    });

    it('returns 0.0.0 for non-string input (number)', () => {
      assert.deepStrictEqual(parse(123), { major: 0, minor: 0, patch: 0 });
    });

    it('returns 0.0.0 for non-string input (boolean)', () => {
      assert.deepStrictEqual(parse(true), { major: 0, minor: 0, patch: 0 });
    });

    it('handles partial version with one part (missing parts become 0)', () => {
      const result = parse('5');
      assert.deepStrictEqual(result, { major: 5, minor: 0, patch: 0 });
    });

    it('handles partial version with two parts (missing patch becomes 0)', () => {
      const result = parse('5.3');
      assert.deepStrictEqual(result, { major: 5, minor: 3, patch: 0 });
    });

    it('treats NaN parts as 0', () => {
      assert.deepStrictEqual(parse('abc.def.ghi'), { major: 0, minor: 0, patch: 0 });
    });

    it('treats mixed NaN parts as 0', () => {
      assert.deepStrictEqual(parse('1.abc.3'), { major: 1, minor: 0, patch: 3 });
    });

    it('trims whitespace', () => {
      assert.deepStrictEqual(parse('  1.2.3  '), { major: 1, minor: 2, patch: 3 });
    });

    it('treats negative parts as 0 (clamped)', () => {
      assert.deepStrictEqual(parse('-1.2.3'), { major: 0, minor: 2, patch: 3 });
    });
  });

  // ── compare ────────────────────────────────────────────────────────────

  describe('compare', () => {
    it('returns 0 for equal versions', () => {
      assert.strictEqual(compare({ major: 1, minor: 2, patch: 3 }, { major: 1, minor: 2, patch: 3 }), 0);
    });

    it('returns -1 when a < b (major)', () => {
      assert.strictEqual(compare({ major: 1, minor: 0, patch: 0 }, { major: 2, minor: 0, patch: 0 }), -1);
    });

    it('returns 1 when a > b (major)', () => {
      assert.strictEqual(compare({ major: 2, minor: 0, patch: 0 }, { major: 1, minor: 0, patch: 0 }), 1);
    });

    it('returns -1 when a < b (minor)', () => {
      assert.strictEqual(compare({ major: 1, minor: 2, patch: 0 }, { major: 1, minor: 3, patch: 0 }), -1);
    });

    it('returns 1 when a > b (minor)', () => {
      assert.strictEqual(compare({ major: 1, minor: 3, patch: 0 }, { major: 1, minor: 2, patch: 0 }), 1);
    });

    it('returns -1 when a < b (patch)', () => {
      assert.strictEqual(compare({ major: 1, minor: 2, patch: 3 }, { major: 1, minor: 2, patch: 4 }), -1);
    });

    it('returns 1 when a > b (patch)', () => {
      assert.strictEqual(compare({ major: 1, minor: 2, patch: 4 }, { major: 1, minor: 2, patch: 3 }), 1);
    });

    it('accepts string inputs', () => {
      assert.strictEqual(compare('1.2.3', '1.2.4'), -1);
      assert.strictEqual(compare('2.0.0', '1.9.9'), 1);
      assert.strictEqual(compare('1.0.0', '1.0.0'), 0);
    });

    it('compares mixed string and object inputs', () => {
      assert.strictEqual(compare('1.2.3', { major: 1, minor: 2, patch: 3 }), 0);
    });
  });

  // ── format ─────────────────────────────────────────────────────────────

  describe('format', () => {
    it('formats a version object', () => {
      assert.strictEqual(format({ major: 1, minor: 2, patch: 3 }), '1.2.3');
    });

    it('formats zero version', () => {
      assert.strictEqual(format({ major: 0, minor: 0, patch: 0 }), '0.0.0');
    });

    it('round-trips with parse', () => {
      assert.strictEqual(format(parse('5.10.15')), '5.10.15');
    });
  });

  // ── isBoundary ─────────────────────────────────────────────────────────

  describe('isBoundary', () => {
    it('returns true when patch is 0', () => {
      assert.strictEqual(isBoundary({ major: 1, minor: 2, patch: 0 }), true);
    });

    it('returns false when patch > 0', () => {
      assert.strictEqual(isBoundary({ major: 1, minor: 2, patch: 1 }), false);
    });

    it('returns true for 0.0.0', () => {
      assert.strictEqual(isBoundary({ major: 0, minor: 0, patch: 0 }), true);
    });
  });

  // ── boundaryVersionsInRange ────────────────────────────────────────────

  describe('boundaryVersionsInRange', () => {
    it('returns boundary versions in normal range', () => {
      const result = boundaryVersionsInRange('1.0.0', '1.3.0');
      assert.deepStrictEqual(result, ['1.1.0', '1.2.0', '1.3.0']);
    });

    it('returns empty array when from >= to', () => {
      assert.deepStrictEqual(boundaryVersionsInRange('2.0.0', '1.0.0'), []);
    });

    it('returns empty array when from equals to', () => {
      assert.deepStrictEqual(boundaryVersionsInRange('1.0.0', '1.0.0'), []);
    });

    it('handles null from (treated as 0.0.0)', () => {
      const result = boundaryVersionsInRange(null, '0.2.0');
      assert.deepStrictEqual(result, ['0.1.0', '0.2.0']);
    });

    it('handles cross-major range', () => {
      const result = boundaryVersionsInRange('0.999.0', '1.1.0');
      assert.deepStrictEqual(result, ['1.0.0', '1.1.0']);
    });

    it('handles from with non-zero patch (half-open)', () => {
      // from 1.2.5, so first boundary is 1.3.0
      const result = boundaryVersionsInRange('1.2.5', '1.4.0');
      assert.deepStrictEqual(result, ['1.3.0', '1.4.0']);
    });

    it('returns single boundary when exactly one in range', () => {
      const result = boundaryVersionsInRange('1.1.5', '1.2.0');
      assert.deepStrictEqual(result, ['1.2.0']);
    });
  });
});
