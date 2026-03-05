'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const GIT_TIMEOUT = 10000; // 10s for most commands
const GIT_SEARCH_TIMEOUT = 30000; // 30s for -S searches

/**
 * Run git with array args (no shell) — safe for user-controlled paths.
 * @param {string[]} args - Git arguments (e.g. ['diff', 'HEAD', '--', filePath])
 * @param {string} cwd - Working directory
 * @param {number} [timeout] - Timeout ms
 * @returns {string} Trimmed stdout
 */
function gitArgs(args, cwd, timeout) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      timeout: timeout || GIT_TIMEOUT,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch (e) {
    return '';
  }
}

// ─── Context Detection ─────────────────────────────────────────────────

/**
 * Check if a directory is inside a git repository.
 */
function isGitRepo(dir) {
  const result = gitArgs(['rev-parse', '--is-inside-work-tree'], dir);
  return result === 'true';
}

/**
 * Check if the repository is a shallow clone.
 */
function isShallowRepo(dir) {
  const result = gitArgs(['rev-parse', '--is-shallow-repository'], dir);
  return result === 'true';
}

/**
 * Get current HEAD commit hash.
 */
function getCurrentHead(dir) {
  return gitArgs(['rev-parse', 'HEAD'], dir);
}

/**
 * Check if a commit is an ancestor of HEAD.
 * Returns true if the commit is in the current history.
 */
function isAncestor(commit, dir) {
  if (!commit) return false;
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', commit, 'HEAD'], {
      cwd: dir,
      encoding: 'utf8',
      timeout: GIT_TIMEOUT,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Detect git context for the project.
 * Returns { mode: 'single-repo'|'multi-repo'|'no-git', repos: [...] }
 */
function detectGitContext(projectRoot, manifestGitRepos) {
  // Check single-repo first
  if (isGitRepo(projectRoot)) {
    return {
      mode: 'single-repo',
      repos: [{
        prefix: '',
        repoPath: projectRoot,
        isGit: true,
        isShallow: isShallowRepo(projectRoot),
        currentHead: getCurrentHead(projectRoot),
      }],
    };
  }

  // Check multi-repo
  if (manifestGitRepos && manifestGitRepos.length > 0) {
    const repos = [];
    let anyGit = false;

    for (const repo of manifestGitRepos) {
      const repoDir = path.resolve(projectRoot, repo.repoPath);
      const repoIsGit = fs.existsSync(repoDir) && isGitRepo(repoDir);

      if (repoIsGit) anyGit = true;

      repos.push({
        prefix: repo.prefix,
        repoPath: repoDir,
        lastSyncCommit: repo.lastSyncCommit,
        isGit: repoIsGit,
        isShallow: repoIsGit ? isShallowRepo(repoDir) : false,
        currentHead: repoIsGit ? getCurrentHead(repoDir) : null,
      });
    }

    if (anyGit) {
      return { mode: 'multi-repo', repos };
    }
  }

  return { mode: 'no-git', repos: [] };
}

// ─── Change Detection ──────────────────────────────────────────────────

/**
 * Parse git diff --name-status output into an array of { status, oldPath, newPath }.
 * For renames (R###), both oldPath and newPath are set.
 * For regular changes, only oldPath is set (newPath === oldPath).
 */
function parseDiffNameStatus(output) {
  if (!output) return [];

  const entries = [];
  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 2) continue;

    const status = parts[0].trim();
    if (status.startsWith('R') || status.startsWith('C')) {
      entries.push({
        status: status[0], // R or C
        similarity: parseInt(status.slice(1), 10) || 0,
        oldPath: parts[1].trim(),
        newPath: parts[2] ? parts[2].trim() : parts[1].trim(),
      });
    } else {
      entries.push({
        status: status,
        similarity: null,
        oldPath: parts[1].trim(),
        newPath: parts[1].trim(),
      });
    }
  }
  return entries;
}

/**
 * Get changed files since a commit with rename detection.
 * Returns { committed: [...], uncommitted: [...], staged: [...] }
 * Each entry is { status, oldPath, newPath, similarity }.
 */
function getChanges(repoDir, lastSyncCommit) {
  const result = { committed: [], uncommitted: [], staged: [] };

  // Committed changes since last sync
  if (lastSyncCommit) {
    const committed = gitArgs(['diff', '--name-status', '-M', lastSyncCommit + '..HEAD'], repoDir);
    result.committed = parseDiffNameStatus(committed);
  }

  // Uncommitted (working tree)
  const uncommitted = gitArgs(['diff', '--name-status', 'HEAD'], repoDir);
  result.uncommitted = parseDiffNameStatus(uncommitted);

  // Staged
  const staged = gitArgs(['diff', '--name-status', '--cached'], repoDir);
  result.staged = parseDiffNameStatus(staged);

  return result;
}

/**
 * Get all changed file paths (workspace-relative) and a rename map.
 * prefix: repo prefix to prepend (e.g., "loma-backend/"), empty for single-repo.
 * Returns { changedFiles: Set<string>, renames: Map<oldPath, newPath>, addedFiles: Set<string>, deletedFiles: Set<string> }
 */
function getChangeSummary(repoDir, lastSyncCommit, prefix) {
  const changes = getChanges(repoDir, lastSyncCommit);
  const changedFiles = new Set();
  const renames = new Map(); // old workspace path -> new workspace path
  const addedFiles = new Set();
  const deletedFiles = new Set();

  const normalizePrefix = prefix ? (prefix.endsWith('/') ? prefix : prefix + '/') : '';

  function toWorkspacePath(gitPath) {
    return normalizePrefix + gitPath;
  }

  for (const changeSet of [changes.committed, changes.uncommitted, changes.staged]) {
    for (const entry of changeSet) {
      const wsOld = toWorkspacePath(entry.oldPath);
      const wsNew = toWorkspacePath(entry.newPath);

      if (entry.status === 'R') {
        renames.set(wsOld, wsNew);
        changedFiles.add(wsNew);
      } else if (entry.status === 'A') {
        addedFiles.add(wsNew);
        changedFiles.add(wsNew);
      } else if (entry.status === 'D') {
        deletedFiles.add(wsOld);
        changedFiles.add(wsOld);
      } else {
        // M, T, etc.
        changedFiles.add(wsOld);
      }
    }
  }

  return { changedFiles, renames, addedFiles, deletedFiles };
}

// ─── Function Movement Detection ───────────────────────────────────────

/**
 * Search git history for commits where a function name was added/removed.
 * Returns the new file path (workspace-relative) if a single clear match is found, null otherwise.
 * This is expensive — use sparingly.
 */
function findFunctionMovement(functionName, repoDir, prefix) {
  const normalizePrefix = prefix ? (prefix.endsWith('/') ? prefix : prefix + '/') : '';

  // Find the most recent commit that changed the count of this function name
  const commitHash = gitArgs(
    ['log', '-1', '--format=%H', '-S', functionName],
    repoDir,
    GIT_SEARCH_TIMEOUT
  );

  if (!commitHash) return null;

  // Look at that commit's diff to find which files gained/lost the function
  const diff = gitArgs(['diff', commitHash + '^..' + commitHash, '--name-status'], repoDir);

  if (!diff) return null;

  const entries = parseDiffNameStatus(diff);
  const candidates = [];

  for (const entry of entries) {
    if (entry.status === 'A' || entry.status === 'M') {
      // Check if this file actually contains the function now
      const filePath = path.join(repoDir, entry.newPath);
      if (fs.existsSync(filePath)) {
        try {
          const content = fs.readFileSync(filePath, 'utf8');
          if (content.includes(functionName)) {
            candidates.push(normalizePrefix + entry.newPath);
          }
        } catch (e) {
          // skip
        }
      }
    }
  }

  // Single clear match rule
  if (candidates.length === 1) {
    return candidates[0];
  }

  return null;
}

/**
 * Validate that a lastSyncCommit is usable.
 * Returns 'valid' | 'invalid' | 'none'.
 */
function validateLastSyncCommit(commit, repoDir) {
  if (!commit) return 'none';
  if (!isAncestor(commit, repoDir)) return 'invalid';
  return 'valid';
}

/**
 * Get a change summary that treats ALL tracked files as changed.
 * Used by --force to bypass incremental git diff.
 * Returns the same shape as getChangeSummary.
 */
function getFullChangeSummary(repoDir, prefix) {
  const normalizePrefix = prefix ? (prefix.endsWith('/') ? prefix : prefix + '/') : '';
  const changedFiles = new Set();
  const addedFiles = new Set();

  const tracked = gitArgs(['ls-files'], repoDir);
  if (tracked) {
    for (const line of tracked.split('\n')) {
      const file = line.trim();
      if (file) changedFiles.add(normalizePrefix + file);
    }
  }

  // Include uncommitted working-tree changes
  const uncommitted = gitArgs(['diff', '--name-only', 'HEAD'], repoDir);
  if (uncommitted) {
    for (const line of uncommitted.split('\n')) {
      const file = line.trim();
      if (file) changedFiles.add(normalizePrefix + file);
    }
  }

  return { changedFiles, renames: new Map(), addedFiles, deletedFiles: new Set() };
}

// ─── Document Change Detection ──────────────────────────────────────────

/**
 * Detect which .lasso/ document files have changed (uncommitted, staged, or untracked).
 * Shared utility used by both sync.js (both-changed detection) and plan.js (doc-leads detection).
 *
 * @param {string} projectRoot - Project root directory
 * @param {string} lassoDir - Absolute path to .lasso/ directory
 * @param {{ allMode?: boolean }} [options] - If allMode is true, returns all doc files
 * @returns {Set<string>} Set of changed file paths relative to projectRoot
 */
function getDocChanges(projectRoot, lassoDir, options) {
  const changedFiles = new Set();
  const lassoRelPath = path.relative(projectRoot, lassoDir);

  if (options && options.allMode) {
    // Return all doc files
    const docDirs = ['nuggets', 'processes', 'tools', 'contexts'];
    for (const dirName of docDirs) {
      const dir = path.join(lassoDir, dirName);
      if (fs.existsSync(dir)) {
        const files = fs.readdirSync(dir).filter(f => f.endsWith('.md') && f !== '.gitkeep');
        for (const f of files) {
          changedFiles.add(path.join(lassoRelPath, dirName, f));
        }
      }
    }
    return changedFiles;
  }

  try {
    // Detect uncommitted + staged changes to .lasso/ doc files (execFileSync avoids shell injection)
    const diffOutput = [
      gitArgs(['diff', '--name-only', 'HEAD', '--', lassoRelPath], projectRoot),
      gitArgs(['diff', '--name-only', '--cached', '--', lassoRelPath], projectRoot),
    ].join('\n').trim();

    // Also check untracked new files
    const untrackedOutput = gitArgs(['ls-files', '--others', '--exclude-standard', '--', lassoRelPath], projectRoot);

    const allFiles = [
      ...(diffOutput ? diffOutput.split('\n') : []),
      ...(untrackedOutput ? untrackedOutput.split('\n') : []),
    ].filter(f => f.endsWith('.md'));

    for (const f of allFiles) {
      changedFiles.add(f);
    }
  } catch (e) {
    // Git not available — return empty set (caller should handle gracefully)
  }

  return changedFiles;
}

/**
 * Detect changed doc files by filesystem mtime, independent of git.
 * Walks nuggets/, processes/, tools/, contexts/ and returns a Set<string>
 * of relative paths (relative to projectRoot) for files modified after sinceTimestamp.
 * If sinceTimestamp is null, returns all doc files (conservative first-run behavior).
 *
 * @param {string} lassoDir - Absolute path to .lasso/ directory
 * @param {number|null} sinceTimestamp - Epoch ms cutoff, or null for all files
 * @returns {Set<string>} Set of changed file paths relative to projectRoot
 */
function getDocChangesByMtime(lassoDir, sinceTimestamp) {
  const projectRoot = path.dirname(lassoDir);
  const lassoRelPath = path.relative(projectRoot, lassoDir);
  const changedFiles = new Set();
  const docDirs = ['nuggets', 'processes', 'tools', 'contexts'];

  for (const dirName of docDirs) {
    const dir = path.join(lassoDir, dirName);
    if (!fs.existsSync(dir)) continue;
    let files;
    try {
      files = fs.readdirSync(dir);
    } catch (_) {
      continue;
    }
    for (const f of files) {
      if (!f.endsWith('.md') || f === '.gitkeep') continue;
      const fullPath = path.join(dir, f);
      try {
        const stat = fs.statSync(fullPath);
        if (sinceTimestamp === null || sinceTimestamp === undefined || stat.mtimeMs > sinceTimestamp) {
          changedFiles.add(path.join(lassoRelPath, dirName, f));
        }
      } catch (_) {
        // skip unreadable files
      }
    }
  }

  return changedFiles;
}

module.exports = {
  isGitRepo,
  isShallowRepo,
  getCurrentHead,
  isAncestor,
  detectGitContext,
  getChanges,
  getChangeSummary,
  getFullChangeSummary,
  findFunctionMovement,
  validateLastSyncCommit,
  parseDiffNameStatus,
  getDocChanges,
  getDocChangesByMtime,
};
