---
name: lasso-context
description: LLM-oriented overview for Lasso commands — document types and code refs. Use instead of reading GUIDE.md for command workflows.
---

# Lasso Context

Use this when running Lasso commands (update, generate, scan, check).

## Document types and paths

| ID prefix | Directory   |
|-----------|-------------|
| `n-`      | `nuggets/`  |
| `p-`      | `processes/`|
| `t-`      | `tools/`    |
| `c-`      | `contexts/` |

Resolve a doc ID to a file: e.g. `n-ab3fgh` → `.lasso/nuggets/n-ab3fgh.md`.

## Code references

- Stored in `.lasso/refs.json`.
- **By document:** Look up by document ID under the `refs` section; use `files` and `functions` for paths and symbol names.
- **By file:** Use the `byFile` index to see which nugget IDs reference a given file path.
- **Multi-repo:** Paths may be prefixed (e.g. `frontend/src/auth.js`); resolve from workspace root as specified by the command you are running.

## Assertions

- Stored in `.lasso/assertions.json`. Nuggets only, full-sync only (skipped in no-sync mode).
- **By document:** Use `byDoc` index to find all assertion IDs for a given nugget doc ID.
- **By file:** Use `byFile` index to find all assertion IDs referencing a given code file path.
- Each assertion has a `status`: `unvalidated`, `valid`, `stale`, or `invalid`. When an assertion is removed from the doc or its nugget is deleted, delete the entry entirely (no "removed" status). See lasso-documenter.md "Status Assignment" for the full decision tree.
