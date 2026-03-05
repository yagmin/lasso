---
description: Unified Lasso update — scan divergence, group decisions, resolve docs
---

Run a unified update: scan all doc-code divergence, group by impact area, present batch decisions, and execute resolutions.

**Before starting:** Read `.lasso/agents/lasso-context.md` for document types and code refs.

**"Apply to all" default:** At any group decision prompt, the user may answer with a **default for the rest of this run** instead of answering the single group. Once set, apply that default to every subsequent prompt of the same group type without asking again.

## Process

### Phase 0: Backfill (when present)

**Before running Phase 1:** Check for `.lasso/.state/backfill-pending.json`. If it does not exist, or it exists but `docIds` is missing or an empty array, skip Phase 0 and proceed to Phase 1.

If `.lasso/.state/backfill-pending.json` exists and has a non-empty `docIds` array (nugget IDs that need refs and assertions after a no-sync → full-sync reconfigure):

1. For each `docId` in `docIds`:
   - Read the nugget markdown at `.lasso/nuggets/<docId>.md`.
   - Infer which files, functions, and types the doc describes (search the codebase; use the same discipline as /lasso-generate and /lasso-scan).
   - Update `.lasso/refs.json`: add an entry for this nugget with `files`, `functions`, and `types` (paths and line numbers). Rebuild the `byFile` index (see lasso-documenter.md or lasso-scan Step 5).
   - Extract code-verifiable assertions from the doc (Business Rules, Usage Notes, Dependencies, Purpose, etc. per lasso-documenter.md). For each assertion: set `codeRef` from the nugget's refs entry; set status to `valid` or `unvalidated` after checking against code. Add entries to `.lasso/assertions.json` and rebuild `byDoc` and `byFile` indexes.
2. Run `npx lasso sync --refs-only` to refresh MANIFEST and sync state.
3. Delete `.lasso/.state/backfill-pending.json` (or write it with `{ "docIds": [] }`).
4. Proceed to Phase 1.

### Phase 1: Scan (deterministic, no LLM)

Draft documents are excluded from the update scan and from groups; only non-draft docs are considered for plan-code, update-docs, remove-docs, or update-cascade.

Run in terminal:

```bash
npx lasso update --json
```

This validates all code references, auto-fixes deterministic drift, detects stale docs from code changes, detects doc changes, classifies direction per doc, auto-resolves items where divergence no longer exists, writes `update-queue.json`, and returns JSON to stdout.

Parse the JSON output:

- If `status === "blocked"`: report the blockers (MISSING refs) and stop. Do not proceed.
- If `status === "clean"`: report "Everything in sync" and stop. If the user edited documents in Lasso Browse after opening the IDE, they can run /lasso-update again to process those edits.
- If `status === "pending"`: **Check for uncommitted code and unresolved plans.** If the JSON includes `unresolvedPlanWithUncommittedCode: true`, you have at least one unresolved implementation plan and uncommitted code. Remind the user: "You have uncommitted code and at least one unresolved implementation plan. Lasso marks a plan complete only after the code changes are committed. Do you want to continue with the update anyway?" **⛔ STOP** — wait for the user's response before proceeding to Phase 2. If they decline, stop. If they confirm, proceed to Phase 2.
- Otherwise proceed to Phase 2.

If `autoFixed` has entries, report briefly: "Refs validated (N auto-fixed)." Only mention if N > 0.

### Phase 2: Group (LLM-assisted)

**Skip-decision fast path:** If `skipDecisionPhase` is true in the JSON, skip Phases 2-3. Briefly summarize what will be done (e.g., "Updating Auth Module to match code changes"), auto-accept all groups, and proceed directly to Phase 4 execution. Phase 4 confirmation points (e.g., plan scope `⛔ STOP`) still apply.

Read the `groups` and `items` arrays from the JSON output. Each group has an `action` type:

| Group action | Meaning | Example prompt |
|---|---|---|
| **remove-docs** | All code files deleted, refs MISSING | "3 docs describe code that no longer exists. Remove all?" |
| **update-docs** | Code changed, docs need updating | "5 docs are stale from code changes. Update all to match code?" |
| **plan-code** | Docs were edited, code needs updating | "2 docs were edited. Generate implementation plan?" |
| **update-cascade** | Downstream docs affected by changed nuggets | "3 downstream docs need updating from changed nuggets." |

Plan-code groups may include `existingPlan` (filename only, e.g. `plan-auth-2026-02-26.md`). When present, a pending plan already covers those source docs; do not generate a new plan — inform the user and skip to the next group.

For `both`-direction items (code AND doc changed), the scanner auto-resolves by recency — whichever changed more recently wins.

### Phase 3: Decide (interactive, batch)

Present groups in priority order: removals → update-docs → plan-code → update-cascade.

For each group, present a numbered summary showing the affected docs, then offer options:

> **[Update docs] 5 docs stale from code changes:**
> 1. n-ab3f Auth Module (src/auth.js changed)
> 2. n-cd4e User Service (src/user.js changed)
> ...
>
> Options:
> 1. **Accept all** — Update all docs in this group to match code
> 2. **Modify** — Exclude specific items for separate handling
> 3. **Skip** — Items stay pending for next session (do nothing), or mark as permanently skipped so they don't reappear
> 4. **Apply to all** — Carry this decision to remaining groups of same type
>
> **STOP — Wait for the user's response before continuing.**

Honor "apply to all" if set.

When the user chooses **permanent skip**, silently run `npx lasso update --resolve-group <groupId> --resolution skipped` to mark items as permanently skipped. Do not show this command to the user — just confirm "Skipped permanently."

### Phase 4: Execute

For each resolved group:

**update-docs (code wins):**
1. For each doc in the group, use its `codeLeadsData` entry from the JSON output. Each entry contains:
   - `docContent` — full document text
   - `changedFiles` — list of files that changed
   - `codeDiffs` — map of file path → git diff showing what changed
   - `referencedCode` — map of file path → current file contents (all referenced files, not just changed ones)
2. Use `codeDiffs` as the primary signal: identify what code behavior was added, removed, or modified.
3. Compare each change against the corresponding sections in `docContent`.
4. **Series reconciliation:** For every list, table, or enumeration in the doc that describes code behavior (formats, types, options, modes, states, enum values, flags, parameters, endpoints, etc.), compare against `referencedCode`. Items present in code but missing from the doc must be added. Items in the doc but no longer in code must be removed.
5. If unsure whether a code item belongs in the doc, or the change is large, add a brief "Consider documenting" note in the update summary rather than silently omitting it.
6. Apply edits — update content to match current code
7. Bump version number (minor bump for content updates)
8. Update the `Updated` date to today
9. Update refs.json if code structure changed
10. Then run: `npx lasso update --resolve-docs <comma-separated docIds> --resolution doc-updated` to clear the queue and record revisions.
11. **Update assertions (nuggets only):** If any updated docs are nuggets, update `.lasso/assertions.json` incrementally (see lasso-documenter.md "Status Assignment" for the full decision tree):
    1. Use the `byFile` index in assertions.json to find assertions whose `codeRef.file` matches the changed files
    2. Mark those affected assertions `stale` (safety net if processing is interrupted before re-validation completes)
    3. Re-validate each affected assertion against the updated doc sections and referenced code:
       - Text changed in the updated doc: update `text`, set status to `"unvalidated"`, update `updated` date
       - Text removed from the doc: **delete the entry** from `assertions` and remove its ID from indexes
       - Text unchanged and code matches the assertion: set status to `"valid"`
       - Text unchanged and code does not match the assertion: set status to `"invalid"`
    4. If new assertions were added to the doc: create new entries with status `"unvalidated"`
    5. Assertions unrelated to the changed files keep their current status — do NOT re-extract all assertions
    6. Rebuild `byDoc` and `byFile` indexes and write assertions.json

**remove-docs:**
1. Delete the document files from `.lasso/{type}s/`
2. Remove entries from refs.json
3. Remove all assertions for deleted nugget docIds from `.lasso/assertions.json` (use `byDoc` index to find them), rebuild indexes
4. Then run: `npx lasso update --resolve-docs <comma-separated docIds> --resolution doc-removed` to clear those items from the queue.

**plan-code (doc wins):**
- **Commit requirement:** After implementing a doc-lead plan, the user must **commit** the code before Lasso will mark the plan complete. Inform the user of this when presenting or generating plans.
- If the group has `existingPlan` (non-null): do **not** generate a new plan. Inform the user that a pending plan already exists at `.lasso/plans/<existingPlan>` and they can use it for implementation. Skip plan creation and continue to the next group.
- Otherwise, use the `docLeadsData` array from the group's JSON output. Each entry may include `relatedAssertions` (other nuggets documenting the same code or same rule), `referencingDocs` (processes/tools/contexts that reference this doc), and `similarDescriptions` (phrases in other docs that resemble the changed assertions). When any are non-empty, include a **Cross-doc consistency** subsection in the plan and add steps to update those docs so messaging stays consistent; when implementing, update related docs after code and assertion updates.
1. For each doc, check the item's `docDiff` field (and use `docLeadsData` entry when available):
   - **If `docDiff` is present and not a placeholder** (placeholders look like `[browser edit, ...]`): parse the diff to identify which sections changed — added lines, removed lines, modified sections. Use the diff as the primary signal for what code needs updating. Read only the referenced code files relevant to those changed sections. The rest of the doc provides context but the diff drives the analysis.
   - **If `docDiff` is null or a placeholder**: fall back to reading the full document and all referenced code, then compare broadly (current behavior).
2. Analyze divergence in both directions, scoped by what changed:
   - **Additions needed:** what the doc now describes (per the diff, or full doc if no diff) that the code doesn't implement
   - **Removals needed:** what the code implements that the doc no longer describes — if the doc defines an exhaustive set (e.g., a table of allowed values, a list of supported types), anything absent from the doc is implicitly removed
3. Before writing the plan, pause and present a single combined confirmation that **cites the specific doc changes** driving each planned code change:
   > **STOP — Confirm plan scope for {doc name}:**
   > Based on the document change, I'd plan to:
   > - **Doc change:** {quote or summarize the relevant diff sections}
   > - **Add:** {list, or "nothing to add"}
   > - **Remove:** {list, or "nothing to remove"}
   > Is this the right scope, or would you like to adjust?
4. **Cross-doc consistency:** If `docLeadsData` for any doc has non-empty `relatedAssertions`, `referencingDocs`, or `similarDescriptions`, include a **Cross-doc consistency** subsection in the plan listing related nuggets (same-code or same-rule assertions), referencing docs, and similar descriptions (doc + excerpt) from other docs; add concrete steps to update those docs so messaging matches. When implementing the plan, update related docs after code and assertion updates.
5. **Update assertions:** After classifying changes, update `.lasso/assertions.json` for affected nuggets (see lasso-documenter.md "Status Assignment" for the full decision tree):
   - **IMPLEMENTED** assertions: set status to `"valid"`
   - **REMOVE** assertions: **delete the entry** from `assertions` and remove its ID from indexes
   - **ADD** assertions (new in doc, not yet in code): create new entries with status `"unvalidated"`
   - **UNVERIFIABLE** assertions: leave status unchanged
   - Untouched assertions keep their current status
   - Rebuild `byDoc` and `byFile` indexes and write assertions.json
6. Write a scoped implementation plan to `.lasso/plans/plan-{name}-{YYYY-MM-DD}.md`
7. Follow the plan template in `.lasso/templates/PLAN_TEMPLATE.md`. List doc IDs in Source Documents exactly as in the group output; do not invent or reformat.

**update-cascade (downstream docs):**
These docs reference nuggets whose underlying code changed. For each doc:
1. Read the doc content and the updated nugget(s) it references
2. Identify specific sections that describe behavior from the changed nuggets
3. Propose targeted edits to align those sections with the updated nugget
4. Apply edits, bump version, update date
5. Resolve with `npx lasso update --resolve-docs <ids> --resolution doc-updated`

Do NOT flag for manual review. Either propose specific edits or determine no changes are needed.

**Finalize:**

Silently run `npx lasso sync --refs-only` to rebuild MANIFEST and refs.json. Do not show this command or its output to the user. Then print a brief summary showing only non-zero counts:

```
Update complete:
  5 docs updated
  3 docs removed
  1 plan created: plan-auth-rework-2026-02-26.md
  4 items deferred
```

## Rules

- **STOP at every group decision prompt.** Phase 3 presents choices to the user. Wait for the user's response before continuing.
- **Honor "apply to all" for this run.** If set, apply to all subsequent groups of the same type.
- **Edit, don't rewrite.** Preserve content that is still accurate.
- **Bump version appropriately.** Content changes → minor bump.
- **Every plan step must trace back to a document.** Do not invent changes not described in Lasso documents.
- **Plans are for code implementation.** The plan consumer is a coding LLM.
- **Series completeness required for update-docs.** When resolving update-docs items, any list, table, or enumeration in the doc that describes code behavior (formats, types, options, modes, states, enum values, flags, parameters, endpoints) must be reconciled against the referenced code. Items present in code but missing from the doc must be added; items in the doc but absent from code must be removed. Nothing may be silently omitted — if uncertain, surface as "Consider documenting" in the update summary.
- **Incremental by design.** Skipped items stay pending for the next session.
