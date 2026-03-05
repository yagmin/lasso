'use strict';

const fs = require('fs');
const path = require('path');
const logger = require('../util/logger');
const { loadConfigRaw } = require('../util/config');
const { removeCursorHookEntries } = require('../util/cursor-hooks');
const { removeCursorSettings } = require('../util/cursor-settings');
const { removeClaudePermissions } = require('../util/claude-permissions');
const { removeClaudeMdBlock } = require('../util/claude-md');
const { removeAgentsMdBlock } = require('../util/agents-md');

/**
 * lasso uninstall — Remove Lasso from the current project.
 *
 * Removes .lasso/, Cursor and Claude Code integrations, and merged context/settings.
 * Reads .lasso/config.json when present for logging only; always attempts removal
 * of every known artifact so it is idempotent and resilient to missing items.
 * Does not fail if artifacts are already gone.
 */

function run(lassoDir, args) {
  if (!lassoDir) {
    logger.info('Lasso is not initialized in this project (no .lasso/ directory).');
    process.exit(0);
  }

  const projectRoot = path.dirname(lassoDir);
  const pkgRoot = path.join(__dirname, '..', '..');

  const config = loadConfigRaw(lassoDir);
  const ide = config.ide && typeof config.ide === 'object'
    ? config.ide
    : { claudeCode: true, cursor: true };

  if (ide.cursor) {
    logger.info('Removing Cursor integration…');
  }
  if (ide.claudeCode) {
    logger.info('Removing Claude Code integration…');
  }

  // ── Cursor ─────────────────────────────────────────────────────────────
  try {
    const cursorRulesDir = path.join(projectRoot, '.cursor', 'rules', 'lasso');
    if (fs.existsSync(cursorRulesDir)) {
      fs.rmSync(cursorRulesDir, { recursive: true });
      logger.info('Cursor rules removed.');
    }
  } catch (e) {
    // best-effort; continue
  }

  try {
    const cursorCmdDir = path.join(projectRoot, '.cursor', 'commands');
    let removed = false;
    const cursorCmdLassoDir = path.join(cursorCmdDir, 'lasso');
    if (fs.existsSync(cursorCmdLassoDir)) {
      fs.rmSync(cursorCmdLassoDir, { recursive: true });
      removed = true;
    }
    if (fs.existsSync(cursorCmdDir)) {
      const toRemove = fs.readdirSync(cursorCmdDir).filter(f => f.startsWith('lasso-') && f.endsWith('.md'));
      for (const file of toRemove) {
        fs.unlinkSync(path.join(cursorCmdDir, file));
        removed = true;
      }
    }
    if (removed) {
      logger.info('Cursor slash commands removed.');
    }
  } catch (e) {
    // best-effort; continue
  }

  try {
    const cursorHooksDir = path.join(projectRoot, '.cursor', 'hooks', 'lasso');
    if (fs.existsSync(cursorHooksDir)) {
      fs.rmSync(cursorHooksDir, { recursive: true });
      logger.info('Cursor hooks removed.');
    }
  } catch (e) {
    // best-effort; continue
  }

  try {
    if (removeCursorHookEntries(projectRoot)) {
      logger.info('Cursor hooks.json entries removed.');
    }
  } catch (e) {
    // best-effort; continue
  }

  try {
    if (removeCursorSettings(projectRoot, lassoDir)) {
      logger.info('Cursor settings (unprotectedFiles) removed.');
    }
  } catch (e) {
    // best-effort; continue
  }

  try {
    if (removeAgentsMdBlock(projectRoot)) {
      logger.info('AGENTS.md Lasso block removed.');
    }
  } catch (e) {
    // best-effort; continue
  }

  // ── Claude Code ────────────────────────────────────────────────────────
  try {
    const claudeCmdDir = path.join(projectRoot, '.claude', 'commands');
    let removed = false;
    const claudeCmdLassoDir = path.join(claudeCmdDir, 'lasso');
    if (fs.existsSync(claudeCmdLassoDir)) {
      fs.rmSync(claudeCmdLassoDir, { recursive: true });
      removed = true;
    }
    if (fs.existsSync(claudeCmdDir)) {
      const toRemove = fs.readdirSync(claudeCmdDir).filter(f => f.startsWith('lasso-') && f.endsWith('.md'));
      for (const file of toRemove) {
        fs.unlinkSync(path.join(claudeCmdDir, file));
        removed = true;
      }
    }
    if (removed) {
      logger.info('Claude Code slash commands removed.');
    }
  } catch (e) {
    // best-effort; continue
  }

  try {
    const claudeHookSrcDir = path.join(pkgRoot, '.claude', 'hooks');
    const claudeHookTargetDir = path.join(projectRoot, '.claude', 'hooks');
    if (fs.existsSync(claudeHookSrcDir) && fs.existsSync(claudeHookTargetDir)) {
      const hookFiles = fs.readdirSync(claudeHookSrcDir).filter(f => f.endsWith('.js'));
      for (const file of hookFiles) {
        const p = path.join(claudeHookTargetDir, file);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }
      logger.info('Claude Code hooks removed.');
    }
  } catch (e) {
    // best-effort; continue
  }

  try {
    if (removeClaudePermissions(projectRoot, lassoDir)) {
      logger.info('Claude Code settings (permissions/hooks) removed.');
    }
  } catch (e) {
    // best-effort; continue
  }

  try {
    if (removeClaudeMdBlock(projectRoot)) {
      logger.info('CLAUDE.md Lasso block removed.');
    }
  } catch (e) {
    // best-effort; continue
  }

  // ── Post-merge git hook ─────────────────────────────────────────────────
  try {
    const { execFileSync } = require('child_process');
    // Discover git repos from config to handle multi-repo
    const gitRepos = config.gitRepos || null;
    const hookRoots = [];
    if (gitRepos && gitRepos.mode === 'multi-repo' && Array.isArray(gitRepos.repos)) {
      for (const repo of gitRepos.repos) {
        hookRoots.push(path.join(projectRoot, repo.path));
      }
    } else {
      hookRoots.push(projectRoot);
    }
    for (const repoRoot of hookRoots) {
      try {
        const gitDir = execFileSync('git', ['rev-parse', '--git-dir'], {
          cwd: repoRoot,
          encoding: 'utf8',
          timeout: 5000,
          stdio: ['pipe', 'pipe', 'pipe'],
        }).trim();
        const absGitDir = path.isAbsolute(gitDir) ? gitDir : path.join(repoRoot, gitDir);
        const hookPath = path.join(absGitDir, 'hooks', 'post-merge');
        if (fs.existsSync(hookPath)) {
          const content = fs.readFileSync(hookPath, 'utf8');
          if (content.includes('# lasso-managed')) {
            fs.unlinkSync(hookPath);
            logger.info('Post-merge git hook removed.');
          }
        }
      } catch (_) {
        // best-effort per repo
      }
    }
  } catch (_) {
    // best-effort
  }

  // ── Git merge driver ────────────────────────────────────────────────────
  try {
    const { execFileSync } = require('child_process');
    execFileSync('git', ['config', '--remove-section', 'merge.lasso-refs'], {
      cwd: projectRoot,
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    logger.info('Git merge driver (lasso-refs) removed.');
  } catch (_) {
    // best-effort; may not be in a git repo or driver was never registered
  }
  try {
    const { execFileSync } = require('child_process');
    execFileSync('git', ['config', '--remove-section', 'merge.lasso-doc-history'], {
      cwd: projectRoot,
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    logger.info('Git merge driver (lasso-doc-history) removed.');
  } catch (_) {
    // best-effort
  }

  // ── .lasso/ directory (last) ────────────────────────────────────────────
  try {
    if (fs.existsSync(lassoDir)) {
      fs.rmSync(lassoDir, { recursive: true });
      logger.info('.lasso/ directory removed.');
    }
  } catch (e) {
    logger.warn('Could not remove .lasso/ directory: ' + (e && e.message));
    process.exit(1);
  }

  logger.success('Lasso has been uninstalled from this project.');
}

module.exports = { run };
