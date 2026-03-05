'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const fileLock = require('../../src/util/file-lock');

describe('file-lock', () => {
  let tmpDir;
  let testFile;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-file-lock-'));
    testFile = path.join(tmpDir, 'test-data.json');
    fs.writeFileSync(testFile, '{}');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('acquire', () => {
    it('creates a lock file and returns a release function', () => {
      const lock = fileLock.acquire(testFile, { timeout: 1000 });
      assert.ok(lock, 'Lock should be acquired');
      assert.ok(fs.existsSync(testFile + '.lock'), 'Lock file should exist');

      lock.release();
      assert.ok(!fs.existsSync(testFile + '.lock'), 'Lock file should be removed after release');
    });

    it('lock file contains PID', () => {
      const lock = fileLock.acquire(testFile, { timeout: 1000 });
      const lockData = JSON.parse(fs.readFileSync(testFile + '.lock', 'utf8'));
      assert.strictEqual(lockData.pid, process.pid);
      lock.release();
    });

    it('removes stale lock from dead process', () => {
      // Write a lock file with a fake PID that doesn't exist
      const lockPath = testFile + '.lock';
      fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999999, time: Date.now() }));

      const lock = fileLock.acquire(testFile, { timeout: 1000 });
      assert.ok(lock, 'Should acquire lock after removing stale lock from dead process');
      lock.release();
    });

    it('removes stale lock that is too old', () => {
      const lockPath = testFile + '.lock';
      fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, time: Date.now() - fileLock.STALE_LOCK_MS - 1000 }));

      const lock = fileLock.acquire(testFile, { timeout: 1000 });
      assert.ok(lock, 'Should acquire lock after removing time-stale lock');
      lock.release();
    });
  });

  describe('withLock', () => {
    it('executes function and returns its result', () => {
      const result = fileLock.withLock(testFile, () => 42);
      assert.strictEqual(result, 42);
    });

    it('releases lock even if function throws', () => {
      assert.throws(() => {
        fileLock.withLock(testFile, () => { throw new Error('test'); });
      }, { message: 'test' });

      // Lock should be released — verify by acquiring again
      const lock = fileLock.acquire(testFile, { timeout: 100 });
      assert.ok(lock, 'Lock should be acquirable after error');
      lock.release();
    });

    it('lock file does not exist after withLock completes', () => {
      fileLock.withLock(testFile, () => {});
      assert.ok(!fs.existsSync(testFile + '.lock'));
    });
  });
});
