---
description: Unified Lasso update — scan divergence, group decisions, resolve docs
argument-hint: "[--force]"
allowed-tools: Bash, Read, Write, Edit, Glob, Grep
---

Run a unified update: scan all doc-code divergence, group by impact area, present batch decisions, and execute resolutions.

**Before starting:** Read `.lasso/agents/lasso-context.md` for document types and code refs.

**"Apply to all" default:** At any group decision prompt, the user may answer with a **default for the rest of this run** instead of answering the single group. Once set, apply that default to every subsequent prompt of the same group type without asking again.

## Arguments

$ARGUMENTS

- No arguments → full scan + group + interactive resolution
- `--force` → treat all docs as potentially stale (useful for first run or after bulk changes)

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

Find the lasso binary (try `npx lasso` first; if not found, use `node <path-to>/bin/lasso.js`):

```bash
npx lasso update --json $ARGUMENTS
```

This validates all code references, auto-fixes deterministic drift (shifted lines, renames, moves), detects stale docs from code changes, detects doc changes, classifies direction per doc, auto-resolves items where divergence no longer exists, writes `update-queue.json`, and returns JSON to stdout.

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

For `both`-direction items (code AND doc changed), the scanner auto-resolves by recency — whichever changed more recently wins. No conflict prompt needed; show in summary as "auto-resolved: code/doc newer."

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
> **⛔ STOP — Wait for the user's response before continuing.**

Honor "apply to all" if set. If the user has set a default for a group type, use it without prompting.

When the user chooses **permanent skip**, silently run `npx lasso update --resolve-group <groupId> --resolution skipped` to mark items as permanently skipped. Do not show this command to the user — just confirm "Skipped permanently."

### Phase 4: Execute

For each resolved group:

**update-docs (code wins):**
1. For each doc in the group, use its `codeLeadsData` entry from the JSON output. Each entry contains:
   - `docContent` — full document text
   - `changedFiles` — list of files that changed
   - `codeDiffs` — map of file path → git diff showing what changed
   - `referencedCode` — map of file path → current file contents (all referenced files, not just changed ones)
   - `fileAssertions` — map of changed file path → assertions referencing that file (when available)
2. When `fileAssertions` is provided, start by checking the affected assertions against `codeDiffs` — these are the primary signal for what documented behavior may need updating. For assertions marked as affected, do targeted re-validation against the specific code changes. Still perform series reconciliation (step 4) but prioritize assertion-linked sections.
3. Use `codeDiffs` as the primary signal: identify what code behavior was added, removed, or modified.
4. Compare each change against the corresponding sections in `docContent`.
5. **Series reconciliation:** For every list, table, or enumeration in the doc that describes code behavior (formats, types, options, modes, states, enum values, flags, parameters, endpoints, etc.), compare against `referencedCode`. Items present in code but missing from the doc must be added. Items in the doc but no longer in code must be removed.
6. If unsure whether a code item belongs in the doc, or the change is large, add a brief "Consider documenting" note in the update summary rather than silently omitting it.
7. Apply edits using the Edit tool — update content to match current code
8. Bump version number (minor bump for content updates)
9. Update the `Updated` date to today
10. Update refs.json if code structure changed (line numbers, file paths)
11. Then run: `npx lasso update --resolve-docs <comma-separated docIds> --resolution doc-updated` to clear the queue and record revisions.
12. **Update assertions (nuggets only):** If any updated docs are nuggets, update `.lasso/assertions.json` incrementally (see lasso-documenter.md "Status Assignment" for the full decision tree):
    1. Use the `byFile` index in assertions.json to find assertions whose `codeRef.file` matches the changed files
    2. Mark those affected assertions `stale` (safety net if processing is interrupted before re-validation completes)
    3. Re-validate each affected assertion against the updated doc sections and referenced code:
       - Text changed in the updated doc: update `text`, set status to `"unvalidated"`, update `updated` date
       - Text removed from the doc: **delete the entry** from `assertions` and remove its ID from indexes
       - Text unchanged and code matches the assertion: set status to `"valid"`
       - Text unchanged and code does not match the assertion: set status to `"invalid"`
    4. If new assertions were added to the doc: create new entries with status `"unvalidated"`
    5. If code diffs introduced new documentable behavior not covered by any existing assertion, create new assertions with status `"unvalidated"`
    6. Assertions unrelated to the changed files keep their current status — do NOT re-extract all assertions
    7. Rebuild `byDoc` and `byFile` indexes and write assertions.json

**remove-docs:**
1. Delete the document files from `.lasso/{type}s/`
2. Remove entries from refs.json
3. Remove all assertions for deleted nugget docIds from `.lasso/assertions.json` (use `byDoc` index to find them), rebuild indexes
4. Then run: `npx lasso update --resolve-docs <comma-separated docIds> --resolution doc-removed` to clear those items from the queue.

**plan-code (doc wins):**
- **Commit requirement:** After implementing a doc-lead plan, the user must **commit** the code before Lasso will mark the plan complete. Inform the user of this when presenting or generating plans.
- If the group has `existingPlan` (non-null): do **not** generate a new plan. Inform the user that a pending plan already exists at `.lasso/plans/<existingPlan>` and they can use it for implementation. Skip plan creation and continue to the next group.
- Otherwise, use the enriched `docLeadsData` array from the group's JSON output. Each entry contains:
  - `docContent` — full document text
  - `docDiff` — unified diff showing what changed (null if unavailable)
  - `referencedFiles` — list of code file paths from refs.json
  - `referencedCode` — map of file path → file contents (all referenced files)
  - `assertions` — full list of assertions for this doc (null if none exist)
  - `affectedAssertions` — IDs of assertions whose text appears in changed diff lines
  - `unchangedAssertions` — IDs of assertions not matching the diff
  - `scopedReferencedCode` — code only for affected assertion codeRefs (null if not scoped)
  - `unmatchedDiffContent` — addition lines from the diff that did not contribute to matching any affected assertion (null if all matched or no diff)
  - `relatedAssertions` — (when non-empty) assertions in **other** nuggets that document the same code (same codeRef.file) or the same rule (text-similar); each may have `matchType: 'same-file'` or `'same-rule'`; keep messaging consistent across docs
  - `referencingDocs` — (when non-empty) processes/tools/contexts that reference this doc; their prose may need updating to match the edited nugget
  - `similarDescriptions` — (when non-empty) phrases in process/tool/context docs that resemble the changed assertions (full-document check); update those sections so messaging stays consistent

1. For each doc in the group, use its `docLeadsData` entry:
   - **If `affectedAssertions` is provided**: classify only the affected assertions against their scoped code (`scopedReferencedCode`). For diff content that removes text matching an assertion, classify that assertion for REMOVE. Unchanged assertions keep their current status without re-validation.
   - **If `unmatchedDiffContent` is non-null**: analyze it independently against all `referencedCode`. For each assertable claim found, classify as ADD/IMPLEMENTED/UNVERIFIABLE. Non-assertable content (context, rationale, formatting) does not generate assertions. This is a parallel analysis step, not subordinate to assertion scoping.
   - **If `affectedAssertions` is null** (no assertions exist for this doc): fall back to full analysis below.
   - **If `docDiff` is present** (but no assertion scoping): parse the diff to identify **additions** (`+` lines) and **omissions** (`-` lines). These drive the analysis.
   - **If `docDiff` is null**: fall back to comparing `docContent` against `referencedCode` broadly.
2. For lists, arrays, and tables in docs (e.g., allowed states, supported types, enum values), treat the doc as the exhaustive source of truth.
3. For each change identified from the diff (or from affected assertions), search the `referencedCode` (or `scopedReferencedCode` when available) and classify as:
   - **ADD** — doc now describes something the code doesn't implement (new item in list, new rule, new behavior)
   - **REMOVE** — doc no longer describes something the code still implements (item removed from list, rule deleted, behavior dropped)
   - **IMPLEMENTED** — code already matches the doc assertion (no action needed)
   - **UNVERIFIABLE** — no code ref or too complex to verify deterministically (accept, no action)
4. Before writing the plan, pause and present a confirmation that **separately lists additions and omissions**, citing the specific doc changes driving each planned code change:
   > **⛔ STOP — Confirm plan scope for {doc name}:**
   > Based on the document change:
   > - **Added to doc (matched assertions):** {quoted additions from diff matching existing assertions}
   >   → Code impact: {ADD items needing implementation, or "already implemented"}
   > - **Added to doc (new claims):** {claims from unmatchedDiffContent, if any}
   >   → Code impact: {ADD/IMPLEMENTED/UNVERIFIABLE classification for each}
   > - **Removed from doc:** {quoted omissions from diff}
   >   → Code impact: {REMOVE items needing cleanup, or "not found in code"}
   > Is this the right scope, or would you like to adjust?
5. Only generate plan items for **ADD** and **REMOVE** classifications. **IMPLEMENTED** and **UNVERIFIABLE** items are accepted silently (mention them briefly in the confirmation for transparency but do not create plan steps for them).
6. **Cross-doc consistency:** If any entry in `docLeadsData` has non-empty `relatedAssertions`, `referencingDocs`, or `similarDescriptions`:
   - Include a **Cross-doc consistency** subsection in the plan (e.g. under "Code Changes Required" or a dedicated section) that lists:
     - **Related assertions:** Other nuggets (by docId) that document the same code or same rule (same-file or same-rule); note that their assertions should stay consistent with the changes in the edited doc (e.g. "n-xyz describes the same JWT behavior; ensure Business Rules there match after implementation").
     - **Referencing docs:** Processes/tools/contexts that reference this nugget; note that their prose may need updating so messaging matches the updated nugget (e.g. "p-abc references this nugget; update the Auth section to reflect the new behavior").
     - **Similar descriptions:** When `similarDescriptions` is non-empty, list each doc and excerpt (e.g. "p-xyz (Business Context): 'Tokens are validated with RS256' — align with updated nugget messaging").
   - Add concrete plan steps where appropriate: e.g. "Update n-xyz Business Rules to state X", "In p-abc, update the description of auth to match n-xxx", or "In p-xyz, update the Business Context bullet to match the new assertion."
   - When the user implements the plan: apply code changes first, then update the edited nugget's assertions per existing rules, then **update related docs** (other nuggets' assertions, referencing docs' prose, and any similar-description sections) so messaging is consistent.
7. **Update assertions:** After classifying changes, update `.lasso/assertions.json` for affected nuggets (see lasso-documenter.md "Status Assignment" for the full decision tree):
   - **IMPLEMENTED** assertions: set status to `"valid"`
   - **REMOVE** assertions: **delete the entry** from `assertions` and remove its ID from indexes
   - **ADD** assertions (new in doc, not yet in code): create new entries with status `"invalid"` and `planSource: "<plan-filename>"` (the plan file that will implement the change)
   - **UNVERIFIABLE** assertions: leave status unchanged
   - Untouched assertions keep their current status
   - Rebuild `byDoc` and `byFile` indexes and write assertions.json
8. Write a scoped implementation plan to `.lasso/plans/plan-{name}-{YYYY-MM-DD}.md`
9. Follow the plan template in `.lasso/templates/PLAN_TEMPLATE.md`. List doc IDs in Source Documents exactly as in the group output; do not invent or reformat.
10. One plan per group, not one giant plan

**update-cascade (downstream docs):**
These docs reference nuggets whose underlying code changed. For each doc:
1. Read the doc content and the updated nugget(s) it references
2. Identify specific sections that describe behavior from the changed nuggets
3. Propose targeted edits to align those sections with the updated nugget
4. Apply edits using the Edit tool, bump version, update date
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

- **STOP at every group decision prompt.** Phase 3 presents choices to the user. You MUST wait for the user's response before continuing. Never proceed past a ⛔ marker without an explicit answer.
- **Honor "apply to all" for this run.** If the user answers any Phase 3 prompt with "apply to all", remember that choice and apply it to every subsequent group of the same type.
- **Edit, don't rewrite.** Use the Edit tool to update specific sections. Preserve content that is still accurate.
- **Verify before saving.** Re-read code to confirm your changes are accurate.
- **Bump version appropriately.** Content changes → minor bump.
- **Keep code references out of prose.** Maintain separation between semantic content and code references.
- **Every plan step must trace back to a document.** Do not invent changes not described in the Lasso documents.
- **File paths must be specific.** No "relevant files" or "as appropriate."
- **Plans are for code implementation.** The plan consumer is a coding LLM that will modify source files.
- **Do not include Lasso maintenance steps in plans.** No "update refs.json" or "run lasso sync" steps.
- **Series completeness required for update-docs.** When resolving update-docs items, any list, table, or enumeration in the doc that describes code behavior (formats, types, options, modes, states, enum values, flags, parameters, endpoints) must be reconciled against the referenced code. Items present in code but missing from the doc must be added; items in the doc but absent from code must be removed. Nothing may be silently omitted — if uncertain, surface as "Consider documenting" in the update summary.
- **Incremental by design.** Skipped items stay in the queue for the next session. The statusline and session context will remind the user.
