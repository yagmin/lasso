---
name: lasso-find-usage
description: When and how to use "lasso find" to get context around code.
---

# Lasso Find Usage

Follow this guidance to efficiently locate relevant documentation during coding sessions.

## When to run `lasso find`

- **By file:** When you read or edit a source file and do not have Lasso doc context (e.g. no PreToolUse-injected summary in Claude Code). Run `lasso find --file <relative-path>`.
- **By topic:** When the user asks about a concept, feature, or area (e.g. "how does auth work?"). Run `lasso find <query>`.
- **By related doc:** When you have a doc ID and need related constraints or flows. Run `lasso find --related <id>`.
- **By section:** When you need targeted detail from one section of a document (e.g. business rules, dependencies, error handling) without loading the full doc. Run `lasso find --doc <id> --sections` to list available sections, then `lasso find --doc <id> --section "<name>"` to read just that section.

## How to use results

Prefer summaries from `lasso find` output. Use `--section` for targeted reads when you need specific detail (lower token cost than reading the full file). Only read full `.lasso/nuggets/<id>.md`, `.lasso/processes/<id>.md`, etc. when you need detail beyond what summaries and sections provide.

## Efficiency

- **Cache per session** — Do not re-run the same lookup (same path, query, or id) in the same session.
- Use `lasso find ... --json` when you need to parse results programmatically.

## When to skip

Skip the lookup if the task is trivial and unrelated to understanding the code (e.g. fixing a typo, adding a log line). If no docs are found, do not mention it.

## Read-only

Do not modify `.lasso/` files unless the user explicitly asks via a Lasso command (e.g. `/lasso-generate`, `/lasso-update`).
