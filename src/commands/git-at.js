'use strict';

const path = require('path');
const { execFileSync } = require('child_process');
const logger = require('../util/logger');
const syncState = require('../sync/sync-state');
const updateQueue = require('../sync/update-queue');
const { isNoSync } = require('../util/config');
const { detectGitContext, isAncestor } = require('../sync/git-ops');
const parseMarkdown = require('../sync/parse-markdown');

/**
 * lasso git-at <commit> -- Manually set the last sync commit.
 */

function run(lassoDir, args) {
  if (!lassoDir) {
    logger.error('No .lasso/ directory found. Run "lasso init" first.');
    process.exit(2);
  }

  const commit = args[0];
  if (!commit) {
    console.log('Usage: lasso git-at <commit>');
    console.log('');
    console.log('Set the last sync commit to a specific git commit.');
    console.log('The next sync/update will process changes after this commit.');
    process.exit(1);
  }

  if (isNoSync(lassoDir)) {
    logger.error('git-at is not available in no-sync mode.');
    process.exit(2);
  }

  const projectRoot = path.dirname(lassoDir);
  const manifest = parseMarkdown.parseManifest(lassoDir);
  const gitRepos = (manifest && manifest.gitRepos) || [];
  const ctx = detectGitContext(projectRoot, gitRepos);

  if (ctx.mode === 'no-git') {
    logger.error('No git repository found.');
    process.exit(2);
  }

  if (ctx.mode === 'multi-repo') {
    logger.error('git-at does not support multi-repo mode yet. Use lasso sync to update commit tracking.');
    process.exit(2);
  }

  const repoDir = ctx.repos[0].repoPath;

  // Resolve the commit (handles short hashes, refs like HEAD~5, branch names, etc.)
  let resolved;
  try {
    resolved = execFileSync('git', ['rev-parse', '--verify', commit], {
      cwd: repoDir,
      encoding: 'utf8',
      timeout: 10000,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch (_) {
    logger.error(`Invalid commit: ${commit}`);
    process.exit(2);
  }

  if (!resolved) {
    logger.error(`Could not resolve commit: ${commit}`);
    process.exit(2);
  }

  // Warn if not an ancestor of HEAD
  if (!isAncestor(resolved, repoDir)) {
    logger.warn(`Commit ${resolved.slice(0, 10)} is not an ancestor of HEAD.`);
    logger.warn('The next sync may not detect changes correctly.');
  }

  // Update sync state
  const state = syncState.load(lassoDir);
  const oldCommit = state.lastSyncCommit || 'none';
  state.lastSyncCommit = resolved;
  syncState.save(lassoDir, state);

  // Reset update-queue scan position to match
  const queueData = updateQueue.load(lassoDir);
  queueData.lastScanCommit = resolved;
  queueData.lastDocScanTime = null;
  updateQueue.save(lassoDir, queueData);

  logger.success('Last sync commit updated.');
  logger.label('Old', oldCommit);
  logger.label('New', resolved);
}

module.exports = { run };
