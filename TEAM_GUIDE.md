# Lasso in Team Environments

> **Full-sync mode.** This guide describes Lasso's team features, which require choosing full sync during lasso init. See [README.md](README.md) for the difference between no sync and full sync modes.

This document describes how Lasso works when multiple developers collaborate on a shared repository, what safeguards are in place, and where improvements are still needed.

## Current Architecture

Lasso splits its data into two categories:

| Category | Location | Git-tracked | Purpose |
|----------|----------|-------------|---------|
| Shared state | `.lasso/` (root) | Yes | Document files, refs.json, assertions.json, doc-history.json, MANIFEST.md |
| Local state | `.lasso/.state/` | No (.gitignored) | Per-developer sync position, update queue, session tracking, caches |

The core principle: **document content and code references are shared via git; ephemeral sync metadata stays local.**

---

## Per-Developer Sync Position

Each developer's sync position is tracked independently in `.lasso/.state/sync-state.json`:

```json
{
  "lastSync": "2025-06-15T10:30:00.000Z",
  "lastSyncCommit": "abc123def",
  "repoCommits": null
}
```

`lastSyncCommit` is the anchor for all incremental change detection. Because it lives in `.state/` (gitignored), two developers can run `lasso sync` at different times without creating merge conflicts on this field.

**Backward compatibility:** On first load, if `sync-state.json` does not exist, Lasso migrates `lastSync` and `lastSyncCommit` from `refs.json` (the legacy location) and writes them to the new file.

**Manual override:** If the sync position gets into a confused state, run `lasso git-at <commit>` to set `lastSyncCommit` to a specific commit. The next sync/update will process changes from that point forward. This accepts any git ref (short hash, branch name, `HEAD~5`, etc.). Currently single-repo only.

**Multi-repo support:** For repositories with multiple git roots, `repoCommits` stores a per-prefix commit hash (e.g., `{ "frontend": "aaa", "backend": "bbb" }`).

---

## File Locking

The background detection hook (`lasso-notify.js`) and foreground CLI commands (`lasso update`, `lasso sync`) can race on shared `.state/` files. A simple file-based locking mechanism prevents corruption:

- **Lock files:** `<target>.lock` created atomically with `fs.openSync(path, 'wx')`
- **Stale detection:** Locks older than 30 seconds or from dead processes (PID check) are automatically removed
- **Timeout:** 5-second wait with 50ms retry interval
- **Best-effort:** If the lock cannot be acquired, the operation proceeds without locking to avoid blocking the CLI

Protected files:
- `.state/update-queue.json`
- `.state/sync-state.json`

---

## Session Isolation

Each IDE session gets its own tracking file to prevent cross-session interference:

- **File pattern:** `.state/.session-{sessionId}.json`
- **Session ID source:** `$CLAUDE_SESSION_ID` environment variable, or a generated 8-character ID
- **Cleanup:** Session files older than 24 hours are automatically deleted at the start of each new session

This means two developers pair-programming on the same machine with separate terminals will not share session injection state.

---

## Document ID Generation

IDs are 6 characters from a 32-character alphabet (lowercase letters minus `o`/`l`, digits minus `0`/`1`):

- **ID space:** 32^6 ≈ 1.07 billion possible IDs per document type
- **Collision probability:** 50% at ~37,000 documents of the same type (birthday paradox)

---

## Plan and Revision Deduplication

When two developers independently run `/lasso-update` for overlapping documents, Lasso checks for existing pending plans/revisions before generating new ones:

- **Superset match:** If an existing plan already covers all the source documents, the new plan is skipped
- **Overlap match:** If more than 50% of the new plan's documents overlap with an existing pending plan, it is treated as a duplicate

This prevents redundant work items from accumulating after parallel development sessions.

**After merge:** Run `lasso update` or `lasso sync` so plan-resolve runs locally and marks any plans/revisions completed on the other branch as done (e.g. Developer B completed the work; when A merges and runs update/sync, the pending plan is auto-resolved).

**Merge conflicts:** If two branches both resolve the same plan or revision file, git may show a conflict on the `Status:` line. Accept either version, then run `lasso update` or `lasso sync`; resolution is idempotent and the queue will stay consistent.

---

## Post-Merge Validation

The `lasso merge-check` command validates `.lasso/` integrity after a git merge:

1. **MANIFEST.md** — confirms it parses correctly
2. **refs.json** — direct JSON parse (catches invalid JSON that `refsJson.load` would silently recover from)
3. **doc-history.json** — validates it is a well-formed JSON object
4. **Document files** — parses all `.md` files in nuggets/, processes/, tools/, contexts/ and checks for valid metadata (ID, Version)
5. **Duplicate ID detection** — flags any two documents sharing the same ID
6. **Cross-reference check** — verifies bidirectional consistency between refs.json entries and actual document files

```
lasso merge-check              # Human-readable output
lasso merge-check --check-only # CI: validate only, no writes (recommended in copied workflow)
lasso merge-check --json       # Machine-readable for CI
lasso merge-check --fix        # Resolve duplicate IDs by renaming one duplicate and updating refs/history/MANIFEST
```

Exit codes: 0 = valid, 1 = errors found, 2 = no `.lasso/` directory.

**CI:** Lasso does **not** install a GitHub Actions workflow automatically. A workflow is provided in the Lasso repo at `github/workflows/merge-check.yml`. For teams using full sync mode, copy that file into your project's `.github/workflows/` to run `lasso merge-check --check-only` on every PR. This is required for teams to catch ID collisions and integrity issues before merge.

---

## Recommended Team Workflow

### Developer Setup

1. Clone the repo — `.lasso/` directory comes with the clone
2. Run `lasso sync` — creates `.state/` and establishes your local sync position
3. `.state/` is already gitignored, so no extra configuration needed
4. Copy `github/workflows/merge-check.yml` from the Lasso repo into your project's `.github/workflows/` (if not already present)

### Daily Workflow

1. `git pull` then `lasso sync` — rebuilds MANIFEST, detects stale documents
2. Work on code and/or documents
3. `lasso update` before committing — queues stale items, auto-resolves completed work
4. Commit `.lasso/` changes alongside code changes

### Branch Merge Workflow

1. Merge or rebase as normal
2. Run `lasso merge-check` to validate
3. If errors are reported, run `lasso sync --refs-only` to rebuild derived state
4. For document file conflicts, resolve manually then re-run merge-check

---

## Known Limitations and Recommendations

### Merge Conflicts in refs.json and MANIFEST.md

**Problem:** `refs.json` and `MANIFEST.md` are git-tracked and machine-generated. When two developers sync on different branches, these files diverge. JSON merge conflicts are especially problematic because git's line-based merge produces invalid JSON.

**Current mitigation:** `lasso merge-check` detects invalid JSON, and `lasso sync --refs-only` rebuilds both files from the source documents.

**Recommendations:**
- Add a custom git merge driver for `refs.json` that auto-merges by taking the union of refs entries and rebuilding byFile
- Consider making MANIFEST.md fully derived (gitignored, rebuilt on demand) — new clones would need to run `lasso sync` before seeing a MANIFEST
- Add a post-merge git hook that runs `lasso merge-check` automatically

### Merge Conflicts in doc-history.json

**Problem:** Concurrent document revisions produce conflicting version entries.

**Current mitigation:** A custom git merge driver for `.lasso/doc-history.json` runs automatically on merge: it unions revision arrays from both branches and sets each document's version to the higher of the two. The driver is registered by `lasso init` and `lasso upgrade`. To repair an already-merged (or hand-resolved) file that still has duplicate revision entries, run `lasso merge-check --fix`; it deduplicates revisions by version (keeping the entry with the latest date) and recomputes `currentVersion`.

### Cross-Branch ID Collisions

**Problem:** Two developers creating documents simultaneously on different branches could generate the same 6-character ID. The browse command checks the local filesystem but cannot see the other branch's new documents.

**Current mitigation:** `lasso merge-check` detects duplicate IDs after merge. The GitHub Actions workflow (see "Post-Merge Validation" above) runs `lasso merge-check --check-only` on every PR so ID uniqueness is validated in CI. Copy it from the Lasso repo into your project's `.github/workflows/`. If a collision is detected locally, run `lasso merge-check --fix` to rename one of the duplicates to a new ID and update refs.json, doc-history.json, and MANIFEST.md.

### No Automated Post-Merge Sync

**Problem:** After pulling or merging team changes, a developer's local `.state/` may be stale. The update queue doesn't reflect work already completed by teammates.

**Current mitigation:** Running `lasso update` re-scans and auto-resolves items where `doc-history.json` shows a revision was already recorded.

**Recommendations:**
- Document the `git pull && lasso sync` pattern as the standard team workflow
- Add a `post-merge` git hook that runs `lasso sync --refs-only` automatically
- Consider a `lasso pull` command that wraps `git pull` + `lasso sync` + `lasso merge-check`

### Document Ownership

**Problem:** In large teams, it's unclear which team is responsible for which documents.

**Current mitigation:** None. Any developer can edit any document.

**Recommendations:**
- Leverage refs.json's file mappings to infer document ownership from CODEOWNERS
- Surface ownership in `lasso status` output so developers know which docs belong to their area
- Add an optional `Owner` metadata field to document templates

### CI Integration

Lasso does **not** install any GitHub or other CI workflow automatically. For teams using full sync mode, the merge-check workflow is required. Copy `github/workflows/merge-check.yml` from the Lasso repo into your project's `.github/workflows/` directory.

**Recommendations for CI pipelines:**
- **PR check:** Run `lasso merge-check --check-only` (or `lasso merge-check --json`) to validate all `.lasso/` files and flag duplicate IDs
- **Post-merge:** `lasso sync --refs-only` ensures derived state is consistent
- **Periodic:** `lasso update --scan-only` to detect documents that have fallen out of sync with code
