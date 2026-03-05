'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const planResolve = require('../../src/sync/plan-resolve');

describe('plan deduplication', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-plan-dedup-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('findDuplicatePlan', () => {
    it('returns not duplicate when no plans exist', () => {
      const result = planResolve.findDuplicatePlan(tmpDir, ['n-abc123']);
      assert.strictEqual(result.duplicate, false);
      assert.strictEqual(result.existingFile, null);
    });

    it('returns not duplicate with empty sourceDocIds', () => {
      const result = planResolve.findDuplicatePlan(tmpDir, []);
      assert.strictEqual(result.duplicate, false);
    });

    it('detects duplicate when existing plan covers same docs', () => {
      const plansDir = path.join(tmpDir, 'plans');
      fs.mkdirSync(plansDir, { recursive: true });
      fs.writeFileSync(path.join(plansDir, 'plan-existing.md'), [
        '# Plan: Test',
        '',
        '> **Generated:** 2025-01-01T00:00:00Z',
        '> **Status:** pending',
        '> **Source Documents:** n-abc123, n-def456',
        '> **Document Versions:** n-abc123@1.0.0, n-def456@1.0.0',
        '',
        '## Summary',
        'Test plan.',
      ].join('\n'));

      const result = planResolve.findDuplicatePlan(tmpDir, ['n-abc123', 'n-def456']);
      assert.strictEqual(result.duplicate, true);
      assert.strictEqual(result.existingFile, 'plan-existing.md');
    });

    it('detects duplicate with >50% overlap', () => {
      const plansDir = path.join(tmpDir, 'plans');
      fs.mkdirSync(plansDir, { recursive: true });
      fs.writeFileSync(path.join(plansDir, 'plan-overlap.md'), [
        '# Plan: Test',
        '',
        '> **Generated:** 2025-01-01T00:00:00Z',
        '> **Status:** pending',
        '> **Source Documents:** n-aaa111, n-bbb222, n-ccc333',
        '> **Document Versions:** n-aaa111@1.0.0',
        '',
        '## Summary',
        'Test plan.',
      ].join('\n'));

      // 2 out of 3 overlap = 66%
      const result = planResolve.findDuplicatePlan(tmpDir, ['n-aaa111', 'n-bbb222', 'n-ddd444']);
      assert.strictEqual(result.duplicate, true);
    });

    it('does not detect duplicate with low overlap', () => {
      const plansDir = path.join(tmpDir, 'plans');
      fs.mkdirSync(plansDir, { recursive: true });
      fs.writeFileSync(path.join(plansDir, 'plan-low.md'), [
        '# Plan: Test',
        '',
        '> **Generated:** 2025-01-01T00:00:00Z',
        '> **Status:** pending',
        '> **Source Documents:** n-xxx999',
        '> **Document Versions:** n-xxx999@1.0.0',
        '',
        '## Summary',
        'Test plan.',
      ].join('\n'));

      // 1 out of 4 overlap = 25%
      const result = planResolve.findDuplicatePlan(tmpDir, ['n-xxx999', 'n-aaa111', 'n-bbb222', 'n-ccc333']);
      assert.strictEqual(result.duplicate, false);
    });

    it('ignores done plans', () => {
      const plansDir = path.join(tmpDir, 'plans');
      fs.mkdirSync(plansDir, { recursive: true });
      fs.writeFileSync(path.join(plansDir, 'plan-done.md'), [
        '# Plan: Test',
        '',
        '> **Generated:** 2025-01-01T00:00:00Z',
        '> **Status:** done',
        '> **Source Documents:** n-abc123',
        '> **Document Versions:** n-abc123@1.0.0',
        '',
        '## Summary',
        'Completed plan.',
      ].join('\n'));

      const result = planResolve.findDuplicatePlan(tmpDir, ['n-abc123']);
      assert.strictEqual(result.duplicate, false);
    });
  });

  describe('findDuplicateRevision', () => {
    it('returns not duplicate when no revisions exist', () => {
      const result = planResolve.findDuplicateRevision(tmpDir, ['n-abc123']);
      assert.strictEqual(result.duplicate, false);
    });

    it('returns not duplicate with empty staleDocIds', () => {
      const result = planResolve.findDuplicateRevision(tmpDir, []);
      assert.strictEqual(result.duplicate, false);
    });

    it('detects duplicate when existing revision covers same stale docs', () => {
      const revsDir = path.join(tmpDir, 'revisions');
      fs.mkdirSync(revsDir, { recursive: true });
      fs.writeFileSync(path.join(revsDir, 'revision-existing.md'), [
        '# Revision Plan',
        '',
        '> **Generated:** 2025-01-01T00:00:00Z',
        '> **Status:** pending',
        '> **Stale Documents:** n-abc123, n-def456',
        '',
        '## Summary',
        'Test revision.',
      ].join('\n'));

      const result = planResolve.findDuplicateRevision(tmpDir, ['n-abc123', 'n-def456']);
      assert.strictEqual(result.duplicate, true);
    });
  });
});
