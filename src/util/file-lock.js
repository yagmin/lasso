'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Simple file-based locking for .state/ files.
 *
 * Prevents race conditions between the background detection hook
 * (lasso-notify.js) and foreground CLI commands (lasso update, lasso sync)
 * that both write to update-queue.json and sync-state.json.
 *
 * Uses a .lock file with PID. Stale locks (from dead processes) are
 * automatically cleaned up.
 */

const LOCK_TIMEOUT_MS = 5000; // Max time to wait for a lock
const LOCK_RETRY_MS = 50;     // Retry interval
const STALE_LOCK_MS = 30000;  // Consider lock stale after 30s

/**
 * Check if a process with the given PID is running.
 */
function isProcessRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM'; // EPERM means process exists but we can't signal it
  }
}

/**
 * Acquire a lock for the given file path.
 * Returns a release function, or null if the lock could not be acquired.
 *
 * @param {string} filePath - The file to lock (e.g., update-queue.json path)
 * @param {{ timeout?: number }} [opts]
 * @returns {{ release: Function } | null}
 */
function acquire(filePath, opts) {
  const lockPath = filePath + '.lock';
  const timeout = (opts && opts.timeout) || LOCK_TIMEOUT_MS;
  const startTime = Date.now();

  while (true) {
    // Try to create the lock file exclusively
    try {
      const fd = fs.openSync(lockPath, 'wx');
      const lockData = JSON.stringify({ pid: process.pid, time: Date.now() });
      fs.writeSync(fd, lockData);
      fs.closeSync(fd);

      // Lock acquired
      return {
        release() {
          try { fs.unlinkSync(lockPath); } catch (_) {}
        },
      };
    } catch (e) {
      if (e.code !== 'EEXIST') {
        // Unexpected error — fail gracefully
        return null;
      }
    }

    // Lock file exists — check if it's stale
    try {
      const raw = fs.readFileSync(lockPath, 'utf8');
      const lockData = JSON.parse(raw);

      const isStale = (Date.now() - lockData.time) > STALE_LOCK_MS;
      const isDeadProcess = lockData.pid && !isProcessRunning(lockData.pid);

      if (isStale || isDeadProcess) {
        // Remove stale lock and retry immediately
        try { fs.unlinkSync(lockPath); } catch (_) {}
        continue;
      }
    } catch (_) {
      // Can't read lock file — remove and retry
      try { fs.unlinkSync(lockPath); } catch (_) {}
      continue;
    }

    // Check timeout
    if (Date.now() - startTime >= timeout) {
      return null; // Could not acquire lock in time
    }

    // Wait and retry (synchronous sleep via busy-wait with minimal overhead)
    const waitUntil = Date.now() + LOCK_RETRY_MS;
    while (Date.now() < waitUntil) {
      // Busy-wait (Node.js has no synchronous sleep without native addons)
    }
  }
}

/**
 * Execute a function while holding a lock on the given file.
 * If the lock cannot be acquired, the function runs without locking
 * (best-effort, avoids blocking the CLI).
 *
 * @param {string} filePath - The file to lock
 * @param {Function} fn - Function to execute while holding the lock
 * @returns {*} - Return value of fn
 */
function withLock(filePath, fn) {
  const lock = acquire(filePath, { timeout: LOCK_TIMEOUT_MS });
  try {
    return fn();
  } finally {
    if (lock) lock.release();
  }
}

module.exports = {
  acquire,
  withLock,
  LOCK_TIMEOUT_MS,
  LOCK_RETRY_MS,
  STALE_LOCK_MS,
};
