'use strict';

const { execFileSync } = require('child_process');
const path = require('path');

/**
 * Extract git diffs for specific files since a given commit.
 */

/**
 * Get the diff for a single file since a commit.
 *
 * @param {string} repoDir - Path to the git repository
 * @param {string} sinceCommit - Commit hash to diff from
 * @param {string} filePath - Relative file path within the repo
 * @returns {string|null} - The diff output, or null if unavailable
 */
function getFileDiff(repoDir, sinceCommit, filePath) {
  if (!sinceCommit) return null;

  try {
    return execFileSync(
      'git',
      ['diff', `${sinceCommit}..HEAD`, '--', filePath],
      { cwd: repoDir, encoding: 'utf8', timeout: 15000, stdio: ['pipe', 'pipe', 'pipe'] }
    ).trim();
  } catch (e) {
    return null;
  }
}

/**
 * Get diffs for multiple files, combining into a single string.
 * Truncates individual diffs if they exceed maxLinesPerFile.
 *
 * @param {string} repoDir - Path to the git repository
 * @param {string} sinceCommit - Commit hash to diff from
 * @param {Array<string>} filePaths - Relative file paths
 * @param {number} maxLinesPerFile - Max diff lines per file (default 200)
 * @returns {string} - Combined diff output
 */
function getMultiFileDiff(repoDir, sinceCommit, filePaths, maxLinesPerFile = 200) {
  const parts = [];

  for (const filePath of filePaths) {
    const diff = getFileDiff(repoDir, sinceCommit, filePath);
    if (!diff) continue;

    const lines = diff.split('\n');
    if (lines.length > maxLinesPerFile) {
      parts.push(`--- ${filePath} (truncated to ${maxLinesPerFile} lines) ---`);
      parts.push(lines.slice(0, maxLinesPerFile).join('\n'));
      parts.push(`... ${lines.length - maxLinesPerFile} more lines ...`);
    } else {
      parts.push(`--- ${filePath} ---`);
      parts.push(diff);
    }
    parts.push('');
  }

  return parts.join('\n');
}

/**
 * Resolve the repo directory and relative path for a workspace-relative file.
 * For single-repo, the workspace path IS the relative path.
 * For multi-repo, strip the prefix to get the repo-relative path.
 *
 * @param {string} workspacePath - Workspace-relative file path
 * @param {Object} gitContext - From git-ops.detectGitContext
 * @returns {{ repoDir: string, relPath: string }|null}
 */
function resolveFileRepo(workspacePath, gitContext) {
  if (gitContext.mode === 'single-repo') {
    return { repoDir: gitContext.repos[0].repoPath, relPath: workspacePath };
  }

  if (gitContext.mode === 'multi-repo') {
    for (const repo of gitContext.repos) {
      if (!repo.isGit) continue;
      const prefix = repo.prefix ? (repo.prefix.endsWith('/') ? repo.prefix : repo.prefix + '/') : '';
      if (prefix && workspacePath.startsWith(prefix)) {
        return { repoDir: repo.repoPath, relPath: workspacePath.slice(prefix.length) };
      }
    }
  }

  return null;
}

/**
 * Generate a unified-diff-style output from two strings (before/after).
 * Used when git diff is unavailable (e.g., uncommitted browser saves).
 *
 * @param {string} before - Original content
 * @param {string} after - New content
 * @param {string} relPath - Relative file path for the diff header
 * @returns {string|null} - Unified diff string, or null if contents are identical
 */
function generateInProcessDiff(before, after, relPath) {
  if (before === after) return null;

  const oldLines = before.split('\n');
  const newLines = after.split('\n');
  const hunks = [];

  // Simple LCS-based diff: walk both arrays, collect hunks
  const maxLen = Math.max(oldLines.length, newLines.length);
  let i = 0;
  let j = 0;
  let hunkOldStart = null;
  let hunkRemoved = [];
  let hunkAdded = [];
  let hunkContext = [];

  function flushHunk() {
    if (hunkRemoved.length === 0 && hunkAdded.length === 0) return;
    const oldStart = hunkOldStart != null ? hunkOldStart + 1 : 1;
    const oldCount = hunkRemoved.length + hunkContext.length;
    const newStart = oldStart; // approximate
    const newCount = hunkAdded.length + hunkContext.length;
    const lines = [];
    lines.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    // Interleave: context before, then removes, then adds
    for (const c of hunkContext) lines.push(' ' + c);
    for (const r of hunkRemoved) lines.push('-' + r);
    for (const a of hunkAdded) lines.push('+' + a);
    hunks.push(lines.join('\n'));
    hunkOldStart = null;
    hunkRemoved = [];
    hunkAdded = [];
    hunkContext = [];
  }

  // Collect context lines around changes (up to 3 lines)
  const CONTEXT = 3;
  let pendingContext = [];

  while (i < oldLines.length || j < newLines.length) {
    if (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) {
      // Matching line
      if (hunkRemoved.length > 0 || hunkAdded.length > 0) {
        // We're in a hunk — add as trailing context
        pendingContext.push(oldLines[i]);
        if (pendingContext.length >= CONTEXT) {
          for (const c of pendingContext) hunkContext.push(c);
          pendingContext = [];
          flushHunk();
        }
      }
      i++;
      j++;
    } else {
      // Mismatch — flush pending context into current hunk
      if (pendingContext.length > 0) {
        for (const c of pendingContext) hunkContext.push(c);
        pendingContext = [];
      }
      if (hunkOldStart == null) hunkOldStart = i;

      // Greedy: find next matching line
      let foundI = -1;
      let foundJ = -1;
      const searchLimit = Math.min(50, maxLen);
      outer:
      for (let dist = 1; dist < searchLimit; dist++) {
        for (let di = 0; di <= dist; di++) {
          const dj = dist - di;
          if (i + di < oldLines.length && j + dj < newLines.length && oldLines[i + di] === newLines[j + dj]) {
            foundI = i + di;
            foundJ = j + dj;
            break outer;
          }
        }
      }

      if (foundI >= 0) {
        // Add removed and added lines up to the match
        while (i < foundI) { hunkRemoved.push(oldLines[i]); i++; }
        while (j < foundJ) { hunkAdded.push(newLines[j]); j++; }
      } else {
        // No match found — consume remaining
        while (i < oldLines.length) { hunkRemoved.push(oldLines[i]); i++; }
        while (j < newLines.length) { hunkAdded.push(newLines[j]); j++; }
      }
    }
  }

  // Flush any pending context into the last hunk
  if (pendingContext.length > 0 && (hunkRemoved.length > 0 || hunkAdded.length > 0)) {
    for (const c of pendingContext) hunkContext.push(c);
  }
  flushHunk();

  if (hunks.length === 0) return null;

  const header = `--- a/${relPath}\n+++ b/${relPath}`;
  return header + '\n' + hunks.join('\n');
}

module.exports = {
  getFileDiff,
  getMultiFileDiff,
  resolveFileRepo,
  generateInProcessDiff,
};
