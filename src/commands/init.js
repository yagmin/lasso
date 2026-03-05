'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execFileSync } = require('child_process');
const logger = require('../util/logger');
const { mergeClaudePermissions } = require('../util/claude-permissions');
const { mergeCursorSettings } = require('../util/cursor-settings');
const { mergeCursorHooks, removeCursorHookEntries } = require('../util/cursor-hooks');
const { injectClaudeMd, removeClaudeMdBlock, claudeMdReferencesAgents } = require('../util/claude-md');
const { injectAgentsMd, removeAgentsMdBlock } = require('../util/agents-md');
const { loadConfigRaw } = require('../util/config');
const refsJson = require('../sync/refs-json');
const assertionsJson = require('../sync/assertions-json');
const parseMarkdown = require('../sync/parse-markdown');

/**
 * lasso init -- Scaffold a .lasso/ directory and guide through initial configuration.
 *
 * Copies the template directory from the package into the target project.
 * Prompts for IDE(s) to support (Claude Code / Cursor).
 * Context blocks in AGENTS.md and/or CLAUDE.md are applied automatically based on IDE choice and whether CLAUDE.md references AGENTS.md.
 * Use --defaults or non-TTY to apply defaults without prompting.
 *
 * lasso init --reconfigure -- When .lasso/ already exists, re-run the same prompts
 * (or use --defaults to re-apply from current config) and re-apply IDE integrations,
 * removing integrations for any IDE you deselect.
 */

function run(lassoDir, args) {
  // Determine target directory
  const targetDir = lassoDir || path.join(process.cwd(), '.lasso');
  const projectRoot = path.dirname(targetDir);

  const isReconfigure = args.includes('--reconfigure');
  const argsWithoutReconfigure = args.filter(a => a !== '--reconfigure');

  if (fs.existsSync(targetDir) && !isReconfigure) {
    logger.warn(`.lasso/ already exists at ${targetDir}`);
    logger.info('Use "lasso status" to check the current state.');
    logger.info('To change IDE or context settings, run "lasso init --reconfigure".');
    process.exit(0);
  }

  if (fs.existsSync(targetDir) && isReconfigure) {
    runReconfigure(targetDir, projectRoot, argsWithoutReconfigure);
    return;
  }

  // Source template directory (shipped with the package)
  const templateDir = path.join(__dirname, '..', '..', 'lasso');

  if (!fs.existsSync(templateDir)) {
    logger.error('Template directory not found in package. Reinstall lasso.');
    process.exit(2);
  }

  // Copy template to target
  copyDirRecursive(templateDir, targetDir);

  // Write VERSION file so future upgrades can compare
  const pkg = require('../../package.json');
  fs.writeFileSync(path.join(targetDir, 'VERSION'), pkg.version + '\n', 'utf8');

  logger.success(`Initialized .lasso/ at ${targetDir}`);
  logger.info('');
  logger.label('GUIDE', path.join(targetDir, 'GUIDE.md'));
  logger.label('MANIFEST', path.join(targetDir, 'MANIFEST.md'));
  logger.label('refs.json', path.join(targetDir, 'refs.json'));
  logger.label('assertions.json', path.join(targetDir, 'assertions.json'));
  logger.label('doc-history.json', path.join(targetDir, 'doc-history.json'));
  logger.label('plans/', path.join(targetDir, 'plans'));

  // Git setup runs after config choice (in runInteractive / runWithDefaults)
  const gitVersion = checkGitInstalled();
  const gitInfo = detectGitRepos(projectRoot);

  const useDefaults = !process.stdin.isTTY || args.includes('--defaults');

  if (useDefaults) {
    runWithDefaults(targetDir, projectRoot, gitVersion, gitInfo, argsWithoutReconfigure, false);
  } else {
    runInteractive(targetDir, projectRoot, gitVersion, gitInfo, argsWithoutReconfigure);
  }
}

/**
 * Reconfigure existing .lasso/: re-run prompts (or --defaults) and re-apply/remove IDE integrations.
 */
function runReconfigure(targetDir, projectRoot, args) {
  const useDefaults = !process.stdin.isTTY || args.includes('--defaults');
  const gitVersion = checkGitInstalled();
  const gitInfo = detectGitRepos(projectRoot);
  const existing = loadConfigRaw(targetDir);
  const noSync = existing.mode === 'no-sync';

  logger.success(`Reconfiguring Lasso at ${targetDir}`);
  logger.info('');

  if (!noSync) {
    if (registerMergeDriver(projectRoot)) {
      logger.info('  Custom merge driver registered for .lasso/refs.json');
    }
    if (gitInfo.mode === 'multi-repo') {
      for (const repo of gitInfo.repos) {
        if (installPostMergeHook(path.join(projectRoot, repo.path), targetDir)) {
          logger.info(`  Post-merge git hook installed (${repo.prefix})`);
        }
      }
    } else if (gitInfo.mode === 'single-repo') {
      if (installPostMergeHook(projectRoot, targetDir)) {
        logger.info('  Post-merge git hook installed');
      }
    }
  } else {
    logger.info('  No-sync mode: code references and staleness are not tracked.');
  }

  if (useDefaults) {
    const ide = { claudeCode: true, cursor: true };
    applyConfigAndIntegrations(targetDir, projectRoot, ide, true, gitInfo, noSync);
    printNextSteps(targetDir, projectRoot, gitVersion, gitInfo, ide, noSync, 0);
  } else {
    runInteractiveReconfigure(targetDir, projectRoot, gitVersion, gitInfo, args);
  }
}

/**
 * Interactive prompts for reconfigure, with existing config as defaults.
 */
function runInteractiveReconfigure(targetDir, projectRoot, gitVersion, gitInfo, args) {
  const existing = loadConfigRaw(targetDir);
  const currentIde = existing.ide && typeof existing.ide === 'object'
    ? existing.ide
    : { claudeCode: true, cursor: true };
  const currentIdeNum = currentIde.claudeCode && currentIde.cursor ? 3 : currentIde.cursor ? 2 : 1;

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (question) => new Promise(resolve => {
    rl.question(question, answer => resolve((answer || '').trim()));
  });

  (async () => {
    try {
      logger.info('Which IDE(s) will use Lasso?');
      logger.info('  1) Claude Code   — slash commands + CLAUDE.md context');
      logger.info('  2) Cursor        — rules + slash commands');
      logger.info('  3) Both          — install integrations for both');
      const ideRaw = await ask(`  Choice [1/2/3] (default: ${currentIdeNum}): `);
      let claudeCode = currentIde.claudeCode;
      let cursor = currentIde.cursor;
      if (ideRaw === '1') { claudeCode = true; cursor = false; }
      else if (ideRaw === '2') { claudeCode = false; cursor = true; }
      else if (ideRaw === '3') { claudeCode = true; cursor = true; }
      const ide = { claudeCode, cursor };

      const currentFullSync = existing.mode !== 'no-sync';
      logger.info('');
      logger.info('Full sync mode: track code references and doc–code divergence.');
      logger.info('  Enables: /lasso-update (bidirectional generation: docs -> code, code -> docs), precise dynamic context, automated context maintenance');
      logger.info('  Requires: git integration, merge conflict resolution (requires process adherence)');
      logger.info('  Read the docs!');
      const prompt = currentFullSync ? '  Enable full sync? [Y/n]: ' : '  Enable full sync? [y/N]: ';
      const fullSyncRaw = await ask(prompt);
      const defaultVal = currentFullSync ? 'y' : 'n';
      const noSync = !/^y/i.test((fullSyncRaw || defaultVal).trim());

      rl.close();

      const wasNoSync = existing.mode === 'no-sync';
      const wasFullSync = existing.mode !== 'no-sync';
      applyGitSetup(targetDir, projectRoot, gitVersion, gitInfo, noSync);
      applyConfigAndIntegrations(targetDir, projectRoot, ide, true, gitInfo, noSync);
      if (wasFullSync && noSync) {
        runNoSyncCleanup(targetDir);
      }
      const prepResult = (wasNoSync && !noSync) ? runFullSyncPrep(targetDir, projectRoot) : { backfillPendingCount: 0 };
      printNextSteps(targetDir, projectRoot, gitVersion, gitInfo, ide, noSync, prepResult.backfillPendingCount);
    } catch (err) {
      rl.close();
      if (err.code !== 'ERR_USE_AFTER_CLOSE') throw err;
    }
  })();
}

/**
 * Apply default configuration (no prompts). Used when non-TTY or --defaults.
 */
function runWithDefaults(targetDir, projectRoot, gitVersion, gitInfo, args, isReconfigure = false) {
  const ide = { claudeCode: true, cursor: true };
  const noSync = isReconfigure
    ? (loadConfigRaw(targetDir).mode === 'no-sync')
    : true;
  if (!isReconfigure) {
    applyGitSetup(targetDir, projectRoot, gitVersion, gitInfo, noSync);
  }
  applyConfigAndIntegrations(targetDir, projectRoot, ide, isReconfigure, gitInfo, noSync);
  printNextSteps(targetDir, projectRoot, gitVersion, gitInfo, ide, noSync);
}

/**
 * Run interactive prompts for IDE selection and always-on context.
 */
function runInteractive(targetDir, projectRoot, gitVersion, gitInfo, args) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (question) => new Promise(resolve => {
    rl.question(question, answer => resolve((answer || '').trim()));
  });

  (async () => {
    try {
      logger.info('');
      logger.info('Which IDE(s) will use Lasso?');
      logger.info('  1) Claude Code   — slash commands + CLAUDE.md context');
      logger.info('  2) Cursor        — rules + slash commands');
      logger.info('  3) Both          — install integrations for both');
      const ideRaw = await ask('  Choice [1/2/3] (default: 3): ');
      let claudeCode = true;
      let cursor = true;
      if (ideRaw === '1') { claudeCode = true; cursor = false; }
      else if (ideRaw === '2') { claudeCode = false; cursor = true; }
      else if (ideRaw === '3') { claudeCode = true; cursor = true; }
      const ide = { claudeCode, cursor };

      logger.info('');
      logger.info('Full sync mode: track code references and doc–code divergence.');
      logger.info('  Enables: /lasso-update (bidirectional generation: docs -> code, code -> docs), precise dynamic context, automated context maintenance');
      logger.info('  Requires: git integration, merge conflict resolution (requires process adherence)');
      logger.info('  Read the docs!');
      const fullSyncRaw = await ask('  Enable full sync? [y/N]: ');
      const noSync = !/^y/i.test(fullSyncRaw || 'n');

      rl.close();

      applyGitSetup(targetDir, projectRoot, gitVersion, gitInfo, noSync);
      applyConfigAndIntegrations(targetDir, projectRoot, ide, false, gitInfo, noSync);
      printNextSteps(targetDir, projectRoot, gitVersion, gitInfo, ide, noSync);
    } catch (err) {
      rl.close();
      if (err.code !== 'ERR_USE_AFTER_CLOSE') throw err;
    }
  })();
}

/**
 * Remove project-level integration files and context blocks for IDEs that are disabled.
 * Only removes known Lasso-owned paths.
 */
function removeIntegrationsForDisabledIdes(projectRoot, ide) {
  if (!ide.cursor) {
    const cursorRulesDir = path.join(projectRoot, '.cursor', 'rules', 'lasso');
    if (fs.existsSync(cursorRulesDir)) {
      fs.rmSync(cursorRulesDir, { recursive: true });
      logger.info('');
      logger.info('Cursor rules removed.');
    }
    const cursorCmdDir = path.join(projectRoot, '.cursor', 'commands');
    let removedCursorCmds = false;
    const cursorCmdLassoDir = path.join(cursorCmdDir, 'lasso');
    if (fs.existsSync(cursorCmdLassoDir)) {
      fs.rmSync(cursorCmdLassoDir, { recursive: true });
      removedCursorCmds = true;
    }
    if (fs.existsSync(cursorCmdDir)) {
      const flat = fs.readdirSync(cursorCmdDir).filter(f => f.startsWith('lasso-') && f.endsWith('.md'));
      for (const file of flat) {
        fs.unlinkSync(path.join(cursorCmdDir, file));
        removedCursorCmds = true;
      }
    }
    if (removedCursorCmds) {
      logger.info('Cursor slash commands removed.');
    }
    const cursorHooksDir = path.join(projectRoot, '.cursor', 'hooks', 'lasso');
    if (fs.existsSync(cursorHooksDir)) {
      fs.rmSync(cursorHooksDir, { recursive: true });
      logger.info('Cursor hooks removed.');
    }
    if (removeCursorHookEntries(projectRoot)) {
      logger.info('Cursor hooks.json entries removed.');
    }
    if (removeAgentsMdBlock(projectRoot)) {
      logger.info('AGENTS.md Lasso block removed.');
    }
  }
  if (!ide.claudeCode) {
    const claudeCmdDir = path.join(projectRoot, '.claude', 'commands');
    let removedClaudeCmds = false;
    const claudeCmdLassoDir = path.join(claudeCmdDir, 'lasso');
    if (fs.existsSync(claudeCmdLassoDir)) {
      fs.rmSync(claudeCmdLassoDir, { recursive: true });
      removedClaudeCmds = true;
    }
    if (fs.existsSync(claudeCmdDir)) {
      const flat = fs.readdirSync(claudeCmdDir).filter(f => f.startsWith('lasso-') && f.endsWith('.md'));
      for (const file of flat) {
        fs.unlinkSync(path.join(claudeCmdDir, file));
        removedClaudeCmds = true;
      }
    }
    if (removedClaudeCmds) {
      logger.info('');
      logger.info('Claude Code slash commands removed.');
    }
    const hookPath = path.join(projectRoot, '.claude', 'hooks', 'lasso-context.js');
    if (fs.existsSync(hookPath)) {
      fs.unlinkSync(hookPath);
      logger.info('Claude Code hook removed.');
    }
    if (removeClaudeMdBlock(projectRoot)) {
      logger.info('CLAUDE.md Lasso block removed.');
    }
  }
}

/**
 * Write config.json (when reconfigure, merge with existing to preserve IDE selection and git config).
 * Always sets mode to 'no-sync' or 'full-sync'. When noSync is true, does not write gitRepos.
 */
function writeConfig(targetDir, ide, isReconfigure, gitInfo, noSync = false) {
  const _ide = ide || { claudeCode: true, cursor: true };
  let config;
  if (isReconfigure) {
    config = loadConfigRaw(targetDir);
    config.ide = _ide;
    if (config.claudeCode !== undefined) delete config.claudeCode;
  } else {
    config = { ide: _ide };
  }
  if (noSync) {
    config.mode = 'no-sync';
    if (isReconfigure && config.gitRepos !== undefined) delete config.gitRepos;
  } else {
    config.mode = 'full-sync';
  }
  if (gitInfo && !noSync) {
    config.gitRepos = {
      mode: gitInfo.mode,
      repos: gitInfo.repos.map(r => ({
        prefix: r.prefix,
        path: r.path,
      })),
    };
  }
  const configPath = path.join(targetDir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', 'utf8');
  logger.label('config.json', configPath);
}

/**
 * Write config.json and copy only the selected IDE integrations.
 * When both IDEs: if CLAUDE.md exists and references AGENTS.md, inject unified block into AGENTS.md only;
 * otherwise inject Cursor-only block into AGENTS.md and inject CLAUDE.md.
 * When isReconfigure is true, removes integration files for any IDE not selected.
 */
function applyConfigAndIntegrations(targetDir, projectRoot, ide, isReconfigure = false, gitInfo, noSync = false) {
  writeConfig(targetDir, ide, isReconfigure, gitInfo, noSync);

  if (isReconfigure) {
    removeIntegrationsForDisabledIdes(projectRoot, ide);
  }

  if (ide.cursor) {
    const cursorSrcDir = path.join(__dirname, '..', '..', '.cursor', 'rules', 'lasso');
    const cursorTargetDir = path.join(projectRoot, '.cursor', 'rules', 'lasso');
    if (fs.existsSync(cursorSrcDir)) {
      copyDirRecursive(cursorSrcDir, cursorTargetDir);
      logger.info('');
      logger.success('Cursor rules installed (context when .lasso/ is active):');
      const cursorRuleFiles = fs.readdirSync(cursorTargetDir).filter(f => f.endsWith('.mdc'));
      for (const file of cursorRuleFiles) {
        logger.label(file.replace(/\.mdc$/, ''), path.join(cursorTargetDir, file));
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
            fs.copyFileSync(path.join(cursorCmdSrcDir, file), path.join(cursorCmdTargetDir, file));
          }
          logger.success('Cursor slash commands installed:');
          for (const file of cursorCmdFiles) {
            const slashName = '/' + path.basename(file, '.md');
            logger.label(slashName, path.join(cursorCmdTargetDir, file));
          }
        }
      }
    }

    if (mergeCursorSettings(projectRoot, targetDir)) {
      logger.success('Cursor settings merged:');
      logger.label('settings', path.join(projectRoot, '.vscode', 'settings.json'));
      logger.info('  (Source: .lasso/cursor-settings.json — allows AI to edit .lasso/ without prompting)');
    }

    const cursorHookSrcDir = path.join(__dirname, '..', '..', '.cursor', 'hooks', 'lasso');
    const cursorHookTargetDir = path.join(projectRoot, '.cursor', 'hooks', 'lasso');
    if (fs.existsSync(cursorHookSrcDir)) {
      const hookFiles = fs.readdirSync(cursorHookSrcDir).filter(f => f.endsWith('.js'));
      if (hookFiles.length > 0) {
        fs.mkdirSync(cursorHookTargetDir, { recursive: true });
        for (const file of hookFiles) {
          fs.copyFileSync(path.join(cursorHookSrcDir, file), path.join(cursorHookTargetDir, file));
        }
        logger.success('Cursor hooks installed:');
        logger.label('hooks', path.join(cursorHookTargetDir, '*.js'));
      }
    }

    if (mergeCursorHooks(projectRoot, targetDir)) {
      logger.success('Cursor hooks config merged:');
      logger.label('hooks.json', path.join(projectRoot, '.cursor', 'hooks.json'));
      logger.info('  (Source: .lasso/cursor-hooks.json — sessionStart + beforeSubmitPrompt hooks)');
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
          fs.copyFileSync(path.join(claudeCmdSrcDir, file), path.join(claudeCmdTargetDir, file));
        }
        logger.info('');
        logger.success('Claude Code integration installed:');
        for (const file of claudeCmdFiles) {
          logger.label(path.basename(file, '.md'), path.join(claudeCmdTargetDir, file));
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
          fs.copyFileSync(path.join(hookSrcDir, file), path.join(hookTargetDir, file));
        }
        logger.label('hooks', path.join(hookTargetDir, '*.js'));
      }
    }

    if (mergeClaudePermissions(projectRoot, targetDir)) {
      logger.info('');
      logger.success('Claude Code settings merged:');
      logger.label('settings', path.join(projectRoot, '.claude', 'settings.local.json'));
      logger.info('  (Source: .lasso/claude-permissions.json — remove entries to uninstall)');
    }

    const injectClaude = !ide.cursor || !claudeMdReferencesAgents(projectRoot);
    if (injectClaude) {
      injectClaudeMd(projectRoot);
      logger.info('');
      logger.success('CLAUDE.md context block injected:');
      logger.label('CLAUDE.md', path.join(projectRoot, 'CLAUDE.md'));
      logger.info('  Claude Code will receive Lasso context automatically at session start.');
    }
  }

  if (ide.cursor) {
    const agentsVariant = ide.claudeCode && claudeMdReferencesAgents(projectRoot) ? 'unified' : 'cursor-only';
    injectAgentsMd(projectRoot, { variant: agentsVariant });
    logger.info('');
    logger.success('AGENTS.md context block injected:');
    logger.label('AGENTS.md', path.join(projectRoot, 'AGENTS.md'));
    logger.info('  Cursor will receive Lasso context automatically at session start.');
  }
}

/**
 * When reconfigure transitions full-sync → no-sync: remove full-sync–specific state
 * (e.g. backfill-pending.json) so no-sync mode is consistent and no stale artifacts remain.
 */
function runNoSyncCleanup(targetDir) {
  const stateDir = path.join(targetDir, '.state');
  const backfillPath = path.join(stateDir, 'backfill-pending.json');
  if (fs.existsSync(backfillPath)) {
    fs.unlinkSync(backfillPath);
    logger.info('  Cleaned full-sync state (backfill-pending removed).');
  }
}

/**
 * When reconfigure transitions no-sync → full-sync: ensure refs.json and assertions.json
 * exist, run one full sync pass (refs-only style), and if nuggets exist with no refs write
 * .lasso/.state/backfill-pending.json so the next /lasso-update run performs Phase 0 backfill.
 * Returns { backfillPendingCount } (number of doc IDs written to backfill-pending, or 0).
 */
function runFullSyncPrep(targetDir, projectRoot) {
  const refsPath = path.join(targetDir, 'refs.json');
  if (!fs.existsSync(refsPath)) {
    refsJson.save(targetDir, refsJson.createEmpty());
  }
  const assertionsPath = path.join(targetDir, 'assertions.json');
  if (!fs.existsSync(assertionsPath)) {
    assertionsJson.save(targetDir, assertionsJson.createEmpty());
  }

  const syncCmd = require('./sync');
  const result = syncCmd.runFull(targetDir, projectRoot, true);
  if (result.status === 'error') {
    logger.warn(`Full sync prep: ${result.message}`);
    return { backfillPendingCount: 0 };
  }

  const refsData = refsJson.load(targetDir);
  const allDocs = parseMarkdown.discoverAllDocFiles(targetDir);
  const needBackfill = allDocs.nuggets
    .map(p => path.basename(p, '.md'))
    .filter(id => !refsData.refs[id]);

  if (needBackfill.length > 0) {
    const stateDir = path.join(targetDir, '.state');
    fs.mkdirSync(stateDir, { recursive: true });
    const backfillPath = path.join(stateDir, 'backfill-pending.json');
    fs.writeFileSync(backfillPath, JSON.stringify({ docIds: needBackfill }, null, 2) + '\n', 'utf8');
    return { backfillPendingCount: needBackfill.length };
  }
  return { backfillPendingCount: 0 };
}

/**
 * Print next steps and IDE-specific hints. Only mention IDEs that were selected.
 */
function printNextSteps(targetDir, projectRoot, gitVersion, gitInfo, ide, noSync = false, backfillPendingCount = 0) {
  logger.info('');
  logger.info('Next steps:');
  logger.info('  1. Review GUIDE.md to understand document types and git integration');
  if (noSync) {
    logger.info('  2. Use lasso find <query> to search docs; lasso find --related <id> for cross-refs');
    logger.info('  3. Use /lasso-generate to create documents (no code sync or staleness tracking)');
  } else {
    logger.info('  2. Use /lasso-generate to create documents');
    logger.info('  3. Use /lasso-update after code or doc changes');
    logger.info('  4. Commit .lasso/ alongside your source code');
  }
  if (!noSync && backfillPendingCount > 0) {
    logger.info('');
    logger.info(`  You have ${backfillPendingCount} nugget(s) without code references. The next time you run /lasso-update, it will backfill refs and assertions for them first, then continue as usual.`);
  }
  logger.info('');

  if (!noSync) {
    printGitRefsInfo(gitVersion, gitInfo);
  }

  if (ide.claudeCode) {
    logger.info('In Claude Code:');
    logger.info('  /lasso-generate <topic>   Create documents for a feature or component');
    if (!noSync) {
      logger.info('  /lasso-update     Scan doc-code divergence, group, resolve');
    }
    logger.info('  /lasso-scan       Broad analysis of undocumented code');
    logger.info('');
  }

  if (ide.cursor) {
    logger.info('In Cursor:');
    logger.info('  /lasso-generate <topic>   Create documents for a feature or component');
    if (!noSync) {
      logger.info('  /lasso-update     Scan doc-code divergence, group, resolve');
    }
    logger.info('  /lasso-scan       Broad analysis of undocumented code');
    logger.info('  AGENTS.md includes Lasso context so it is loaded at session start.');
    logger.info('');
  }

  logger.info('From the CLI, run `lasso browse` to open the Lasso document browser.');


  if (!noSync) {
    logger.info('Note: /lasso-generate and /lasso-update require git for full functionality.');
    logger.info('See .lasso/GUIDE.md section "Git Integration" for details.');
  }
}

// ── Merge Driver Registration ───────────────────────────────────────────

/**
 * Register the custom git merge driver for .lasso/refs.json.
 * Sets merge.lasso-refs.name and merge.lasso-refs.driver in local git config.
 * No-op if not in a git repo.
 */
function registerMergeDriver(projectRoot) {
  try {
    execFileSync('git', ['rev-parse', '--git-dir'], {
      cwd: projectRoot,
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (_) {
    // Not a git repo — skip
    return false;
  }

  const driverPath = path.join(__dirname, '..', 'merge', 'refs-merge-driver.js');
  const docHistoryDriverPath = path.join(__dirname, '..', 'merge', 'doc-history-merge-driver.js');
  const assertionsDriverPath = path.join(__dirname, '..', 'merge', 'assertions-merge-driver.js');
  const driverValue = (p) => 'node "' + p.replace(/"/g, '\\"') + '" %O %A %B';
  try {
    execFileSync('git', ['config', 'merge.lasso-refs.name', 'Lasso refs.json union merge'], {
      cwd: projectRoot,
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    execFileSync('git', ['config', 'merge.lasso-refs.driver', driverValue(driverPath)], {
      cwd: projectRoot,
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    execFileSync('git', ['config', 'merge.lasso-doc-history.name', 'Lasso doc-history.json union merge'], {
      cwd: projectRoot,
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    execFileSync('git', ['config', 'merge.lasso-doc-history.driver', driverValue(docHistoryDriverPath)], {
      cwd: projectRoot,
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    execFileSync('git', ['config', 'merge.lasso-assertions.name', 'Lasso assertions.json union merge'], {
      cwd: projectRoot,
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    execFileSync('git', ['config', 'merge.lasso-assertions.driver', driverValue(assertionsDriverPath)], {
      cwd: projectRoot,
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return true;
  } catch (_) {
    return false;
  }
}

// ── Post-merge Git Hook ─────────────────────────────────────────────────

/**
 * Install a post-merge git hook that runs `lasso sync --refs-only` after
 * every `git pull`/`git merge`. Uses a `# lasso-managed` sentinel to
 * distinguish Lasso-owned hooks from user-created ones.
 *
 * @param {string} repoRoot - Root of the git repository
 * @param {string} lassoDir - Path to the .lasso/ directory
 * @returns {boolean} true if hook was installed/updated
 */
function installPostMergeHook(repoRoot, lassoDir) {
  let gitDir;
  try {
    gitDir = execFileSync('git', ['rev-parse', '--git-dir'], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch (_) {
    return false;
  }

  // Resolve to absolute path
  if (!path.isAbsolute(gitDir)) {
    gitDir = path.join(repoRoot, gitDir);
  }

  const hooksDir = path.join(gitDir, 'hooks');
  const hookPath = path.join(hooksDir, 'post-merge');

  // Check for existing hook
  if (fs.existsSync(hookPath)) {
    let existing;
    try {
      existing = fs.readFileSync(hookPath, 'utf8');
    } catch (_) {
      return false;
    }
    if (!existing.includes('# lasso-managed')) {
      logger.warn('  Custom post-merge hook exists — skipping installation.');
      logger.info('  To auto-sync after merges, add to your hook:');
      logger.info(`    lasso sync --refs-only --dir "${lassoDir}" 2>/dev/null || true`);
      return false;
    }
  }

  // Write the hook
  fs.mkdirSync(hooksDir, { recursive: true });
  const hookContent = [
    '#!/bin/sh',
    '# lasso-managed — installed by lasso init',
    '# Auto-sync refs after merge to prevent line-number drift',
    `lasso sync --refs-only --dir "${lassoDir}" 2>/dev/null || true`,
    '',
  ].join('\n');
  fs.writeFileSync(hookPath, hookContent, 'utf8');
  fs.chmodSync(hookPath, 0o755);
  return true;
}

// ── Git Capability Assessment ───────────────────────────────────────────

/**
 * Check if git is installed and return the version string, or null.
 */
function checkGitInstalled() {
  try {
    return execFileSync('git', ['--version'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim().replace('git version ', '');
  } catch (e) {
    return null;
  }
}

/**
 * Check if a directory is a shallow git clone.
 */
function checkShallowClone(dir) {
  const result = git(['rev-parse', '--is-shallow-repository'], dir);
  return result === 'true';
}

/**
 * Report git capability status to the user.
 * When noSync is true, prints a short no sync message and returns.
 */
function reportGitCapabilities(gitVersion, gitInfo, projectRoot, noSync = false) {
  logger.info('');

  if (noSync) {
    logger.info('  Mode: no sync (code references and staleness are not tracked).');
    logger.info('  Use "lasso find <query>" and "lasso find --related <id>" to search docs.');
    return;
  }

  if (!gitVersion) {
    logger.warn('[!] Git not found on PATH.');
    logger.info('');
    logger.info('  Lasso requires git for most capabilities:');
    logger.info('    sync              ✗  cannot detect changed files (use --force to bypass)');
    logger.info('    rename detection  ✗  cannot track renamed files');
    logger.info('    move detection    ✗  cannot track function movement');
    logger.info('');
    logger.info('  Install git and re-run "lasso init" to enable these features.');
    logger.info('  See INSTALL.md for setup instructions.');
    return;
  }

  logger.info(`  Git detected: v${gitVersion}`);

  if (gitInfo.mode === 'no-git') {
    logger.info('');
    logger.warn('  [!] No git repository detected.');
    logger.info('');
    logger.info('  Without a git repository:');
    logger.info('    sync              ✗  cannot detect changed files (use --force to bypass)');
    logger.info('    rename detection  ✗  cannot track renamed files');
    logger.info('    move detection    ✗  cannot track function movement');
    logger.info('');
    logger.info('  Run "git init" and re-run "lasso init" to enable these features.');
    return;
  }

  const modeLabel = gitInfo.mode === 'single-repo'
    ? 'single-repo (project root)'
    : `multi-repo (${gitInfo.repos.length} repositories)`;
  logger.info(`  Repository:   ${modeLabel}`);

  // Check for shallow clones
  const shallowRepos = [];
  for (const repo of gitInfo.repos) {
    const repoPath = path.join(projectRoot, repo.path);
    if (checkShallowClone(repoPath)) {
      shallowRepos.push(repo.prefix || '(root)');
    }
  }

  if (shallowRepos.length > 0) {
    logger.info('');
    logger.warn(`  Shallow clone detected: ${shallowRepos.join(', ')}`);
    logger.info('  Function movement tracking (git log -S) may be incomplete.');
    logger.info('  Consider running: git fetch --unshallow');
  }

  logger.info('');
  logger.info('  Available capabilities:');
  logger.info('    sync              ✓  validate refs, detect stale docs, apply status transitions');
    logger.info('    /lasso-update     ✓  full divergence scan and resolution (Claude Code)');
  logger.info('    rename detection  ✓  track renamed files across syncs');
  logger.info('    move detection    ✓  track function movement via git log');
  logger.info('');
  logger.info('  (All capabilities available — git is fully configured)');
}

// ── Git Repository Detection ────────────────────────────────────────────

/**
 * Run a git command (array args, no shell) and return trimmed stdout, or null on failure.
 */
function git(args, cwd) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      timeout: 10000,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch (e) {
    return null;
  }
}

/**
 * Resolve a path to its real filesystem path (resolving symlinks).
 * Falls back to path.resolve if realpathSync fails.
 */
function realpath(dir) {
  try {
    return fs.realpathSync(dir);
  } catch (e) {
    return path.resolve(dir);
  }
}

/**
 * Check if a directory is the root of a git repository.
 * Uses realpathSync for comparison since git resolves symlinks.
 */
function isGitRepoRoot(dir) {
  const toplevel = git(['rev-parse', '--show-toplevel'], dir);
  if (!toplevel) return false;
  return realpath(toplevel) === realpath(dir);
}

/**
 * Check if a directory has a .git directory (quick filesystem check).
 */
function hasGitDir(dir) {
  try {
    return fs.existsSync(path.join(dir, '.git'));
  } catch (e) {
    return false;
  }
}

/**
 * Get the current HEAD commit hash for a repo.
 */
function getHead(dir) {
  return git(['rev-parse', 'HEAD'], dir);
}

/**
 * Detect git repositories relative to the project root.
 *
 * Strategy:
 *   1. If project root itself is a git repo root → single-repo
 *   2. Scan immediate subdirectories for .git dirs → multi-repo (if any found)
 *   3. If project root is inside a parent git repo → single-repo (parent)
 *   4. No git found → no-git
 *
 * Sub-repo scan (2) runs before the parent-repo check (3) so that a workspace
 * containing multiple repos isn't misidentified as a single parent repo.
 *
 * Returns { mode, repos } where repos is an array of { prefix, path, head }.
 */
function detectGitRepos(projectRoot) {
  // Case 1: Project root is a git repo root
  if (isGitRepoRoot(projectRoot)) {
    return {
      mode: 'single-repo',
      repos: [{
        prefix: '',
        path: '.',
        head: getHead(projectRoot),
      }],
    };
  }

  // Case 2: Scan immediate subdirectories for git repos
  const subRepos = scanSubdirRepos(projectRoot);
  if (subRepos.length > 0) {
    return { mode: 'multi-repo', repos: subRepos };
  }

  // Case 3: Project root is inside a parent git repo
  const toplevel = git(['rev-parse', '--show-toplevel'], projectRoot);
  if (toplevel) {
    const relPath = path.relative(projectRoot, realpath(toplevel)) || '.';
    return {
      mode: 'single-repo',
      repos: [{
        prefix: '',
        path: relPath,
        head: getHead(projectRoot),
      }],
    };
  }

  return { mode: 'no-git', repos: [] };
}

/**
 * Scan immediate subdirectories of projectRoot for git repos.
 * Returns array of { prefix, path, head } for each discovered repo.
 */
function scanSubdirRepos(projectRoot) {
  const subRepos = [];
  let entries;
  try {
    entries = fs.readdirSync(projectRoot, { withFileTypes: true });
  } catch (e) {
    return subRepos;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.')) continue;

    const subDir = path.join(projectRoot, entry.name);

    if (hasGitDir(subDir) && isGitRepoRoot(subDir)) {
      subRepos.push({
        prefix: entry.name,
        path: entry.name,
        head: getHead(subDir),
      });
    }
  }

  return subRepos;
}

/**
 * Populate the Git Repositories section of MANIFEST.md with detected repos.
 */
function populateManifestGitRepos(lassoDir, gitInfo) {
  const manifestPath = path.join(lassoDir, 'MANIFEST.md');
  if (!fs.existsSync(manifestPath)) return;

  let content = fs.readFileSync(manifestPath, 'utf8');

  // Build the new table rows
  const rows = [];
  if (gitInfo.mode === 'single-repo') {
    rows.push(`| (root) | . | none |`);
  } else {
    for (const repo of gitInfo.repos) {
      rows.push(`| ${repo.prefix} | ${repo.path} | none |`);
    }
  }

  // Replace the placeholder row in the Git Repositories table
  const oldTable = '| - | *No repositories defined* | - |';
  if (content.includes(oldTable)) {
    content = content.replace(oldTable, rows.join('\n'));
  }

  fs.writeFileSync(manifestPath, content, 'utf8');
}

/**
 * Run git-related setup (MANIFEST repos, report, merge driver, post-merge hooks)
 * based on sync mode. Call after sync mode is known (from config prompt or defaults).
 */
function applyGitSetup(targetDir, projectRoot, gitVersion, gitInfo, noSync) {
  if (!noSync && gitInfo.repos.length > 0) {
    populateManifestGitRepos(targetDir, gitInfo);
  }
  reportGitCapabilities(gitVersion, gitInfo, projectRoot, noSync);
  if (!noSync) {
    if (registerMergeDriver(projectRoot)) {
      logger.info('  Custom merge driver registered for .lasso/refs.json');
    }
    if (gitInfo.mode === 'multi-repo') {
      for (const repo of gitInfo.repos) {
        if (installPostMergeHook(path.join(projectRoot, repo.path), targetDir)) {
          logger.info(`  Post-merge git hook installed (${repo.prefix})`);
        }
      }
    } else if (gitInfo.mode === 'single-repo') {
      if (installPostMergeHook(projectRoot, targetDir)) {
        logger.info('  Post-merge git hook installed');
      }
    }
  } else {
    logger.info('  No-sync mode: code references and staleness are not tracked.');
  }
}

// ── Config Initialization ───────────────────────────────────────────────

/**
 * Print code-refs messaging as part of next-steps output (derived from git only).
 */
function printGitRefsInfo(gitVersion, gitInfo) {
  const hasGit = gitVersion && gitInfo.mode !== 'no-git';
  if (!hasGit) {
    logger.warn('No git detected');
    logger.info('  Code references in documents may become stale as code changes.');
    logger.info('  LLMs using Lasso docs will be told refs may not be current.');
    logger.info('');
    logger.info('  If you add git later, refs will be communicated as valid after each sync.');
    logger.info('');
  } else {
    logger.info('Git detected — code references will be valid as of last sync.');
    logger.info('  Use /lasso-update after code changes to keep refs current.');
    logger.info('');
  }
}

// ── File Utilities ──────────────────────────────────────────────────────

/**
 * Recursively copy a directory.
 */
function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });

  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

module.exports = { run };
