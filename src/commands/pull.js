'use strict';

const path = require('path');
const { execFileSync } = require('child_process');
const logger = require('../util/logger');
const { loadConfigRaw } = require('../util/config');

/**
 * lasso pull — Git pull + sync + merge-check in one step.
 *
 * 1. Runs `git pull` in each discovered repo (single or multi-repo)
 * 2. Runs `lasso sync --refs-only` to fix line-number drift
 * 3. Runs `lasso merge-check` to validate .lasso/ integrity (non-fatal)
 *
 * Extra args are passed through to `git pull` (e.g. --rebase, --ff-only).
 */

function run(lassoDir, args) {
  if (!lassoDir) {
    logger.error('No .lasso/ directory found. Run "lasso init" first.');
    process.exit(1);
  }

  const projectRoot = path.dirname(lassoDir);
  const config = loadConfigRaw(lassoDir);
  const binPath = path.join(__dirname, '..', '..', 'bin', 'lasso.js');

  // Determine repos to pull
  const gitRepos = config.gitRepos || null;
  const repos = [];
  if (gitRepos && gitRepos.mode === 'multi-repo' && Array.isArray(gitRepos.repos)) {
    for (const repo of gitRepos.repos) {
      repos.push({
        label: repo.prefix || repo.path,
        cwd: path.join(projectRoot, repo.path),
      });
    }
  } else {
    repos.push({ label: '.', cwd: projectRoot });
  }

  // Step 1: git pull in each repo (execFileSync avoids shell injection from extraArgs)
  for (const repo of repos) {
    const label = repos.length > 1 ? ` (${repo.label})` : '';
    logger.info(`Pulling${label}…`);
    try {
      execFileSync('git', ['pull', ...args], {
        cwd: repo.cwd,
        stdio: 'inherit',
        timeout: 120_000,
      });
    } catch (e) {
      logger.error(`git pull failed${label}`);
      process.exit(1);
    }
  }

  // Step 2: lasso sync --refs-only
  logger.info('');
  logger.info('Syncing refs…');
  try {
    execFileSync(process.execPath, [binPath, 'sync', '--refs-only', '--dir', lassoDir], {
      cwd: projectRoot,
      stdio: 'inherit',
      timeout: 30_000,
    });
  } catch (e) {
    logger.warn('sync --refs-only exited with errors (see above)');
  }

  // Step 3: lasso merge-check (non-fatal)
  logger.info('');
  logger.info('Running merge-check…');
  try {
    execFileSync(process.execPath, [binPath, 'merge-check', '--dir', lassoDir], {
      cwd: projectRoot,
      stdio: 'inherit',
      timeout: 30_000,
    });
  } catch (e) {
    logger.warn('merge-check reported issues (see above)');
  }
}

module.exports = { run };
