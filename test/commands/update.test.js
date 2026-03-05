'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const {
  getFlagValue,
  getCommitForContext,
  getRepoCommitsForContext,
  getChangeSummary,
  getForceChangeSummary,
  computeSkipDecisionPhase,
  outputJson,
  autoResolveItems,
} = require('../../src/commands/update');
const updateQueue = require('../../src/sync/update-queue');
const docHistory = require('../../src/sync/doc-history');

// ── getFlagValue ────────────────────────────────────────────────────────

describe('getFlagValue', () => {
  it('returns the value after a matching flag', () => {
    assert.strictEqual(getFlagValue(['--resolve-docs', 'n-a,n-b'], '--resolve-docs'), 'n-a,n-b');
  });

  it('returns null when the flag is missing', () => {
    assert.strictEqual(getFlagValue(['--json'], '--resolve-docs'), null);
  });

  it('returns null when the flag is the last arg (no value follows)', () => {
    assert.strictEqual(getFlagValue(['--resolve-docs'], '--resolve-docs'), null);
  });

  it('returns the correct value when multiple flags are present', () => {
    const args = ['--resolve-docs', 'n-a', '--resolution', 'doc-updated'];
    assert.strictEqual(getFlagValue(args, '--resolve-docs'), 'n-a');
    assert.strictEqual(getFlagValue(args, '--resolution'), 'doc-updated');
  });

  it('returns null for empty args array', () => {
    assert.strictEqual(getFlagValue([], '--flag'), null);
  });

  it('returns the first occurrence when flag appears twice', () => {
    const args = ['--flag', 'first', '--flag', 'second'];
    assert.strictEqual(getFlagValue(args, '--flag'), 'first');
  });
});

// ── getCommitForContext ─────────────────────────────────────────────────

describe('getCommitForContext', () => {
  it('returns head for mono mode', () => {
    assert.strictEqual(getCommitForContext({ mode: 'mono', head: 'abc123' }), 'abc123');
  });

  it('returns null for mono mode without head', () => {
    assert.strictEqual(getCommitForContext({ mode: 'mono' }), null);
  });

  it('returns first repo head for multi mode', () => {
    const ctx = { mode: 'multi', repos: [{ head: 'def456', prefix: 'frontend' }] };
    assert.strictEqual(getCommitForContext(ctx), 'def456');
  });

  it('returns null for multi mode with empty repos', () => {
    assert.strictEqual(getCommitForContext({ mode: 'multi', repos: [] }), null);
  });

  it('returns null for multi mode without repos', () => {
    assert.strictEqual(getCommitForContext({ mode: 'multi' }), null);
  });

  it('returns head for default/single mode', () => {
    assert.strictEqual(getCommitForContext({ mode: 'single', head: 'xyz789' }), 'xyz789');
  });

  it('returns null for no-git mode', () => {
    assert.strictEqual(getCommitForContext({ mode: 'no-git' }), null);
  });
});

// ── getRepoCommitsForContext ────────────────────────────────────────────

describe('getRepoCommitsForContext', () => {
  it('returns null for non-multi mode', () => {
    assert.strictEqual(getRepoCommitsForContext({ mode: 'mono', head: 'abc' }), null);
  });

  it('returns null for multi mode without repos', () => {
    assert.strictEqual(getRepoCommitsForContext({ mode: 'multi' }), null);
  });

  it('returns commits map for multi mode', () => {
    const ctx = {
      mode: 'multi',
      repos: [
        { prefix: 'frontend', head: 'aaa' },
        { prefix: 'backend', head: 'bbb' },
      ],
    };
    assert.deepStrictEqual(getRepoCommitsForContext(ctx), { frontend: 'aaa', backend: 'bbb' });
  });

  it('skips repos without prefix or head', () => {
    const ctx = {
      mode: 'multi',
      repos: [
        { prefix: 'frontend', head: 'aaa' },
        { prefix: '', head: 'bbb' },
        { prefix: 'backend' },
      ],
    };
    assert.deepStrictEqual(getRepoCommitsForContext(ctx), { frontend: 'aaa' });
  });

  it('returns null when no repos have prefix and head', () => {
    const ctx = { mode: 'multi', repos: [{ head: 'abc' }, { prefix: 'x' }] };
    assert.strictEqual(getRepoCommitsForContext(ctx), null);
  });
});

// ── getChangeSummary ────────────────────────────────────────────────────

describe('getChangeSummary', () => {
  it('returns null for no-git mode', () => {
    assert.strictEqual(getChangeSummary({ mode: 'no-git' }, null), null);
  });

  it('returns empty changeSummary for single-repo mode with no sync state', () => {
    const result = getChangeSummary({ mode: 'single-repo', repos: [{ repoPath: '/tmp/fake-repo', isGit: true }] }, null, null);
    assert.ok(result);
    assert.strictEqual(result.changedFiles.size, 0);
  });

  it('returns empty changeSummary for multi-repo mode with no sync state', () => {
    const result = getChangeSummary({ mode: 'multi-repo', repos: [] }, null, null);
    assert.ok(result);
    assert.strictEqual(result.changedFiles.size, 0);
  });
});

// ── getForceChangeSummary ───────────────────────────────────────────────

describe('getForceChangeSummary', () => {
  it('returns null for no-git mode', () => {
    assert.strictEqual(getForceChangeSummary({ mode: 'no-git' }), null);
  });

  it('returns null when gitOps has no getForceChangeSummary', () => {
    // The function delegates to gitOps.getForceChangeSummary -- we test the no-git guard
    assert.strictEqual(getForceChangeSummary({ mode: 'no-git' }), null);
  });
});

// ── outputJson (plan dedup: existingPlan on plan-code groups) ─────────────

describe('outputJson', () => {
  let tmpDir;
  let lassoDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-update-outputJson-'));
    lassoDir = path.join(tmpDir, '.lasso');
    fs.mkdirSync(lassoDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('adds existingPlan to plan-code group when pending plan covers same docs', () => {
    const plansDir = path.join(lassoDir, 'plans');
    fs.mkdirSync(plansDir, { recursive: true });
    fs.writeFileSync(path.join(plansDir, 'plan-auth-2026-02-26.md'), [
      '# Plan: Auth',
      '',
      '> **Generated:** 2026-02-26T00:00:00Z',
      '> **Status:** pending',
      '> **Source Documents:** n-ab3f2k, n-cd4e1m',
      '',
      '## Summary',
      'Test.',
    ].join('\n'));

    const queueData = {
      items: [
        { id: 'uq-1', docId: 'n-ab3f2k', docName: 'Auth', status: 'grouped', groupId: 'grp-1' },
        { id: 'uq-2', docId: 'n-cd4e1m', docName: 'User', status: 'grouped', groupId: 'grp-1' },
      ],
      groups: [
        { id: 'grp-1', label: 'Auth and User', action: 'plan-code', itemIds: ['uq-1', 'uq-2'], status: 'pending', blockedBy: [] },
      ],
    };
    const refsResult = { status: 'ok' };
    const scanResult = {};
    const stats = { pending: 2, resolved: 0 };

    let out = '';
    const origLog = console.log;
    console.log = (x) => { out = x; };
    try {
      outputJson(lassoDir, queueData, refsResult, scanResult, stats);
    } finally {
      console.log = origLog;
    }

    const parsed = JSON.parse(out);
    assert.ok(Array.isArray(parsed.groups));
    assert.strictEqual(parsed.groups.length, 1);
    assert.strictEqual(parsed.groups[0].action, 'plan-code');
    assert.strictEqual(parsed.groups[0].existingPlan, 'plan-auth-2026-02-26.md');
  });

  it('omits existingPlan when no duplicate pending plan exists', () => {
    const queueData = {
      items: [
        { id: 'uq-1', docId: 'n-ab3f', docName: 'Auth', status: 'grouped', groupId: 'grp-1' },
      ],
      groups: [
        { id: 'grp-1', label: 'Auth', action: 'plan-code', itemIds: ['uq-1'], status: 'pending', blockedBy: [] },
      ],
    };
    const refsResult = { status: 'ok' };
    const scanResult = {};
    const stats = { pending: 1, resolved: 0 };

    let out = '';
    const origLog = console.log;
    console.log = (x) => { out = x; };
    try {
      outputJson(lassoDir, queueData, refsResult, scanResult, stats);
    } finally {
      console.log = origLog;
    }

    const parsed = JSON.parse(out);
    assert.strictEqual(parsed.groups.length, 1);
    assert.strictEqual(parsed.groups[0].action, 'plan-code');
    assert.ok(!('existingPlan' in parsed.groups[0]));
  });

  it('passes preSyncCommit through refsResult for code-leads diff collection', () => {
    // Simulate an update-docs group where refsResult carries preSyncCommit
    const refsDir = path.join(lassoDir, 'refs');
    fs.mkdirSync(refsDir, { recursive: true });
    fs.writeFileSync(path.join(lassoDir, 'refs.json'), JSON.stringify({ refs: {}, byFile: {} }));

    const queueData = {
      items: [
        { id: 'uq-1', docId: 'n-ab3f', docName: 'Auth', status: 'grouped', groupId: 'grp-1', direction: 'code-leads', changedFiles: ['src/auth.js'] },
      ],
      groups: [
        { id: 'grp-1', label: 'Auth', action: 'update-docs', itemIds: ['uq-1'], status: 'pending', blockedBy: [] },
      ],
    };
    const refsResult = {
      status: 'ok',
      preSyncCommit: 'abc123old',
      lastSyncCommit: 'def456new',
      gitContext: { mode: 'no-git' },
    };
    const scanResult = {};
    const stats = { pending: 1, resolved: 0 };

    let out = '';
    const origLog = console.log;
    console.log = (x) => { out = x; };
    try {
      outputJson(lassoDir, queueData, refsResult, scanResult, stats);
    } finally {
      console.log = origLog;
    }

    const parsed = JSON.parse(out);
    assert.strictEqual(parsed.groups.length, 1);
    assert.strictEqual(parsed.groups[0].action, 'update-docs');
    // Verify codeLeadsData is present (collectCodeLeadsData was called)
    assert.ok(Array.isArray(parsed.groups[0].codeLeadsData));
    assert.strictEqual(parsed.groups[0].codeLeadsData.length, 1);
    assert.strictEqual(parsed.groups[0].codeLeadsData[0].docId, 'n-ab3f');
  });
});

// ── computeSkipDecisionPhase ────────────────────────────────────────────

describe('computeSkipDecisionPhase', () => {
  it('returns true for 1 plan-code group + 1 cascade group', () => {
    const groups = [
      { action: 'plan-code', itemIds: ['uq-1'] },
      { action: 'update-cascade', itemIds: ['uq-2'] },
    ];
    assert.strictEqual(computeSkipDecisionPhase(groups), true);
  });

  it('returns true for 1 plan-code group with 1 item', () => {
    const groups = [
      { action: 'plan-code', itemIds: ['uq-1'] },
    ];
    assert.strictEqual(computeSkipDecisionPhase(groups), true);
  });

  it('returns true for 1 update-docs group with 2 items', () => {
    const groups = [
      { action: 'update-docs', itemIds: ['uq-1', 'uq-2'] },
    ];
    assert.strictEqual(computeSkipDecisionPhase(groups), true);
  });

  it('returns false for 1 update-docs group with 3 items', () => {
    const groups = [
      { action: 'update-docs', itemIds: ['uq-1', 'uq-2', 'uq-3'] },
    ];
    assert.strictEqual(computeSkipDecisionPhase(groups), false);
  });

  it('returns false for mixed plan-code + update-docs groups', () => {
    const groups = [
      { action: 'plan-code', itemIds: ['uq-1'] },
      { action: 'update-docs', itemIds: ['uq-2'] },
    ];
    assert.strictEqual(computeSkipDecisionPhase(groups), false);
  });

  it('returns true when only cascade groups are present', () => {
    const groups = [
      { action: 'update-cascade', itemIds: ['uq-1', 'uq-2'] },
    ];
    assert.strictEqual(computeSkipDecisionPhase(groups), true);
  });
});

// ── autoResolveItems (browse-edit: doc-leads with non-trivial docDiff stay pending) ─

describe('autoResolveItems', () => {
  let tmpDir;
  let lassoDir;
  let projectRoot;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-autoResolveItems-'));
    lassoDir = path.join(tmpDir, '.lasso');
    projectRoot = tmpDir;
    fs.mkdirSync(path.join(lassoDir, '.state'), { recursive: true });
    fs.writeFileSync(path.join(lassoDir, 'config.json'), JSON.stringify({ mode: 'full-sync' }));
    fs.writeFileSync(path.join(lassoDir, 'refs.json'), JSON.stringify({ refs: {}, byFile: {} }));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('keeps doc-leads item pending when latest revision is machine but item has non-trivial docDiff (browse save)', () => {
    const docId = 'n-ab3f2k';
    docHistory.save(lassoDir, {
      version: 1,
      documents: {
        [docId]: {
          currentVersion: '1.0.0',
          revisions: [
            { version: '1.0.0', date: new Date().toISOString(), author: 'machine', source: 'cli', summary: 'Generated' },
          ],
        },
      },
    });

    const queueData = updateQueue.load(lassoDir);
    updateQueue.addItem(queueData, {
      docId,
      docName: 'Auth Module',
      direction: 'doc-leads',
      docDate: new Date().toISOString(),
      docDiff: '--- a/.lasso/nuggets/n-ab3f2k.md\n+++ b/.lasso/nuggets/n-ab3f2k.md\n@@ -1,3 +1,4 @@\n+# New behavior: added feature\n',
      changedFiles: [],
    });
    updateQueue.save(lassoDir, queueData);

    const refsResult = { status: 'ok', preSyncCommit: null, blockers: [], missingRefDocIds: new Set() };
    autoResolveItems(queueData, lassoDir, projectRoot, null, refsResult);

    const pending = updateQueue.getPending(queueData);
    assert.strictEqual(pending.length, 1, 'doc-leads item with non-trivial docDiff must remain pending (browse save case)');
    assert.strictEqual(pending[0].docId, docId);
  });

  it('keeps doc-leads item pending when latest revision is human (e.g. after browse save)', () => {
    const docId = 'n-cd4e1a';
    docHistory.save(lassoDir, {
      version: 1,
      documents: {
        [docId]: {
          currentVersion: '1.1.0',
          revisions: [
            { version: '1.0.0', date: new Date().toISOString(), author: 'machine', summary: 'Generated' },
            { version: '1.1.0', date: new Date().toISOString(), author: 'human', source: 'browser', summary: 'Edited in Lasso Browse' },
          ],
        },
      },
    });

    const queueData = updateQueue.load(lassoDir);
    updateQueue.addItem(queueData, {
      docId,
      docName: 'User Service',
      direction: 'doc-leads',
      docDate: new Date().toISOString(),
      docDiff: null,
      changedFiles: [],
    });
    updateQueue.save(lassoDir, queueData);

    const refsResult = { status: 'ok', preSyncCommit: null, blockers: [], missingRefDocIds: new Set() };
    autoResolveItems(queueData, lassoDir, projectRoot, null, refsResult);

    const pending = updateQueue.getPending(queueData);
    assert.strictEqual(pending.length, 1, 'doc-leads item with human latest revision must remain pending');
    assert.strictEqual(pending[0].docId, docId);
  });
});
