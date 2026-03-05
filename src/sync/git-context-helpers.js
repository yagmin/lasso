'use strict';

/**
 * Get the commit hash to use for sync state based on the git context.
 * - single-repo: use the single repo's currentHead
 * - multi-repo / no-git: return null (per-repo commits handled separately)
 *
 * @param {Object} gitContext - From git-ops.detectGitContext
 * @returns {string|null}
 */
function getCommitForContext(gitContext) {
  if (!gitContext) return null;
  if (gitContext.mode === 'single-repo' && gitContext.repos && gitContext.repos[0]) {
    return gitContext.repos[0].currentHead || null;
  }
  return null;
}

/**
 * Build a per-repo commit map for multi-repo sync state.
 * Only includes git repos that have a currentHead.
 *
 * @param {Object} gitContext - From git-ops.detectGitContext
 * @returns {Object|null} - { [prefix]: commitHash }
 */
function getRepoCommitsForContext(gitContext) {
  if (!gitContext || gitContext.mode !== 'multi-repo' || !gitContext.repos) return null;

  const commits = {};
  for (const repo of gitContext.repos) {
    if (repo.isGit && repo.currentHead) {
      commits[repo.prefix] = repo.currentHead;
    }
  }
  return Object.keys(commits).length > 0 ? commits : null;
}

module.exports = {
  getCommitForContext,
  getRepoCommitsForContext,
};

