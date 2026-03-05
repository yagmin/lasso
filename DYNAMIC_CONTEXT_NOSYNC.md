# Dynamic Context Injection (No-Sync Mode)

How Lasso loads documentation into Claude Code and Cursor sessions when running in **no sync mode** (the default).

No-sync mode provides keyword-based documentation discovery and intent-ranked context injection without code reference tracking, staleness detection, or background change detection. This is the mode most new users encounter first.

---

## Architecture Overview

Lasso uses **hooks** to inject documentation context into IDE sessions automatically. The two IDEs have different capabilities, so the approach differs:

| | Claude Code | Cursor |
|---|---|---|
| **Session orientation** | SessionStart hook emits compact index | sessionStart hook emits compact index |
| **Intent ranking** | First UserPromptSubmit extracts keywords | First beforeSubmitPrompt extracts keywords |
| **File-read injection** | *Disabled* (lasso-context.js exits immediately) | *Not available* (`lasso find --file` blocked) |
| **Change detection** | *Disabled* (background detection skipped) | *Disabled* (background detection skipped) |
| **Cross-ref warnings** | *Disabled* | *Not available* |
| **Staleness warnings** | *Disabled* (no update-queue.json populated) | *Not available* |
| **Plan/revision injection** | SessionStart hook injects pending plans | sessionStart hook injects pending plans |

Both IDEs share the same state files (`.lasso/.state/`) and the same `lasso find` CLI for manual lookups.

Draft documents are excluded from the session index and from intent-ranked injection, same as in full-sync mode; only non-draft docs appear in the orientation index and in ranked results (see GUIDE in `.lasso/` for draft status).

---

## What No-Sync Mode Omits

Compared to full sync mode, no sync mode does **not** provide:

- **Code reference tracking** — no `refs.json`, no `byFile` lookups
- **Automatic context injection on file read** — `lasso-context.js` is installed but exits immediately
- **Background change detection** — Phases 1–3 of the detection script never fire
- **Staleness warnings** — no `update-queue.json` population, no `[STALE]` tags
- **Cross-reference warnings on edit** — no PreToolUse-based warnings
- **Status line indicator** — `lasso-statusline.js` is installed but exits immediately
- **`lasso find --file`** — returns a graceful message instead of results
- **Git merge driver** — no custom merge driver for `refs.json` or `doc-history.json`

---

## Claude Code Hooks

All four hooks are installed by `lasso init` regardless of mode. In no sync mode, two are active and two are disabled.

### 1. lasso-notify.js (Active)

**Triggers:** SessionStart, UserPromptSubmit

**On SessionStart (new session):**
- Creates a per-session state file at `.lasso/.state/.session-{sessionId}.json`
- Cleans up stale session files older than 24 hours
- Builds and emits a compact orientation index:

```
[Lasso] 12 docs (6n 3p 2t 1c) | no sync mode
Keywords: auth->[n-ab3f,n-cd12], payments->[n-ef56], ...

Search documentation with Bash:
  lasso find <query>             -- search docs by keyword
  lasso find --related <id>      -- trace cross-references from a doc
```

Note: the index omits the `lasso find --file` line (unavailable in no sync) and shows `no sync mode` instead of a sync timestamp.

**On first UserPromptSubmit (intent ranking):**
- Extracts meaningful keywords from the user's prompt (strips stop words)
- Scores every doc by keyword overlap (doc keywords + name vs. intent keywords)
- Emits the top 5 matching docs:

```
[Lasso] Docs likely relevant to this task:
  n-ab3f JWT Authentication -- keywords: auth, jwt, session
  p-cd12 Login Flow -- keywords: auth, login
```

- Stores `intentKeywords` in the per-session state file

**Background change detection:** Skipped entirely. The `isNoSync()` guard prevents Phases 1–3 from running.

### 2. lasso-update-context.js (Active)

**Trigger:** SessionStart

Even in no sync mode, this hook runs at session start to inject pending plans and revisions:

- **Update queue summary:** Skipped (no update-queue.json populated in no sync)
- **Pending plans:** Scans `.lasso/plans/` for markdown files with `Status: pending`, attempts inline auto-resolution via git, injects remaining pending plans with lifecycle directive
- **Pending revisions:** Scans `.lasso/revisions/` for markdown files with `Status: pending`, attempts inline auto-resolution, injects remaining pending revision plans

This ensures that slash-command-generated plans (`/lasso-generate`, `/lasso-scan`) are surfaced even without full sync tracking.

### 3. lasso-context.js (Disabled)

**Trigger:** PreToolUse (before any file Read, Edit, or Write)

Installed but exits immediately in no sync mode (`process.exit(0)` on `isNoSync()` check). No context injection, no cross-reference warnings, no staleness warnings.

### 4. lasso-statusline.js (Disabled)

**Trigger:** Status line query

Installed but exits immediately in no sync mode. The Claude Code status bar shows no Lasso indicator.

---

## Cursor Hooks

Two hooks configured in `.cursor/hooks.json`:

### 1. lasso-cursor-session.js

**Trigger:** sessionStart

Outputs a single `additional_context` JSON field containing:

1. **Compact index** — same format as Claude Code (doc stats, keywords, search instructions, `no-sync mode` label)
2. **Status** — skipped in no sync mode
3. **Plans** — pending plan content (with inline auto-resolution attempt)
4. **Revisions** — pending revision content (with inline auto-resolution attempt)
5. **Background detection** — skipped in no sync mode

### 2. lasso-cursor-prompt.js

**Trigger:** beforeSubmitPrompt (every prompt submission)

- On **first prompt**: extracts intent keywords, scores docs, emits ranked doc list as `additional_context`
- On **subsequent prompts**: returns `{ "continue": true }` with no output (background detection is skipped in no sync mode)
- Always returns `{ "continue": true }` to avoid blocking

---

## Cursor Rules

Two rules are installed in `.cursor/rules/lasso/`:

### lasso-auto-context.mdc

An always-apply rule that instructs the AI to check Lasso documentation when reading or editing files. Has explicit no sync awareness:

**When reading a file:**
1. Run `lasso find <query>` to search by keyword (since `--file` is unavailable)
2. Use results as context for understanding the code

**When editing a file:**
1. Note doc IDs from keyword search results
2. Run `lasso find --related <id>` to check for constraints
3. Review related docs before making behavior-altering changes

The rule explicitly notes: `lasso find --file` is not available in no sync mode, and there is no staleness tracking.

### lasso-session-start.mdc

Instructs the AI to check for pending plans at session start. Works identically in both modes.

---

## The `lasso find` CLI

| Command | Purpose | No-Sync? |
|---|---|---|
| `lasso find <query>` | Keyword search across doc names, keywords, summaries | Yes |
| `lasso find --file <path>` | Find docs covering a source file (via refs.json) | **No** |
| `lasso find --related <id>` | Cross-reference graph traversal (BFS depth 2) | Yes |
| `lasso find --doc <id> --sections` | List `##` section headers in a doc | Yes |
| `lasso find --doc <id> --section "<name>"` | Extract one section's content | Yes |

All commands accept `--json` for machine-readable output.

**`lasso find --file` in no sync mode:** Returns a graceful message (not an error) explaining the limitation:

```
File coverage is not available in no sync mode.
Use "lasso find <query>" to search by keyword.
```

In `--json` mode, returns `{ "results": [], "message": "File coverage is not available..." }`.

**`lasso find --related` works in no sync mode** because it uses `doc-graph.json`, which is built from cross-references declared within documents — not from code refs.

---

## Session State Files

All stored in `.lasso/.state/`:

### .session-{sessionId}.json

Per-session deduplication. Created fresh at SessionStart.

```json
{
  "injected": [],
  "crossRefPrompted": [],
  "intentKeywords": ["auth", "jwt", "validation"],
  "startedAt": "2026-02-26T10:30:00Z"
}
```

- `injected` — unused in no sync (context injection disabled), but initialized for consistency
- `crossRefPrompted` — unused in no sync, but initialized for consistency
- `intentKeywords` — from first user prompt (drives intent ranking)

Session files older than 24 hours are automatically cleaned up.

### doc-graph.json

Cached document cross-reference graph. Built from cross-references declared in docs (not code refs). Invalidated when MANIFEST.md mtime changes. Used by `lasso find --related`.

### Files NOT populated in no sync mode

| File | Why absent |
|---|---|
| `update-queue.json` | No change detection — no divergence to track |
| `notify-cache.json` | No background detection — no diff hashes to cache |
| `sync-state.json` | No sync tracking |

---

## Data Flow

### Session start

```
Session opens
    │
    ├── Create .session-{id}.json (fresh dedup state)
    │
    ├── Clean up session files > 24 hours old
    │
    ├── Emit compact orientation index
    │   (doc counts, keywords, search instructions)
    │
    └── Inject pending plans and revisions
        (after attempting auto-resolution via git)
```

### First user prompt

```
User types first prompt
    │
    ├── Extract intent keywords (strip stop words)
    │
    ├── Score all docs by keyword overlap
    │
    ├── Emit top 5 ranked docs
    │
    └── Store intentKeywords in .session-{id}.json
```

### Manual doc lookup (CLI)

```
User or AI runs lasso find <query>
    │
    ├── Search MANIFEST.md entries by keyword match
    │   (name, keywords, summary fields)
    │
    ├── Return matching doc IDs with metadata
    │
    └── If deeper context needed:
        ├── lasso find --doc <id> --sections  (list sections)
        ├── lasso find --doc <id> --section "Purpose"  (read section)
        └── lasso find --related <id>  (trace cross-refs)
```

### Reading a file (Cursor, via rule)

```
User reads src/auth.js
    │
    ▼
lasso-auto-context.mdc rule applies
    │
    ├── AI runs: lasso find <relevant-keyword>
    │   (--file not available in no sync)
    │
    ├── Results show doc IDs + metadata
    │
    ├── If editing: AI runs lasso find --related <id>
    │
    └── If detail needed: lasso find --doc <id> --section "Purpose"
```

---

## `lasso status` Output

In no sync mode, `lasso status` shows an abbreviated view:

```
Lasso status
  12 docs (6n 3p 2t 1c)
  Mode: no sync (code references and staleness not tracked)
```

No sync state, no pending items, no staleness counts.

---

## Configuration

`.lasso/config.json` always includes a `mode` key, either `"no-sync"` or `"full-sync"`. Example in no-sync:

```json
{
  "mode": "no-sync"
}
```

In full-sync, config has `"mode": "full-sync"` and a `gitRepos` key. No-sync is the default when you run `lasso init`. Choosing full sync during init opts into the full code-aware mode. In no-sync mode the config has no `gitRepos` key.

To upgrade to full sync later: run `lasso init --reconfigure` and choose full sync when prompted.
