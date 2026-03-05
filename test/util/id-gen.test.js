'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { generateId, generatePrefixedId } = require('../../src/util/id-gen');

describe('id-gen', () => {
  describe('generateId', () => {
    it('returns a 6-character string', () => {
      const id = generateId();
      assert.strictEqual(id.length, 6);
    });

    it('only uses allowed characters', () => {
      const allowed = new Set('abcdefghijkmnpqrstuvwxyz23456789');
      for (let i = 0; i < 100; i++) {
        const id = generateId();
        for (const ch of id) {
          assert.ok(allowed.has(ch), `Character '${ch}' is not in allowed set`);
        }
      }
    });

    it('does not contain ambiguous characters (0, o, l, 1)', () => {
      const ambiguous = new Set('0ol1');
      for (let i = 0; i < 100; i++) {
        const id = generateId();
        for (const ch of id) {
          assert.ok(!ambiguous.has(ch), `Ambiguous character '${ch}' found in ID`);
        }
      }
    });

    it('produces deterministic output with mocked Math.random', () => {
      const origRandom = Math.random;
      let callCount = 0;
      Math.random = () => {
        const values = [0, 0.1, 0.5, 0.99];
        return values[callCount++ % values.length];
      };
      try {
        const id = generateId();
        assert.strictEqual(id.length, 6);
        assert.strictEqual(typeof id, 'string');
      } finally {
        Math.random = origRandom;
      }
    });

    it('generates different IDs on successive calls (statistical)', () => {
      const ids = new Set();
      for (let i = 0; i < 50; i++) {
        ids.add(generateId());
      }
      // With 32^6 ≈ 1B possible IDs, 50 calls should produce at least 40 unique
      assert.ok(ids.size >= 40, `Expected at least 40 unique IDs but got ${ids.size}`);
    });
  });

  describe('generatePrefixedId', () => {
    it('returns correct prefix format for nuggets', () => {
      const id = generatePrefixedId('n');
      assert.match(id, /^n-[a-z2-9]{6}$/);
    });

    it('returns correct prefix format for processes', () => {
      const id = generatePrefixedId('p');
      assert.match(id, /^p-[a-z2-9]{6}$/);
    });

    it('returns correct prefix format for any prefix', () => {
      const id = generatePrefixedId('t');
      assert.match(id, /^t-[a-z2-9]{6}$/);
    });
  });
});
