# Lasso Guide

Lasso is a document management system to corral your LLM context for code generation. It maintains interconnected documents in `.lasso/` that help LLMs and humans understand how code is used, what constraints apply, and how components relate to each other.

## Document Types

| Type | ID Format | Purpose |
|------|-----------|---------|
| **Nugget** | `n-XXXXXX` | A code component -- modules, services, patterns, data models, and architectural structures implemented in the codebase |
| **Process** | `p-XXXXXX` | A workflow -- how components interact, with flow diagrams |
| **Tool** | `t-XXXXXX` | An external service or API -- interface, examples, constraints |
| **Context** | `c-XXXXXX` | External constraints that shape the code but aren't implemented in it -- production infrastructure, compliance rules, business domain knowledge, deployment environment |

Documents form a connected web. Nuggets reference related contexts. Processes reference the nuggets and tools they use. Each document cross-references related documents by ID.

**Lasso IDs:** Doc IDs `[nptc]-...` or assertion IDs `a-...`; suffix = 6 chars from a-z0-9 (prefer a-z no o,l and 2-9). Examples: n-a7k2m3, a-k7m3x2.

## Initial configuration

When you run `lasso init`, you are guided through two decisions (unless you use non-interactive mode):

1. **Which IDE(s) will use Lasso** — Claude Code only, Cursor only, or both. Only the selected integrations are installed (e.g. `.cursor/rules/lasso/` and `.claude/commands/` (lasso-*.md)). Your choice is stored in `config.json` under `ide` so that `lasso upgrade` updates only those integrations.
2. **Enable full sync?** — No sync (default) or full sync. Full sync tracks code references in `refs.json`, enables `/lasso-update` and staleness tracking, and requires git. Your choice is stored in `config.json` as `mode: 'no-sync'` or `mode: 'full-sync'`.

How Lasso tells LLMs about code references is **derived from git and config at runtime** (no config): no git → refs may be stale; git present → refs valid as of last sync.

When both IDEs are selected, Lasso injects context into AGENTS.md and/or CLAUDE.md automatically: if CLAUDE.md exists and references AGENTS.md, the unified block goes into AGENTS.md only and CLAUDE.md is left unchanged; otherwise AGENTS.md gets a Cursor-only block and CLAUDE.md gets its own block.

To skip prompts and apply defaults (both IDEs), run `lasso init --defaults` or run `lasso init` with non-TTY stdin (e.g. in CI).

## Code References and Git

Lasso does not use a config setting for how it tells LLMs about code references. **Behavior is derived from git at runtime:**

| Git | Code references reliability |
|-----|----------------------------|
| No git | May be stale — do not rely on line numbers without verifying |
| Git present | Accurate as of last sync (see `## Workflow Mode` in MANIFEST.md) |

The `## Workflow Mode` section in `MANIFEST.md` is updated automatically when you run sync or rebuild.

To change optional settings (e.g. `llm`), edit `.lasso/config.json` directly — it is plain JSON.

## IDE Integration

During `lasso init` you choose which IDE(s) to support (Claude Code, Cursor, or both). Only the selected integrations are installed; `config.ide` in `config.json` records the choice for `lasso upgrade`.

### Claude Code

Claude Code integration provides three layers of automatic context:

1. **Session start**: The `lasso-notify` hook emits a compact orientation index (doc stats, keyword→doc-ID map, `lasso find` instructions) at the start of every session.
2. **File read**: The `lasso-context` PreToolUse hook injects compact summaries (~6 lines per doc) when Claude reads tracked files. Session deduplication ensures each doc is injected at most once per session.
3. **CLAUDE.md block**: A block in `CLAUDE.md` teaches Claude about auto-context and `lasso find`.

### Cursor

If Cursor is selected, `lasso init` installs three sets of files:

- **Rules** in `.cursor/rules/lasso/` — always-on `lasso-auto-context.mdc` and `lasso-session-start.mdc`
- **Slash commands** in `.cursor/commands/` (files `lasso-*.md`) — `/lasso-generate`, `/lasso-update`, `/lasso-scan`
- **Hooks** in `.cursor/hooks/lasso/` — registered in `.cursor/hooks.json`

### Cursor Hooks

When Cursor is selected, `lasso init` merges hook definitions from `.lasso/cursor-hooks.json` into `.cursor/hooks.json`. These hooks provide automatic context injection and background change detection:

| Hook | Event | What It Does |
|------|-------|--------------|
| `lasso-cursor-session.js` | sessionStart | Emits compact orientation index (doc stats, keyword→doc-ID map, `lasso find` instructions), auto-resolves completed plans and revisions, then injects pending plans, pending revisions, and status summary as `additional_context`. Spawns background change detection (doc + code edits + auto-resolution) with git diff capture for removal detection. |
| `lasso-cursor-prompt.js` | beforeSubmitPrompt | Spawns background change detection including auto-resolution of completed plans and revisions. Never blocks. Results surface at next session start. |

The `lasso-auto-context.mdc` rule (always-on) instructs the agent to use `lasso find --file <path>` when reading source files and use doc summaries as context. For deeper detail, the agent reads the full doc at the path shown in the output. This is a behavioral workaround — unlike Claude Code's `PreToolUse` hook, it is not guaranteed to fire on every file read.

**Known limitations vs Claude Code:**
- `beforeSubmitPrompt` cannot inject `additional_context`, so changes detected between prompts surface at the next session start, not inline
- No live statusline — status is a snapshot at session start (the "N pending updates" reflects the queue when the session started). Edits saved in Lasso Browse are recorded as human revisions and remain pending until you resolve them via /lasso-update.
- Auto-context on file read is behavioral guidance, not guaranteed injection

### Claude Code Hooks

When Claude Code is selected, `lasso init` merges hook definitions from `.lasso/claude-permissions.json` into `.claude/settings.local.json`. These hooks provide automatic context injection:

| Hook | Event | What It Does |
|------|-------|--------------|
| `lasso-context.js` | PreToolUse (Read/Edit) | Checks `refs.json` `byFile` for the file being accessed; injects compact doc summaries. Session deduplication prevents re-injection of already-surfaced docs. |
| `lasso-notify.js` | SessionStart / UserPromptSubmit | **On new session:** Resets session dedup tracking (`.session-{id}.json`), emits compact orientation index (doc stats, keyword→doc-ID map, `lasso find` instructions). **Phase 1:** Detects `.lasso/` doc files changed in git; captures git diff for each (truncated at 8000 chars) and records in `update-queue.json` with optional `diff` field for removal detection. **Phase 2:** Detects code files changed since last sync; records in `update-queue.json`. **Phase 3:** Auto-resolves completed plans and revisions (marks done, cleans state files). |
| `lasso-update-context.js` | SessionStart | Summarizes update queue; auto-resolves completed plans and revisions, then injects remaining pending plans (from `.lasso/plans/`) and revisions (from `.lasso/revisions/`) with lifecycle directives. Auto-resolution of completed plans and revisions also runs in this hook at session start. |
| `lasso-statusline.js` | StatusLine | Shows pending manual edits and/or stale doc count in Claude Code status bar |

The context hook means you do not need to manually look up Lasso documents when working on tracked files -- compact summaries are injected automatically when Claude Code reads or edits a file, with session deduplication to prevent redundant context consumption. Claude can read the full document on demand when it needs deeper detail.

The notify hook emits a compact orientation index at session start (teaching Claude about `lasso find` for deeper searches), then detects changes in both directions: doc-side edits with git diff capture for removal detection (for the plan workflow) and code-side changes (for the revision workflow). The statusline shows both indicators when applicable.

## LLM Configuration

IDE slash commands (generate, scan, update) use your **IDE’s built-in model** — no API keys or `config.json` LLM settings are required for normal use.

The `config.json` `llm` section is optional and reserved for future CLI or tool use. To change it, edit `.lasso/config.json` directly.

## Finding Relevant Documents

1. **Automatic injection** — In Claude Code, doc summaries inject automatically when you read tracked files. In Cursor, the auto-context rule triggers `lasso find --file` lookups. Draft documents are excluded from injection (see **Document Status**).
2. **Session-start index** — Both IDEs receive a compact keyword→doc-ID index at session start, with `lasso find` instructions.
3. **Use `lasso find`** — search by keyword, file path, cross-reference, or document section (CLI or IDE terminal):
   - `lasso find <query>` — keyword search
   - `lasso find --file <path>` — find docs covering a source file
   - `lasso find --related <id>` — trace cross-references
   - `lasso find --doc <id>` — focus on one document; add `--sections` to list section headers, or `--section "<name>"` to read a specific section
4. **Read full docs** — summaries include the path to the full document (e.g. `.lasso/nuggets/n-ab3f.md`)
5. **Fall back to MANIFEST.md** — full tables with version, status, and primary files when you need detail

Lasso ships a find-usage agent at `.lasso/agents/lasso-find-usage.md`. The injected CLAUDE.md and AGENTS.md blocks direct the agent to follow it for when and how to search (by file, topic, or related doc; caching; when to skip).

## Code References

Code references (file paths, line numbers, function names) are stored in `refs.json`, not in document markdown. Documents contain only semantic content.

- **Read `refs.json`** to find code locations for a nugget
- **Use the `byFile` index** to find which nuggets cover a file
- **Never edit `refs.json` manually** -- it is maintained by the sync engine

### Naming Convention

Function and type names in `refs.json` must be **bare identifiers** -- the name as it appears on the definition line in source code:

| Correct | Incorrect |
|---------|-----------|
| `validateToken` | `JWTService.validateToken` |
| `run` | `ScanCommand.run` |
| `TokenPayload` | `auth.TokenPayload` |

The sync engine uses word-boundary matching to locate these names in source files. Qualified `ClassName.method` names will not match definitions and will be reported as MISSING blockers. The system normalizes dotted names automatically when writing to refs.json, but agents should always use bare names to avoid ambiguity.

## Commands: IDE vs CLI

Lasso document generation, revision, planning, and full sync analysis are **IDE-driven**. You invoke them via slash commands in Claude Code or Cursor; the IDE’s own LLM does the work. The CLI keeps a smaller set of commands for setup, validation, and browsing.

### IDE commands (primary)

Use these from chat in **Claude Code** (`/lasso-…`) or **Cursor** (`/lasso-…`):

| Command | What it does |
|---------|----------------|
| **generate** | Document a component or topic: explore code, write nuggets/processes/tools/contexts, update refs, rebuild MANIFEST |
| **scan** | Broad codebase analysis; create 5–10 documents across areas (optionally scoped by focus) |
| **update** | Unified doc–code divergence: scan, group (remove/update-docs/plan-code/update-cascade), decide, execute, finalize. See [LASSO_UPDATE.md](../LASSO_UPDATE.md). |

After generate/scan/update, the agent rebuilds MANIFEST (update finalizes with `lasso sync --refs-only`). No external API keys are required — the IDE’s built-in model is used.

### CLI commands

These run in the terminal. Use them for setup, validation, search, and browsing. Run `lasso help` (or `lasso --help` / `lasso -h`) for the full list.

| Command | What it does |
|---------|--------------|
| `lasso init` | Scaffold `.lasso/` and guide through IDE selection (context in CLAUDE.md/AGENTS.md applied automatically). Use `--defaults` or non-TTY to apply defaults without prompting. Use `--reconfigure` when `.lasso/` exists to change IDE or context settings (add/remove Claude Code or Cursor). |
| `lasso browse` | Open the Lasso document browser in your web browser (used by LLMs or from the CLI). Use the UI to toggle **draft mode** per document (draft docs are excluded from context and MANIFEST). Use `--port <port>` to open on a custom port (default 8383). |
| `lasso status` | Show document counts and sync state. Use `--json` to get machine-readable output. |
| `lasso update` | Unified scan and queue for doc–code divergence. Use `--json` for IDE; after resolving, run `lasso sync --refs-only` to rebuild MANIFEST. See [LASSO_UPDATE.md](../LASSO_UPDATE.md). |
| `lasso check` | Pre-commit: which Lasso docs are affected by uncommitted source changes. Use `--json` for machine output. After commit, use `lasso update` or `/lasso-update`. |
| `lasso find` | Search for relevant documents (used by LLMs or from the browser or CLI). Use `<query>` to search by keyword or text (e.g. `lasso find auth`). Use `--file <path>` to find docs covering a specific file. Use `--related <id>` to find related documents (e.g. `n-a7k2gn`). Use `--doc <id>` with optional `--sections` or `--section "<name>"` for section-level access. Use `--json` for machine-readable output. |
| `lasso merge-check` | Post-merge validation of `.lasso/` files (document parsing, refs.json structure, duplicate IDs, cross-references). Use `--json` for machine output; use `--fix` to resolve duplicate IDs by renaming one duplicate and updating refs/history/MANIFEST. |
| `lasso pull` | Git pull + sync + merge-check in one step. Pass extra args to git pull (e.g. `lasso pull --rebase`). |
| `lasso git-at` | Manually set the last sync commit. Use `lasso git-at <commit>` to override the sync position so the next sync/update processes changes from that point forward. Accepts any git ref (short hash, branch name, `HEAD~5`, etc.). Single-repo only. |
| `lasso upgrade` | Safely update Lasso to the latest version. Preserves all user data (MANIFEST, nuggets, processes, etc.). |
| `lasso uninstall` | Remove Lasso from the current project (`.lasso/`, IDE integrations, context blocks). |
| `lasso help` | Show CLI usage and commands. |

**Global options:** `--dir <path>` — path to `.lasso/` directory (auto-detected by default). `--version` / `-v` — show version.

Other flags (e.g. `lasso update --force`, `--resolve-docs`, `--resolve-group`; `lasso upgrade --force`) are available; run `lasso help` for the full list.

### CLI commands used internally by LLMs

Some CLI commands (or flags) are invoked by the IDE slash commands and LLM workflows rather than by users directly. You do not need to run these yourself; use the corresponding IDE command instead.

| Command | Purpose |
|---------|---------|
| `lasso update` | Full scan + queue for divergence; use `--json` for the IDE `/lasso-update` command. |
| `lasso update --scan-only` | Refresh the update queue without re-grouping. |
| `lasso sync --refs-only` | Validate refs and auto-fix drift. Used to finalize after resolving update groups. |

For normal use, run **`/lasso-update`** in the IDE; it runs `lasso update --json`, presents groups, and guides resolution. Finalize with `lasso sync --refs-only` (the slash command does this automatically). 

## Git Integration

Lasso uses git as a read-only data source for change detection and code tracking. It never writes to or modifies your git history.

### What git enables

| Capability | Requires git |
|---|---|
| Detect which files changed since last sync | Yes |
| Track file renames across commits | Yes |
| Find functions that moved between files | Yes |
| Generate implementation plans from doc edits | No (no args: dirty only; use --force for all docs) |
| Gather code context for document generation | Yes (falls back to filesystem) |
| Validate code references against current files | No |

### Lasso git operations (read-only)

- `git diff --name-status -M` — detect renames and changes since last sync
- `git log -S <name>` — find commits where a function name was added or removed
- `git diff --name-only HEAD` — detect which .lasso/ files were edited
- `git ls-files` — get the list of tracked files for LLM context
- `git rev-parse HEAD` — record the sync commit for future change detection

### Shallow clones

If your repository is a shallow clone (`git clone --depth N`), function movement tracking (`git log -S`) may miss history. Run `git fetch --unshallow` to restore full history, or accept that MOVED status detection may be incomplete.

### Remote branches

Lasso operates entirely on local git state. It does not fetch from remotes or require network access. If you want Lasso to have awareness of remote branch state, run `git fetch` before using Lasso — but this is not required for any current capability.

### Multi-repo workspaces

Lasso detects multiple git repositories in subdirectories automatically during `lasso init`. Each repo is tracked separately in the MANIFEST Git Repositories table and gets its own sync commit stored in `refs.json`.

## Document Generation Pipeline

Document generation is done via **IDE slash commands** (generate and scan), not from the CLI. The IDE’s LLM acts as researcher, writer, reviewer, and linker in one session:

1. **Researcher** — Analyzes codebase, plans which documents to create, identifies cross-references  
2. **Writer** — Generates complete markdown documents from templates  
3. **Reviewer** — Verifies documents against actual source code, flags inaccuracies  
4. **Linker** — Creates or updates `refs.json` entries (file paths, functions, types) and cross-references  

The agent follows `.lasso/agents/lasso-documenter.md`, then rebuilds MANIFEST (and refs when in full sync). No external API keys are required — the IDE’s built-in model is used.

## Doc-First Workflow (update, plan-code groups)

Lasso supports a doc-first workflow: edit documents to describe desired changes, then run the unified update workflow to generate implementation plans.

1. Edit Lasso documents in your editor to describe the desired state.
2. The change detection hook detects the edits — `lasso-notify` in Claude Code, `lasso-cursor-prompt`/`lasso-cursor-session` in Cursor — and records them in `update-queue.json` along with the git diff of each change.
3. Run **`/lasso-update`**. Doc edits appear as **plan-code** groups. Accept those groups to generate step-by-step implementation plans. For content removals (from stored diffs), the workflow prompts: remove the corresponding code, keep it, or restore the removed content.
4. Plans are written to `.lasso/plans/` and can be fed to any LLM for implementation. Pending plans are auto-injected at session start.
5. After implementing a plan, **commit** the code — Lasso marks a plan complete only after the implementation is committed.
6. Plans are automatically resolved when Lasso detects the implementation is complete (e.g. during `lasso update`, at session start, or via background hooks).
7. After implementation, run **`/lasso-update`** again to resolve any update-docs or update-cascade groups and finalize.

## Code-First Workflow (update, update-docs groups)

When code changes make documents stale, Lasso detects this as part of the unified update workflow:

1. The change detection hook detects code files changed since the last sync that are referenced in `refs.json` — `lasso-notify` in Claude Code, `lasso-cursor-session`/`lasso-cursor-prompt` in Cursor.
2. Run **`/lasso-update`**. The scan finds **code-leads** divergence (stale docs); these appear as **update-docs** groups.
3. Resolve update-docs groups: the LLM (or you) updates each listed document to match current code. Cascade-review groups list downstream docs (processes, tools, contexts) that reference changed nuggets for human review.
4. Finalize with `lasso sync --refs-only` (the slash command runs this automatically). Pending plans and revisions are auto-resolved when Lasso detects the work is complete (during `lasso update`, at session start, or via background hooks).

## Upgrading

Run `lasso upgrade` to update infrastructure files (GUIDE.md, templates, agent specs, IDE rules/commands/hooks) to the latest installed version. User data (documents, refs.json, MANIFEST, config) is preserved. The upgrade also re-injects CLAUDE.md/AGENTS.md context blocks, merges Claude Code permissions, and merges Cursor hooks configuration.

## Document Status

Documents are tracked in the MANIFEST `Status` column with a defined workflow:

```
draft -> active -> pending-review -> active (after revision)
              -> conflict        -> active (after human resolution)
              -> deprecated      (manual, end-of-life)
```

- `draft` -- work-in-progress, excluded from dynamic context injection, update pipelines, and MANIFEST tables. Use draft mode to work on docs without affecting LLM behavior. Toggle via `lasso browse` API (`POST /api/toggle-draft`).
- `active` -- the default for new documents. Active docs are included in MANIFEST, context hooks, and update pipelines.
- `pending-review` -- needs review after code changes detected by sync
- `conflict` -- both code and document changed independently; requires human arbitration via /lasso-update (plan-code resolution) or manual Status edit
- `deprecated` -- no longer current, set manually when a component is removed

Status transitions:
- New documents created via templates start as `active`
- Any non-draft status can be toggled to `draft` via browse (excludes doc from all pipelines)
- `draft` → `active` via browse toggle (re-includes doc, triggers sync)
- Sync (code changed) → `active` becomes `pending-review`
- Sync (both code and doc changed) → becomes `conflict`
- After revising documents (e.g. via /lasso-update) → `pending-review` becomes `active`
- Resolving a plan-code group (via /lasso-update) or manual Status edit → `conflict` becomes `active`

## Key Files

| File | Purpose |
|------|---------|
| `MANIFEST.md` | Full document index with status, keywords, and cross-references |
| `refs.json` | Machine-maintained map of code references (file paths, line numbers, functions) |
| `doc-history.json` | Document version tracking -- authorship, timestamps, revision history |
| `config.json` | Workflow mode, IDE selection, hook configuration, optional LLM settings |
| `.lasso/.state/update-queue.json` | Single source of truth for pending divergence: doc-leads (human edits, optional `docDiff`), code-leads (stale from code changes), and groups from the update workflow |
| `.lasso/.state/.session-{id}.json` | Session deduplication — tracks which doc summaries were already injected (Claude Code only, reset at session start) |
| `GUIDE.md` | This file -- overview of the document system |
| `VERSION` | Installed lasso version (used by `lasso upgrade` for change detection) |