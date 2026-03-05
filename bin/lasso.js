#!/usr/bin/env node

'use strict';

const path = require('path');
const fs = require('fs');

const COMMANDS = {
  init: '../src/commands/init',
  uninstall: '../src/commands/uninstall',
  sync: '../src/commands/sync',
  update: '../src/commands/update',
  status: '../src/commands/status',
  check: '../src/commands/check',
  find: '../src/commands/find',
  browse: '../src/commands/browse',
  upgrade: '../src/commands/upgrade',
  'merge-check': '../src/commands/merge-check',
  pull: '../src/commands/pull',
  'git-at': '../src/commands/git-at',
  help: null,
};

// ── CLI Entry Point ─────────────────────────────────────────────────────

function main() {
  const args = process.argv.slice(2);
  const command = args[0];

  if (!command || command === 'help' || command === '--help' || command === '-h') {
    printHelp();
    process.exit(0);
  }

  if (command === '--version' || command === '-v') {
    const pkg = require('../package.json');
    console.log(`lasso v${pkg.version}`);
    process.exit(0);
  }

  if (!COMMANDS[command]) {
    console.error(`Unknown command: ${command}`);
    console.error(`Run "lasso help" for usage information.`);
    process.exit(1);
  }

  // Resolve .lasso/ directory
  const dirFlag = extractFlag(args, '--dir');
  const lassoDir = dirFlag ? path.resolve(dirFlag) : findLassoDir(process.cwd());

  // Pass remaining args (minus command and --dir) to the command
  const commandArgs = args.slice(1).filter((a, i, arr) => {
    if (a === '--dir') return false;
    if (i > 0 && arr[i - 1] === '--dir') return false;
    return true;
  });

  const cmd = require(COMMANDS[command]);
  cmd.run(lassoDir, commandArgs);
}

// ── Helpers ─────────────────────────────────────────────────────────────

/**
 * Walk up from cwd to find a .lasso/ directory.
 * Returns the path to .lasso/ or null if not found.
 */
function findLassoDir(startDir) {
  let dir = startDir;
  while (true) {
    const candidate = path.join(dir, '.lasso');
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      return candidate;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/**
 * Extract a flag value from args array: --flag value
 */
function extractFlag(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx >= args.length - 1) return null;
  return args[idx + 1];
}

function printHelp() {
  const pkg = require('../package.json');
  const help = `
lasso v${pkg.version} -- Context repository for codebases

Usage:
  lasso <command> [options]

Commands:
  init       Scaffold .lasso/ and guide through IDE selection (context in CLAUDE.md/AGENTS.md applied automatically)
               Sync mode (no sync vs full sync) is chosen during configuration
               Use --defaults or non-TTY to apply defaults without prompting
               Use --reconfigure when .lasso/ exists to change IDE or context settings (add/remove Claude Code or Cursor)
  browse     Open the Lasso document browser in your web browser, used by LLMs or from the CLI
               Use --port <port> to open on a custom port (default 8383)

  update     Unified scan + queue for doc-code divergence
               Use --json for machine-readable output (for /lasso-update slash command)
               Use --scan-only to refresh queue without grouping
               Use --force to treat all docs as potentially stale
               Use --resolve-docs <ids> --resolution <doc-updated|doc-removed|skipped> to clear queue after Phase 4
               Use --resolve-group <id> --resolution skipped to mark a group skipped
  status     Show document counts and sync state
               Use --json to get machine-readable output
  check      Pre-commit: which Lasso docs are affected by uncommitted source changes
               Use --json for machine-readable output. After commit, use "lasso update" instead.
  find       Search for relevant documents, used by LLMs or from the browser or CLI
               Use <query> to search by keyword or text (e.g. "auth")
               Use --file <path> to find docs covering a specific file
               Use --related <id> to find related documents (e.g. "n-a7k2m3")
               Use --doc <id> --sections to list available section headers
               Use --doc <id> --section "<name>" to read a specific section
               Use --json to get machine-readable output of related documents
  merge-check  Post-merge validation of .lasso/ files
               Checks document parsing, refs.json structure, duplicate IDs, cross-references
               Use --json for machine-readable output
               Use --fix to resolve duplicate IDs by renaming one duplicate and updating refs/history/MANIFEST
  git-at     Set the last sync commit to a specific git commit
               Next sync/update will process changes after this commit
  pull         Git pull + sync + merge-check in one step
               Passes extra args to git pull (e.g. lasso pull --rebase)
  upgrade    Safely updates Lasso to the latest version
               Use --force to copy infra files only (no migrations), even if already up to date
               Preserves all user data (MANIFEST, nuggets, processes, etc.)
  uninstall  Remove Lasso from the current project (.lasso/, IDE integrations, context blocks)
  help       Show this help message

Global Options:
  --dir <path>   Path to .lasso/ directory (auto-detected by default)
  --version, -v  Show version
`;
  console.log(help.trim());
}

main();
