# Get Started with Lasso

## Prerequisites

- **Node.js** >= 16.7.0 (check with `node -v`)
- **Git** >= 2.0 *(required for full sync mode only)* (check with `git --version`)

Lasso has two installation modes:

- **No-sync mode** (default, `lasso init`): Document generation, browsing, keyword search, intent ranking, and dynamic context injection. No git required.
- **Full-sync mode** (choose during `lasso init`): Everything in no sync, plus code references in `refs.json`, staleness tracking, `lasso update` / `/lasso-update`, and background change detection. Requires git for divergence scanning, rename/move auto-fix, and incremental change detection.

## Install Lasso

```bash
npm install -g lasso-llm
```

## Initializing a Project

Once installed, initialize Lasso in any project:

```bash
cd /your/project
lasso init
```

This creates a `.lasso/` directory with the document structure and configuration files.

### Multi-repo support

Lasso supports context documentation that crosses multiple repos. Initialize Lasso from a parent directory and all subdirectory repos will be found and added to Lasso. "Full sync" and git integration continue to work, but Lasso docs will no longer be included in the codebase and would need to be tracked as an independent repo.

This approach can also be used for single repos to keep Lasso docs outside of your codebase, if desired.

## Changing configuration after install

To change which IDE(s) use Lasso (Claude Code, Cursor, or both), run:

```bash
lasso init --reconfigure
```

## Claude Code Integration

Claude Code is configured when you run `lasso init` and choose Claude Code. Init copies slash commands (files `lasso-*.md`) to `.claude/commands/`, installs hooks, and injects a context block into `CLAUDE.md` or `AGENTS.md` if your `CLAUDE.md` references one. No separate step is needed.

See [USAGE.md](USAGE.md) for the full workflow guide.

## Cursor Integration

Cursor is configured when you run `lasso init` and choose Cursor. Init copies slash commands (`/lasso-*`), hooks, rules in your `.cursor` directory, and injects a context block into `AGENTS.md`. If you also install Lasso for Claude Code, the slash commands will be shared with `.claude/commands` instead.

See [USAGE.md](USAGE.md) for the full workflow guide.

## Uninstall from a Project

**From a project:** Run from the project root to remove Lasso from that codebase:

```bash
lasso uninstall
```

This removes the `.lasso/` directory, Cursor and Claude Code integrations (rules, slash commands, hooks), merged settings (e.g. `.vscode/settings.json`, `.claude/settings.local.json`), and context blocks in `CLAUDE.md` and `AGENTS.md`. Safe to run even if some artifacts have already been removed. If there is no `.lasso/` directory, the command exits successfully without error.

Do this before uninstalling Lasso globally via npx/npm.