'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const updateQueue = require('../../src/sync/update-queue');

function queueWithBlocking() {
  return {
    version: 1,
    createdAt: new Date().toISOString(),
    lastScanCommit: null,
    items: [
      { id: 'uq-1', docId: 'n-a', status: 'grouped', groupId: 'grp-1' },
      { id: 'uq-2', docId: 'n-b', status: 'grouped', groupId: 'grp-2' },
      { id: 'uq-3', docId: 'p-x', status: 'grouped', groupId: 'grp-3' },
    ],
    groups: [
      { id: 'grp-1', label: 'Update docs', action: 'update-docs', itemIds: ['uq-1'], status: 'pending', blockedBy: [] },
      { id: 'grp-2', label: 'Plan code', action: 'plan-code', itemIds: ['uq-2'], status: 'pending', blockedBy: [] },
      { id: 'grp-3', label: 'Downstream docs need updating', action: 'update-cascade', itemIds: ['uq-3'], status: 'pending', blockedBy: ['grp-1', 'grp-2'] },
    ],
  };
}

describe('update-queue blocking', () => {
  describe('getUnresolvedBlockingGroupIds', () => {
    it('returns empty when blockedBy is empty', () => {
      const data = queueWithBlocking();
      const grp1 = data.groups[0];
      assert.deepStrictEqual(updateQueue.getUnresolvedBlockingGroupIds(data, grp1), []);
    });

    it('returns all blocking group ids when none are resolved', () => {
      const data = queueWithBlocking();
      const grp3 = data.groups[2];
      assert.deepStrictEqual(updateQueue.getUnresolvedBlockingGroupIds(data, grp3), ['grp-1', 'grp-2']);
    });

    it('returns only unresolved blocking ids after some are resolved', () => {
      const data = queueWithBlocking();
      data.groups[0].status = 'resolved';
      const grp3 = data.groups[2];
      assert.deepStrictEqual(updateQueue.getUnresolvedBlockingGroupIds(data, grp3), ['grp-2']);
    });

    it('returns empty when all blocking groups are resolved', () => {
      const data = queueWithBlocking();
      data.groups[0].status = 'resolved';
      data.groups[1].status = 'resolved';
      const grp3 = data.groups[2];
      assert.deepStrictEqual(updateQueue.getUnresolvedBlockingGroupIds(data, grp3), []);
    });
  });

  describe('isGroupBlocked', () => {
    it('returns false when blockedBy is empty', () => {
      const data = queueWithBlocking();
      assert.strictEqual(updateQueue.isGroupBlocked(data, data.groups[0]), false);
    });

    it('returns true when any blockedBy group is pending', () => {
      const data = queueWithBlocking();
      assert.strictEqual(updateQueue.isGroupBlocked(data, data.groups[2]), true);
    });

    it('returns false when all blockedBy groups are resolved', () => {
      const data = queueWithBlocking();
      data.groups[0].status = 'resolved';
      data.groups[1].status = 'resolved';
      assert.strictEqual(updateQueue.isGroupBlocked(data, data.groups[2]), false);
    });
  });

  describe('resolveGroup', () => {
    it('resolves an unblocked group and returns true', () => {
      const data = queueWithBlocking();
      const ok = updateQueue.resolveGroup(data, 'grp-1', 'doc-updated');
      assert.strictEqual(ok, true);
      assert.strictEqual(data.groups[0].status, 'resolved');
      assert.strictEqual(data.items[0].status, 'resolved');
    });

    it('refuses to resolve a blocked group and returns false', () => {
      const data = queueWithBlocking();
      const ok = updateQueue.resolveGroup(data, 'grp-3', 'skipped');
      assert.strictEqual(ok, false);
      assert.strictEqual(data.groups[2].status, 'pending');
      assert.strictEqual(data.items[2].status, 'grouped');
    });

    it('resolves a previously blocked group after dependencies are resolved', () => {
      const data = queueWithBlocking();
      updateQueue.resolveGroup(data, 'grp-1', 'doc-updated');
      updateQueue.resolveGroup(data, 'grp-2', 'code-planned');
      const ok = updateQueue.resolveGroup(data, 'grp-3', 'skipped');
      assert.strictEqual(ok, true);
      assert.strictEqual(data.groups[2].status, 'resolved');
    });

    it('returns false for unknown group id', () => {
      const data = queueWithBlocking();
      const ok = updateQueue.resolveGroup(data, 'grp-missing', 'skipped');
      assert.strictEqual(ok, false);
    });
  });
});
