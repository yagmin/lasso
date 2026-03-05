'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { VALID_STATUSES, TRANSITIONS, isValidTransition } = require('../../src/sync/status');

describe('status', () => {
  describe('VALID_STATUSES', () => {
    it('contains expected statuses', () => {
      assert.deepStrictEqual(VALID_STATUSES, ['draft', 'active', 'pending-review', 'conflict', 'deprecated']);
    });
  });

  describe('isValidTransition', () => {
    // ── Valid transitions ──────────────────────────────────────────────

    it('draft → active is valid', () => {
      assert.strictEqual(isValidTransition('draft', 'active'), true);
    });

    it('active → draft is valid', () => {
      assert.strictEqual(isValidTransition('active', 'draft'), true);
    });

    it('active → pending-review is valid', () => {
      assert.strictEqual(isValidTransition('active', 'pending-review'), true);
    });

    it('active → conflict is valid', () => {
      assert.strictEqual(isValidTransition('active', 'conflict'), true);
    });

    it('active → deprecated is valid', () => {
      assert.strictEqual(isValidTransition('active', 'deprecated'), true);
    });

    it('pending-review → active is valid', () => {
      assert.strictEqual(isValidTransition('pending-review', 'active'), true);
    });

    it('pending-review → conflict is valid', () => {
      assert.strictEqual(isValidTransition('pending-review', 'conflict'), true);
    });

    it('pending-review → draft is valid', () => {
      assert.strictEqual(isValidTransition('pending-review', 'draft'), true);
    });

    it('pending-review → deprecated is valid', () => {
      assert.strictEqual(isValidTransition('pending-review', 'deprecated'), true);
    });

    it('conflict → active is valid', () => {
      assert.strictEqual(isValidTransition('conflict', 'active'), true);
    });

    it('conflict → draft is valid', () => {
      assert.strictEqual(isValidTransition('conflict', 'draft'), true);
    });

    it('conflict → deprecated is valid', () => {
      assert.strictEqual(isValidTransition('conflict', 'deprecated'), true);
    });

    // ── Invalid transitions ────────────────────────────────────────────

    it('deprecated → anything is invalid (terminal state)', () => {
      assert.strictEqual(isValidTransition('deprecated', 'active'), false);
      assert.strictEqual(isValidTransition('deprecated', 'draft'), false);
      assert.strictEqual(isValidTransition('deprecated', 'pending-review'), false);
      assert.strictEqual(isValidTransition('deprecated', 'conflict'), false);
    });

    it('draft → pending-review is invalid', () => {
      assert.strictEqual(isValidTransition('draft', 'pending-review'), false);
    });

    it('draft → conflict is invalid', () => {
      assert.strictEqual(isValidTransition('draft', 'conflict'), false);
    });

    it('draft → deprecated is invalid', () => {
      assert.strictEqual(isValidTransition('draft', 'deprecated'), false);
    });

    it('returns false for unknown from status', () => {
      assert.strictEqual(isValidTransition('unknown', 'active'), false);
    });

    it('same-status transition is invalid', () => {
      assert.strictEqual(isValidTransition('active', 'active'), false);
      assert.strictEqual(isValidTransition('draft', 'draft'), false);
    });
  });

  describe('TRANSITIONS', () => {
    it('covers all valid statuses as keys', () => {
      for (const status of VALID_STATUSES) {
        assert.ok(status in TRANSITIONS, `Missing transitions for ${status}`);
      }
    });

    it('deprecated has empty transition set', () => {
      assert.strictEqual(TRANSITIONS['deprecated'].size, 0);
    });
  });
});
