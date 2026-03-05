'use strict';

const fs = require('fs');
const path = require('path');
const logger = require('../util/logger');
const { mergeClaudePermissions } = require('../util/claude-permissions');
const { mergeCursorSettings } = require('../util/cursor-settings');
const { mergeCursorHooks } = require('../util/cursor-hooks');
const { loadConfigRaw } = require('../util/config');
const { injectClaudeMd, claudeMdReferencesAgents } = require('../util/claude-md');
const { injectAgentsMd } = require('../util/agents-md');
const { parse, compare, boundaryVersionsInRange } = require('../util/semver');
const { verifyAndRestoreAgentSpecs } = require('../util/agent-specs');

/**
 * lasso upgrade -- Update infrastructure files to the latest version.
 *
 * Options:
 *   --force   Same as a minor upgrade but only copy infra files (no migrations).
 *             Also runs even when already at the current version.
 *
 * Version-differentiated behavior:
 * - Patch (0.0.x): copy infra files, update VERSION.
 * - Minor (0.x.0) / Major (x.0.0): run migrations for boundary versions in range, then copy and VERSION.
 *
 * Overwrites lasso-owned files (GUIDE.md, templates, agents, browser.html,
 * Cursor rules, Claude Code commands) while never touching user data
 * (MANIFEST.md, refs.json, doc-history.json, nuggets/, processes/, tools/,
 * contexts/, plans/) except when a major migration explicitly does so.
 */

// Infrastructure files relative to .lasso/ that are safe to overwrite
const LASSO_DIR_FILES = [
  'GUIDE.md',
  'browser.html',
  'lasso_logo.svg',
  '.gitignore',
  '.gitattributes',
  'claude-permissions.json',
  'cursor-settings.json',
  'agents/lasso-documenter.md',
  'agents/lasso-find-usage.md',
  'agents/lasso-context.md',
  'templates/NUGGET_TEMPLATE.md',
  'templates/PROCESS_TEMPLATE.md',
  'templates/TOOL_TEMPLATE.md',
  'templates/CONTEXT_TEMPLATE.md',
  'templates/PLAN_TEMPLATE.md',
  'templates/RESEARCH_PLAN_TEMPLATE.md',
];

function run(lassoDir, args) {
  if (!lassoDir) {
    logger.error('No .lasso/ directory found. Run "lasso init" first.');
    process.exit(1);
  }

  const force = Array.isArray(args) && args.includes('--force');

  const { restored: agentRestored } = verifyAndRestoreAgentSpecs(lassoDir);
  if (agentRestored.length > 0) {
    logger.info(`Restored ${agentRestored.length} agent spec(s) from package: ${agentRestored.map(r => `.lasso/${r}`).join(', ')}`);
  }

  const projectRoot = path.dirname(lassoDir);
  const pkg = require('../../package.json');
  const newVersion = pkg.version;

  // Read current version
  const versionFile = path.join(lassoDir, 'VERSION');
  let currentVersion = null;
  if (fs.existsSync(versionFile)) {
    currentVersion = fs.readFileSync(versionFile, 'utf8').trim();
  }

  if (!force && currentVersion === newVersion) {
    logger.success(`Already up to date (v${newVersion}).`);
    process.exit(0);
  }

  const normalizedCurrent = currentVersion || '0.0.0';
  const boundaries = force ? [] : boundaryVersionsInRange(normalizedCurrent, newVersion);
  const migrationsDir = path.join(__dirname, '..', '..', 'upgrades', 'migrations');

  if (force) {
    logger.info('Upgrade: --force (infra copy + VERSION only, no migrations)');
  } else if (boundaries.length === 0) {
    logger.info('Upgrade tier: patch (infra copy + VERSION only)');
  } else if (fs.existsSync(migrationsDir)) {
    const tierLabel = boundaries.some((v) => parse(v).major > 0) ? 'major' : 'minor';
    logger.info(`Upgrade tier: ${tierLabel} (running ${boundaries.length} migration${boundaries.length === 1 ? '' : 's'})`);

    let previousVersion = normalizedCurrent;
    for (const toVersion of boundaries) {
      const migrationPath = path.join(migrationsDir, `${toVersion}.js`);
      if (!fs.existsSync(migrationPath)) continue;

      try {
        const migration = require(migrationPath);
        if (typeof migration.run === 'function') {
          migration.run(lassoDir, projectRoot, previousVersion, toVersion);
          logger.label('migration', `${previousVersion} → ${toVersion}`);
        }
        previousVersion = toVersion;
      } catch (err) {
        logger.error(`Migration ${toVersion} failed: ${err.message}`);
        if (err.stack) logger.info(err.stack);
        process.exit(2);
      }
    }
  } else if (boundaries.length > 0) {
    logger.info('No migrations directory found; skipping migration step.');
  }

  const templateDir = path.join(__dirname, '..', '..', 'lasso');
  if (!fs.existsSync(templateDir)) {
    logger.error('Template directory not found in package. Reinstall lasso.');
    process.exit(2);
  }

  const updated = [];
  const added = [];

  // Copy infrastructure files into .lasso/
  for (const relPath of LASSO_DIR_FILES) {
    const src = path.join(templateDir, relPath);
    const dest = path.join(lassoDir, relPath);

    if (!fs.existsSync(src)) continue;

    const existed = fs.existsSync(dest);

    // Ensure parent directory exists
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);

    if (existed) {
      updated.push(`.lasso/${relPath}`);
    } else {
      added.push(`.lasso/${relPath}`);
    }
  }

  const config = loadConfigRaw(lassoDir);
  const ide = config.ide && typeof config.ide === 'object'
    ? { claudeCode: !!config.ide.claudeCode, cursor: !!config.ide.cursor }
    : { claudeCode: true, cursor: true };

  if (ide.cursor) {
    const cursorSrcDir = path.join(__dirname, '..', '..', '.cursor', 'rules', 'lasso');
    const cursorTargetDir = path.join(projectRoot, '.cursor', 'rules', 'lasso');

    if (fs.existsSync(cursorSrcDir)) {
      const cursorFiles = fs.readdirSync(cursorSrcDir).filter(f => f.endsWith('.mdc'));
      if (cursorFiles.length > 0) {
        fs.mkdirSync(cursorTargetDir, { recursive: true });
        for (const file of cursorFiles) {
          const existed = fs.existsSync(path.join(cursorTargetDir, file));
          fs.copyFileSync(path.join(cursorSrcDir, file), path.join(cursorTargetDir, file));
          if (existed) {
            updated.push(`.cursor/rules/lasso/${file}`);
          } else {
            added.push(`.cursor/rules/lasso/${file}`);
          }
        }
      }
    }

    if (!ide.claudeCode) {
      const cursorCmdSrcDir = path.join(__dirname, '..', '..', '.cursor', 'commands');
      const cursorCmdTargetDir = path.join(projectRoot, '.cursor', 'commands');

      if (fs.existsSync(cursorCmdSrcDir)) {
        const cursorCmdFiles = fs.readdirSync(cursorCmdSrcDir).filter(f => f.startsWith('lasso-') && f.endsWith('.md'));
        if (cursorCmdFiles.length > 0) {
          fs.mkdirSync(cursorCmdTargetDir, { recursive: true });
          for (const file of cursorCmdFiles) {
            const dest = path.join(cursorCmdTargetDir, file);
            const existed = fs.existsSync(dest);
            fs.copyFileSync(path.join(cursorCmdSrcDir, file), dest);
            if (existed) {
              updated.push(`.cursor/commands/${file}`);
            } else {
              added.push(`.cursor/commands/${file}`);
            }
          }
        }
      }
    }

    if (mergeCursorSettings(projectRoot, lassoDir)) {
      updated.push('.vscode/settings.json (settings merged)');
    }

    const cursorHookSrcDir = path.join(__dirname, '..', '..', '.cursor', 'hooks', 'lasso');
    const cursorHookTargetDir = path.join(projectRoot, '.cursor', 'hooks', 'lasso');

    if (fs.existsSync(cursorHookSrcDir)) {
      const hookFiles = fs.readdirSync(cursorHookSrcDir).filter(f => f.endsWith('.js'));
      if (hookFiles.length > 0) {
        fs.mkdirSync(cursorHookTargetDir, { recursive: true });
        for (const file of hookFiles) {
          const existed = fs.existsSync(path.join(cursorHookTargetDir, file));
          fs.copyFileSync(path.join(cursorHookSrcDir, file), path.join(cursorHookTargetDir, file));
          if (existed) {
            updated.push(`.cursor/hooks/lasso/${file}`);
          } else {
            added.push(`.cursor/hooks/lasso/${file}`);
          }
        }
      }
    }

    if (mergeCursorHooks(projectRoot, lassoDir)) {
      updated.push('.cursor/hooks.json (hooks merged)');
    }
  }

  if (ide.claudeCode) {
    const claudeCmdSrcDir = path.join(__dirname, '..', '..', '.claude', 'commands');
    const claudeCmdTargetDir = path.join(projectRoot, '.claude', 'commands');

    if (fs.existsSync(claudeCmdSrcDir)) {
      const claudeCmdFiles = fs.readdirSync(claudeCmdSrcDir).filter(f => f.startsWith('lasso-') && f.endsWith('.md'));
      if (claudeCmdFiles.length > 0) {
        fs.mkdirSync(claudeCmdTargetDir, { recursive: true });
        for (const file of claudeCmdFiles) {
          const dest = path.join(claudeCmdTargetDir, file);
          const existed = fs.existsSync(dest);
          fs.copyFileSync(path.join(claudeCmdSrcDir, file), dest);
          if (existed) {
            updated.push(`.claude/commands/${file}`);
          } else {
            added.push(`.claude/commands/${file}`);
          }
        }
      }
    }

    const hookSrcDir = path.join(__dirname, '..', '..', '.claude', 'hooks');
    const hookTargetDir = path.join(projectRoot, '.claude', 'hooks');

    if (fs.existsSync(hookSrcDir)) {
      const hookFiles = fs.readdirSync(hookSrcDir).filter(f => f.endsWith('.js'));
      if (hookFiles.length > 0) {
        fs.mkdirSync(hookTargetDir, { recursive: true });
        for (const file of hookFiles) {
          const existed = fs.existsSync(path.join(hookTargetDir, file));
          fs.copyFileSync(path.join(hookSrcDir, file), path.join(hookTargetDir, file));
          if (existed) {
            updated.push(`.claude/hooks/${file}`);
          } else {
            added.push(`.claude/hooks/${file}`);
          }
        }
      }
    }

    if (mergeClaudePermissions(projectRoot, lassoDir)) {
      updated.push('.claude/settings.local.json (settings merged)');
    }

    const injectClaude = !ide.cursor || !claudeMdReferencesAgents(projectRoot);
    if (injectClaude) {
      injectClaudeMd(projectRoot);
      updated.push('CLAUDE.md (context block updated)');
    }
  }

  if (ide.cursor) {
    const agentsVariant = ide.claudeCode && claudeMdReferencesAgents(projectRoot) ? 'unified' : 'cursor-only';
    injectAgentsMd(projectRoot, { variant: agentsVariant });
    updated.push('AGENTS.md (context block updated)');
  }

  // Write VERSION file
  fs.writeFileSync(versionFile, newVersion + '\n', 'utf8');

  // Print summary
  const fromStr = currentVersion ? `v${currentVersion}` : 'unversioned';
  logger.success(`Upgraded from ${fromStr} to v${newVersion}`);
  logger.info('');

  if (updated.length > 0) {
    logger.info(`Updated ${updated.length} file${updated.length === 1 ? '' : 's'}:`);
    for (const f of updated) {
      logger.label('updated', f);
    }
  }

  if (added.length > 0) {
    logger.info(`Added ${added.length} new file${added.length === 1 ? '' : 's'}:`);
    for (const f of added) {
      logger.label('added', f);
    }
  }

  if (updated.length === 0 && added.length === 0) {
    logger.info('No infrastructure files changed.');
  }

  // Re-register merge driver (path may have changed after npm update)
  try {
    const { execFileSync } = require('child_process');
    execFileSync('git', ['rev-parse', '--git-dir'], {
      cwd: projectRoot, encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'],
    });
    const driverPath = path.join(__dirname, '..', 'merge', 'refs-merge-driver.js');
    const docHistoryDriverPath = path.join(__dirname, '..', 'merge', 'doc-history-merge-driver.js');
    const assertionsDriverPath = path.join(__dirname, '..', 'merge', 'assertions-merge-driver.js');
    const driverValue = (p) => 'node "' + p.replace(/"/g, '\\"') + '" %O %A %B';
    execFileSync('git', ['config', 'merge.lasso-refs.name', 'Lasso refs.json union merge'], {
      cwd: projectRoot, encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'],
    });
    execFileSync('git', ['config', 'merge.lasso-refs.driver', driverValue(driverPath)], {
      cwd: projectRoot, encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'],
    });
    execFileSync('git', ['config', 'merge.lasso-doc-history.name', 'Lasso doc-history.json union merge'], {
      cwd: projectRoot, encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'],
    });
    execFileSync('git', ['config', 'merge.lasso-doc-history.driver', driverValue(docHistoryDriverPath)], {
      cwd: projectRoot, encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'],
    });
    execFileSync('git', ['config', 'merge.lasso-assertions.name', 'Lasso assertions.json union merge'], {
      cwd: projectRoot, encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'],
    });
    execFileSync('git', ['config', 'merge.lasso-assertions.driver', driverValue(assertionsDriverPath)], {
      cwd: projectRoot, encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'],
    });
    logger.info('Custom merge driver re-registered for .lasso/refs.json');
    logger.info('Custom merge driver re-registered for .lasso/doc-history.json');
    logger.info('Custom merge driver re-registered for .lasso/assertions.json');
  } catch (_) {
    // Not a git repo or git not available — skip
  }

  logger.info('');
  logger.info('User data was not modified (refs.json, nuggets/, processes/, etc.).');
}

module.exports = { run };
