# Dynamic Context Injection

How Lasso loads documentation into Claude Code and Cursor sessions.

---

## Architecture Overview

Lasso uses **hooks** to inject documentation context into IDE sessions automatically. The two IDEs have different capabilities, so the approach differs:

| | Claude Code | Cursor |
|---|---|---|
| **Session orientation** | SessionStart hook emits compact index | sessionStart hook emits index + plans + revisions |
| **Intent ranking** | First UserPromptSubmit extracts keywords | First beforeSubmitPrompt extracts keywords |
| **File-read injection** | PreToolUse hook fires automatically | Always-apply rule instructs AI to run `lasso find --file` |
| **Change detection** | Background process on every invocation | Background process on every prompt |
| **Cross-ref warnings** | Hook detects Edit/Write tool calls | Rule instructs AI to check cross-refs |
| **Staleness warnings** | Hook reads `update-queue.json` and annotates stale docs | `lasso find` output shows `[STALE]` tags; rule explains interpretation |

Both IDEs share the same state files (`.lasso/.state/`) and the same `lasso find` CLI for manual lookups.

Only **non-draft** documents are included in context injection and in MANIFEST: session index, intent ranking, file-read injection, and staleness data all exclude draft docs. Set a doc to active in the browser when you want it in context (see GUIDE in `.lasso/`).

---

## Claude Code Hooks

Four hooks in `.claude/hooks/`:

### 1. lasso-notify.js

**Triggers:** SessionStart, UserPromptSubmit

Does three things depending on when it fires:

**On SessionStart (new session):**
- Resets session dedup tracking (`.session-{id}.json`) for fresh deduplication
- Builds and emits a compact orientation index:

```
[Lasso] 12 docs (6n 3p 2t 1c) | synced 2026-02-26T10:30:00Z
Keywords: auth->[n-ab3f,n-cd12], payments->[n-ef56], ...

Search documentation with Bash:
  lasso find <query>             -- search docs by keyword
  lasso find --file <path>       -- find docs covering a source file
  lasso find --related <id>      -- trace cross-references from a doc
```

**On first UserPromptSubmit (intent ranking):**
- Extracts meaningful keywords from the user's prompt (strips stop words)
- Scores every doc by keyword overlap (doc keywords + name vs. intent keywords)
- Emits the top 5 matching docs:

```
[Lasso] Docs likely relevant to this task:
  n-ab3f JWT Authentication -- keywords: auth, jwt, session (4 files)
  p-cd12 Login Flow -- keywords: auth, login (2 files)
```

- Stores `intentKeywords` in `.session-{id}.json` for the relevance gate (see lasso-context.js below)

**On every invocation (background):**
- Spawns a detached child process that runs change detection:
  - **Phase 1 (doc-leads-code):** `git diff` on `.lasso/` to find manually edited docs, records in `update-queue.json`
  - **Phase 2 (code-leads-doc):** `git diff lastSyncCommit..HEAD` cross-referenced against `refs.json byFile` to find stale docs, records in `update-queue.json`
  - **Phase 3 (auto-resolve):** Checks if pending plans/revisions can be marked done based on git commits and doc-history.json

### 2. lasso-context.js

**Trigger:** PreToolUse (before any file Read, Edit, or Write)

This is the main context injection hook. When Claude reads or edits a file:

1. Looks up the file path in `refs.json byFile` to find covering doc IDs
2. Filters out docs already injected this session (dedup via `.session-{id}.json`)
3. Loads staleness data from `update-queue.json` for non-resolved items
4. Emits summary with staleness warning if the doc has pending divergence

**Summary mode output:**

```
[Lasso] Doc n-ab3f covers src/auth/handler.js:
  ⚠ STALE (code changed) — trust source code over this doc. Changed: src/auth/handler.js
  Name: JWT Authentication
  Summary: Core auth module handling token validation and refresh
  Keywords: auth, jwt, validation, security
  Sections: Purpose, Business Rules, Dependencies, Error Handling
  Related: n-cd12 (Login Flow), t-4a2c (Auth Middleware)
  Full doc: .lasso/nuggets/n-ab3f.md
  Read section: lasso find --doc n-ab3f --section "<name>"
```

**Staleness warnings** (inserted after header, before Name) depend on direction:
- `code-leads`: `⚠ STALE (code changed) — trust source code over this doc. Changed: file1, file2`
- `doc-leads`: `⚠ STALE (doc edited) — doc may describe intended changes not yet in code.`
- `both`: `⚠ STALE (doc+code diverged) — both changed independently. Read both carefully.`

Clean docs (not in `update-queue.json` or resolved/skipped) show no warning.

**Relevance gate (when intent keywords exist):**
- If doc keywords overlap with the user's intent keywords: full summary with staleness warning (above)
- If no overlap: compact 1-line pointer instead (with `, STALE` appended when applicable):

```
[Lasso] Doc n-ef56 covers this file (not matching current task, STALE). Details: lasso find --file src/auth/handler.js
```

**Cross-reference warning (on Edit/Write only):**

When the tool is Edit or Write (not Read), and the doc has related docs:

```
[Lasso] ⚠ Editing tracked file. Doc n-ab3f has cross-refs: n-cd12 (Login Flow), t-4a2c (Auth Middleware).
  Run `lasso find --related n-ab3f` to check constraints before modifying.
```

This fires once per doc per session (tracked via `crossRefPrompted` set).

### 3. lasso-update-context.js

**Trigger:** SessionStart

- Reads `.lasso/.state/update-queue.json` and summarizes pending update groups
- Scans `.lasso/plans/` for markdown files with `Status: pending`; attempts auto-resolution (git commits vs plan's code file list), then injects remaining pending plans with lifecycle directive
- Scans `.lasso/revisions/` for markdown files with `Status: pending`; attempts auto-resolution (doc-history.json), then injects remaining pending revision plans

### 4. lasso-statusline.js

**Trigger:** Status line query

- Reads `update-queue.json`
- Emits a compact status indicator:

```
⚡ 2 docs edited | 🔄 3 stale — run /lasso-update to resolve
```

---

## Cursor Hooks

Two hooks configured in `.cursor/hooks.json`:

### 1. lasso-cursor-session.js

**Trigger:** sessionStart

Outputs a single `additional_context` JSON field containing five sections:

1. **Compact index** -- same format as Claude Code (doc stats, keywords, search instructions)
2. **Status** -- pending manual edits and stale doc counts
3. **Plans** -- pending plan content (with inline auto-resolution attempt)
4. **Revisions** -- pending revision content (with inline auto-resolution attempt)
5. **Background detection** -- spawns the same change detection as Claude Code

### 2. lasso-cursor-prompt.js

**Trigger:** beforeSubmitPrompt (every prompt submission)

- On **first prompt**: extracts intent keywords, scores docs, emits ranked doc list as `additional_context`
- On **subsequent prompts**: spawns background change detection only (no visible output)
- Always returns `{ "continue": true }` to avoid blocking

---

## Cursor Rules

### lasso-auto-context.mdc

An always-apply rule that instructs the AI to check Lasso documentation when reading or editing files. Since Cursor has no PreToolUse hook, this rule substitutes for `lasso-context.js`:

**When reading a file:**
1. Run `lasso find --file <relative-path>`
2. Use results as context for understanding the code

**When editing a file:**
1. Note doc IDs from `lasso find --file`
2. Run `lasso find --related <id>` to check for constraints
3. Review related docs before making behavior-altering changes

**Handling stale docs:**
- `[STALE: code changed]` — trust actual code; use doc for architectural context only
- `[STALE: doc edited]` — doc describes intended changes; verify code matches
- `[STALE: both diverged]` — read actual source files for ground truth

**Targeted reads:**
- `lasso find --doc <id> --section "Business Rules"` reads one section only (low token cost)
- `lasso find --doc <id> --sections` lists available sections

---

## The `lasso find` CLI

| Command | Purpose |
|---|---|
| `lasso find <query>` | Keyword search across doc names, keywords, summaries |
| `lasso find --file <path>` | Find docs covering a source file (via refs.json) |
| `lasso find --related <id>` | Cross-reference graph traversal (BFS depth 2) |
| `lasso find --doc <id> --sections` | List `##` section headers in a doc |
| `lasso find --doc <id> --section "<name>"` | Extract one section's content |

All commands accept `--json` for machine-readable output.

**Staleness annotations:** `lasso find --file` and `lasso find <query>` annotate results with `[STALE: code changed]`, `[STALE: doc edited]`, or `[STALE: both diverged]` when the doc has a pending (non-resolved) entry in `update-queue.json`. In `--json` mode, stale results include a `stale` field with `direction` and `changedFiles`.

---

## Session State Files

All stored in `.lasso/.state/`:

### .session-{id}.json

Per-session deduplication. Reset at SessionStart.

```json
{
  "injected": ["n-ab3f", "n-cd12"],
  "crossRefPrompted": ["n-ab3f"],
  "intentKeywords": ["auth", "jwt", "validation"],
  "startedAt": "2026-02-26T10:30:00Z"
}
```

- `injected` -- docs already shown (prevents re-injection)
- `crossRefPrompted` -- docs already warned about on Edit/Write
- `intentKeywords` -- from first user prompt (drives relevance gate)

### update-queue.json

Single source of truth for pending divergence. Tracks both doc-leads (docs edited in editor or browser) and code-leads (docs stale due to code changes). Persists across sessions. Edits saved in Lasso Browse are recorded as human revisions in doc-history.json so they remain pending until resolved via /lasso-update. Consumed by `lasso update`, `/lasso-update`, status, browse API, context injection (staleness warnings), and `lasso find` (staleness tags).

### notify-cache.json

Git diff fingerprints (`diffHash`, `codeDiffHash`) to skip redundant change detection.

### doc-graph.json

Cached document cross-reference graph. Invalidated when MANIFEST.md mtime changes. Used by `lasso find --related`.

---

## Data Flow

### Reading a tracked file (Claude Code)

```
User reads src/auth.js
    │
    ▼
PreToolUse fires lasso-context.js
    │
    ├── refs.json byFile["src/auth.js"] → ["n-ab3f"]
    │
    ├── .session-{id}.json: n-ab3f not in injected set
    │
    ├── update-queue.json: check if n-ab3f has pending staleness
    │
    ├── intentKeywords exist? → apply relevance gate
    │   ├── overlap > 0: full summary (+ staleness warning if stale)
    │   └── overlap = 0: compact pointer (+ ", STALE" if stale)
    │
    ├── tool is Edit/Write? → check cross-refs
    │   └── related docs found → emit warning (once per doc)
    │
    └── update .session-{id}.json
```

### Reading a tracked file (Cursor)

```
User reads src/auth.js
    │
    ▼
lasso-auto-context.mdc rule applies
    │
    ├── AI runs: lasso find --file src/auth.js
    │
    ├── Results show doc IDs + file coverage (+ [STALE] tags if stale)
    │
    ├── If stale: AI interprets per rule's "Handling Stale Documentation"
    │
    ├── If editing: AI runs lasso find --related <id>
    │
    └── If detail needed: lasso find --doc <id> --section "Purpose"
```

### Session start

```
Session opens
    │
    ├── Reset .session-{id}.json
    │
    ├── Emit compact orientation index
    │   (doc counts, keywords, search instructions)
    │
    ├── Inject pending plans and revisions
    │   (after attempting auto-resolution)
    │
    └── Spawn background change detection
        ├── Phase 1: doc edits → update-queue.json
        ├── Phase 2: code changes → update-queue.json
        └── Phase 3: auto-resolve completed plans/revisions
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
        (used by relevance gate on subsequent file reads)
```

---

## Configuration

`.lasso/config.json` holds `mode: 'full-sync'`, IDE choice (set when you choose full sync during lasso init), and optional `llm` for future use. The PreToolUse hook always injects compact 6-line summaries; no config switch.
