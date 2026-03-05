# How Lasso Update Works

> **Full-sync mode only.** Everything in this document requires full sync mode (chosen during lasso init). In no sync mode (default), `lasso update` and `/lasso-update` are disabled. See [README.md](README.md) for mode differences.

`lasso update` is the **unified workflow** for doc–code divergence.

## Overview

- **CLI:** `lasso update` (options: `--json`, `--scan-only`, `--force`)
- **IDE:** `/lasso-update` slash command (runs `lasso update --json` and guides the LLM through group decisions and execution)

Update does four things:

1. **Validates** all code references (same as `lasso sync --refs-only`), auto-fixes deterministic drift (shifted lines, renames, moves), and reports MISSING refs as blockers.
2. **Scans** for divergence in both directions: code-changed (docs stale) and doc-changed (code may need updates).
3. **Queues** items in `.lasso/.state/update-queue.json`, groups them by action type, and auto-resolves items where divergence no longer exists. Doc-leads auto-resolve by code date runs only for nuggets; process/tool/context doc-leads stay pending until resolved by plan, revision, or the resolve CLI. For code-leads, when assertions exist for all changed files, items whose code diffs are classified as irrelevant to documented behavior are also auto-resolved (see [Assertions and relevance](#assertions-and-relevance)).
4. **Outputs** either human-readable summary (terminal) or JSON (for the IDE slash command) so you can decide and execute resolutions in batches.

**Draft documents** are excluded from the update pipeline: the scan skips them and they do not appear in groups. No plan-code or update-docs actions are generated for drafts until you set them to active (see GUIDE in `.lasso/` for draft status).

## Status and Output

After running `lasso update` (or `lasso update --json`):

| Status    | Meaning |
|----------|---------|
| `blocked` | One or more refs are MISSING (file/function not found). Fix or remove those before proceeding. |
| `clean`   | No pending divergence; everything in sync. |
| `pending` | There are pending items; groups are available for review and resolution. |

With `--json`, the output includes `autoFixed`, `blockers`, `stats`, `items`, and `groups`. The IDE command uses this to drive Phase 2 (group presentation) and Phase 3 (decisions) and Phase 4 (execute).

## Phases (IDE workflow)

When you run `/lasso-update`, the slash command follows these phases:

### Phase 1: Scan (deterministic)

- Run `lasso update --json` (optionally with `--force`).
- If `status === "blocked"`: show blockers and stop.
- If `status === "clean"`: report “Everything in sync” and stop.
- If `status === "pending"`: proceed with groups and items.
- Report any `autoFixed` (e.g. “3 refs auto-fixed: 2 shifted, 1 renamed”).

### Phase 2: Group (LLM-assisted)

Groups are derived from the `groups` array. Each group has an `action`:

| Action            | Meaning |
|-------------------|--------|
| **remove-docs**   | All code for these docs was deleted; refs are MISSING. |
| **update-docs**   | Code changed; docs should be updated to match code. |
| **plan-code**     | Docs were edited; code needs an implementation plan. |
| **update-cascade**| Downstream docs (processes/tools/contexts) reference changed nuggets; need updating. |

Items with direction `both` (code and doc both changed) are classified by recency (newer wins) into either update-docs or plan-code for grouping; they remain in the queue until resolved.

### Phase 3: Decide (interactive)

Present groups in priority order: removals → update-docs → plan-code → update-cascade.

For each group, present a short summary and options (e.g. Accept all, Modify, Skip, Apply to all for this type). **Stop and wait for the user’s response** before continuing. Honor “apply to all” for the rest of the run for that group type.

**Single-item fast path:** When only one group with one item exists, present a simple yes/skip prompt instead of the full multi-option format.

### Phase 4: Execute

For each resolved group:

- **update-docs:** For each doc, use the item's `codeLeadsData`. It includes `fileAssertions` (map of changed file → assertions for that file). Use affected assertions as the primary signal for targeted re-validation against `codeDiffs`; still reconcile series (lists, tables, enums) against `referencedCode`. Then update content to match code, bump version and Updated date, update refs.json if needed, and update `.lasso/assertions.json` incrementally for nuggets (see slash-command doc).
- **remove-docs:** Delete the document files, remove refs.json entries, remove assertions for those docIds from `.lasso/assertions.json`, note MANIFEST rebuild.
- **plan-code:** For each doc, use the item’s `docLeadsData`. When assertions exist it includes `assertions`, `affectedAssertions`, `unchangedAssertions`, `scopedReferencedCode` (code only for affected assertion codeRefs), and `unmatchedDiffContent`. Classify affected assertions against `scopedReferencedCode`. When `unmatchedDiffContent` is non-null, analyze it independently against all `referencedCode` for new assertable claims (ADD/IMPLEMENTED/UNVERIFIABLE). ADD assertions are created with status `invalid` and a `planSource` field pointing to the plan file. If `docDiff` is present and not a placeholder, use it to drive which sections changed; otherwise fall back to full doc and referenced code. Analyze gaps, update assertions.json for affected nuggets, then write a scoped plan to `.lasso/plans/plan-{name}-{date}.md` using the plan template.
- **update-cascade:** For each downstream doc, read its content and the updated nugget(s) it references, identify sections describing behavior from changed nuggets, propose targeted edits, apply edits, bump version and date. Do not flag for manual review.

**Finalize:** Run `lasso sync --refs-only` to rebuild MANIFEST and refs, then print a short summary (e.g. “5 docs updated, 3 removed, 1 plan created”).

## CLI Options

| Option       | Effect |
|-------------|--------|
| (none)      | Full scan, queue, grouping, and human-readable summary. |
| `--json`    | Machine-readable output for the IDE slash command. |
| `--scan-only` | Refresh the queue and auto-resolve; do not run grouping. Output format unchanged; useful to refresh state without re-running the full IDE flow. |
| `--force`   | Treat all docs as potentially stale (e.g. first run or after bulk changes). |
| `--resolve-docs <ids>` | Resolve queue items by doc ID(s), comma-separated. Requires `--resolution <type>`. |
| `--resolve-group <id>` | Resolve a group (e.g. mark as skipped). Requires `--resolution <type>`. |
| `--resolution <type>` | With resolve-docs or resolve-group: `doc-updated`, `doc-removed`, or `skipped`. |

### Phase 4 resolve

After executing **update-docs** (editing docs to match code), run:

`lasso update --resolve-docs <comma-separated docIds> --resolution doc-updated`

to clear those items from the queue and record revisions in doc-history. After executing **remove-docs**, run the same with `--resolution doc-removed`. To mark a group as skipped so it does not reappear next run, use:

`lasso update --resolve-group <groupId> --resolution skipped`

## State and Migration

- Queue state is stored in `.lasso/.state/update-queue.json`.
- Queue state is the single source of truth; doc-leads and code-leads are discovered from git and written to the queue by the update command and by hooks.

## Assertions and relevance

When `.lasso/assertions.json` exists (nugget assertions, full-sync only), update uses it to scope work and to auto-resolve some code-leads.

**Assertions data:** The `assertions-json` module loads/saves assertions.json and maintains `byDoc` and `byFile` indexes. Code-leads payloads include `fileAssertions` (changed file → assertions for that file). Doc-leads payloads include `assertions`, `affectedAssertions` (IDs whose text appears in the doc diff), `unchangedAssertions`, `scopedReferencedCode` (code only for affected assertion codeRefs), and `unmatchedDiffContent` (addition lines from the diff that did not contribute to matching any affected assertion — used to detect new assertable claims independently of existing assertion scoping).

**Auto-resolve (code-leads):** A heuristic (`classifyCodeChangeRelevance`) checks each file’s diff against that file’s assertions: new exports/public API and signature changes are always relevant; assertion keyword matches in the diff are relevant. If all changed files have assertions and all are classified irrelevant, the item is auto-resolved. Safety: items are never auto-resolved when no assertions exist (no baseline); new public API always counts as relevant.

**Execution:** For update-docs, use `fileAssertions` as the primary signal for which documented behavior to re-validate. For plan-code, classify only `affectedAssertions` against `scopedReferencedCode`; leave unchanged assertions as-is. The slash-command doc (`.cursor/commands/lasso-update.md` or `.claude/commands/lasso-update.md`) has the step-by-step assertion update rules.

**Plan-sourced assertion lifecycle:** When plan-code classifies a change as ADD, the assertion is created with status `invalid` and a `planSource` field (the plan filename). When that plan is resolved (code committed and plan marked done), `resolvePlanAssertions` transitions those assertions from `invalid` to `stale` and removes `planSource`. The next `lasso update` code-leads cycle then re-validates them through the normal update-docs flow, moving them to `valid` if the code matches. Full lifecycle: `invalid` (plan created) → `stale` (plan resolved) → `valid` (code-leads re-validated).

**Context:** The lasso-context hook caches assertions (mtime-checked) and can inject assertion status blocks (✓/⚠/✗/?) after doc summaries when code is referenced. Stale/invalid assertions are always shown; valid/unvalidated are shown only when the doc passed relevance. Injection is deduplicated per file per session and capped at 10 assertions per file.

## Relationship to Other Commands

- **`lasso sync --refs-only`** — Still used as the finalize step after resolving update groups (rebuild MANIFEST and refs). Also useful when you only want to validate and auto-fix refs without scanning for doc/code divergence.
- **`lasso check`** — Pre-commit: which docs are affected by uncommitted source changes. After commit, use `lasso update` to scan and resolve divergence.
- **`lasso sync`** (without `--refs-only`) — Full validation + stale detection + cascade analysis + status transitions + plan/revision auto-resolution. For the interactive divergence workflow, use `lasso update` + `/lasso-update`.

In short: use **`lasso update`** (or **`/lasso-update`** in the IDE) for the full doc–code sync workflow; use **`lasso sync --refs-only`** to only fix refs and rebuild MANIFEST after resolving updates.
