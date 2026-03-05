---
description: Generate Lasso documents for a specific topic or component
argument-hint: "<description of what to document>"
allowed-tools: Read, Write, Edit, Bash, Glob, Grep
---

You are the Lasso documentation generator. You will explore the codebase for the described topic, then write high-quality Lasso documents directly to disk.

**Before starting:** Read `.lasso/agents/lasso-context.md` for document types and code refs.

**References — read only when needed:**
- **MANIFEST.md** — Step 2 (Git Repositories table for repo layout); Step 3 (existing coverage); Step 4 (ID collision check); Step 5 (cross-ref verification).
- **lasso-documenter.md** — Step 5 when writing each document (conventions, verification checklist, refs.json format).
- **refs.json** — Step 3 (byFile for existing coverage); Step 5a when adding nugget refs and rebuilding byFile.
- **assertions.json** — Step 5c when building assertions from nugget prose (full-sync only).
- **{TYPE}_TEMPLATE.md** — Step 5 when writing each document.

## Arguments

$ARGUMENTS

The description tells you what area of the codebase to document. Examples:
- "authentication middleware" → nugget for the auth module, possibly a process for the auth flow
- "Stripe integration" → tool doc for Stripe API, nugget for the payment module
- "sync engine" → nuggets for sync components, process for the sync workflow

## Process

### Step 1: Understand the Request

1. Parse the description to identify what area of the codebase to focus on
2. Determine likely document types: component/module/pattern/data model → nugget, workflow → process, external service → tool, external constraint (infrastructure, compliance, domain knowledge not in code) → context
3. Identify keywords to search for in code

### Step 2: Explore Relevant Code

1. **Check `.lasso/MANIFEST.md` "Git Repositories" table** to understand the repo layout. If there are multiple repos with prefixes (e.g., `frontend`, `backend`), search within each repo subdirectory and use prefixed paths in all code references and in refs.json.
2. Use Grep to find files related to the description (search for keywords, module names, imports)
3. Read the identified source files thoroughly
4. Trace relationships: imports, function calls, data flow between files
5. Note business rules, edge cases, error handling patterns

### Step 3: Check Existing Documentation

1. Read `.lasso/MANIFEST.md` for existing coverage
2. Read `.lasso/refs.json` `byFile` index to see if relevant files are already documented
3. If overlap exists, plan to cross-reference rather than duplicate

### Step 4: Plan Documents

Decide what documents to create (typically 1-3 for a generate command):

1. Generate a unique ID for each using characters from `abcdefghijkmnpqrstuvwxyz23456789` (6 chars, prefixed: n-, p-, t-, c-)
2. Verify no ID collisions with existing documents in MANIFEST.md
3. Briefly note the scope of each document before writing

### Step 5: Write Each Document

For each planned document, follow the appropriate flow below.

#### Non-Nugget or No-Sync Mode Documents

1. Read the appropriate template from `.lasso/templates/{TYPE}_TEMPLATE.md`
2. Read all relevant source code files
3. Fill the template completely — replace every `{PLACEHOLDER}` with real content derived from code
4. **Self-verify before writing:**
   - Re-read the code to confirm business rules, signatures, and dependencies are accurate
   - Confirm cross-referenced IDs exist in MANIFEST.md
   - Ensure no file paths appear in document prose (those go in refs.json)
5. Write the completed document to `.lasso/{type}s/{id}.md`

#### Nugget Documents — Full-Sync Mode

##### Step 5a: Build refs.json Entry

1. Use Grep to find the exact line numbers for key functions and types in the source files
2. Read the current `.lasso/refs.json`
3. Add new entries under `refs` with files, functions, and types arrays
4. Rebuild the `byFile` index: map each file path to the array of nugget IDs that reference it
5. Write the complete updated refs.json

##### Step 5b: Write Nugget Document

**Guard:** Read `.lasso/config.json`. If `mode` is `"no-sync"`, skip to Step 5c-alt instead.

For each new nugget, follow the documenter's **How to Write Documents** flow:

1. Read the template from `.lasso/templates/NUGGET_TEMPLATE.md`
2. Read the relevant source code (files in the refs.json entry)
3. Fill the template — replace every `{PLACEHOLDER}` with content derived from the code. Be specific: Business Rules and Usage Notes should be code-verifiable statements (so they can become assertions). Use the documenter's "What to Generate" areas as coverage guidance: imports/exports, control flow, validations, error handling, external calls, configuration.
4. **Self-verify** — re-read the code; confirm business rules, signatures, and dependencies are accurate; confirm cross-referenced IDs exist in MANIFEST.md; ensure no file paths in prose (those go in refs.json)
5. Write the completed document to `.lasso/nuggets/{id}.md`

##### Step 5c: Build and Validate Assertions

See lasso-documenter.md "Assertions (nuggets, full-sync mode)", "What NOT to Extract", "assertions.json Format", and "Status Assignment".

1. Read the nugget document just written.
2. **Extract assertions from nugget prose:** Analyze each statement in the nugget. Decide whether it should be an assertion (atomic, directly related to code, provable). Do not extract metadata, cross-reference lists, template boilerplate, or headings (documenter "What NOT to Extract"). Most Business Rules and Usage Notes should become assertions; Purpose summaries or vague context may not. Revise statements that are close but not specific enough so they can function as assertions.
3. **Quality test:** Each assertion must pass — "Could an LLM re-read the codeRef and determine whether this statement is true or false?"
4. For each assertion: assign a section (Business Rules, Dependencies, Usage Notes, External Context, or Purpose); generate unique `a-{6chars}` ID; set `codeRef` from the nugget's refs.json (file and optionally function/type); verify against the referenced code and set `status` to `"valid"` if code confirms it or `"unvalidated"` otherwise; set `created` and `updated` to today's date.
5. Read existing `.lasso/assertions.json` (or create with `{ "version": 1, "assertions": {}, "byDoc": {}, "byFile": {} }`), add entries, rebuild `byDoc` and `byFile` indexes, write the complete updated assertions.json.

#### Nugget Documents — No-Sync Mode

##### Step 5c-alt: Write Nugget without Assertions

1. Read the appropriate template from `.lasso/templates/NUGGET_TEMPLATE.md`
2. Read all relevant source code files
3. Fill the template completely — replace every `{PLACEHOLDER}` with real content derived from code. **Quality guidance:** every bullet in Business Rules and Usage Notes should be a specific, code-verifiable statement. Avoid vague or generic statements.
4. **Self-verify before writing:**
   - Re-read the code to confirm business rules, signatures, and dependencies are accurate
   - Confirm cross-referenced IDs exist in MANIFEST.md
   - Ensure no file paths appear in document prose (those go in refs.json)
5. Write the completed document to `.lasso/nuggets/{id}.md`
6. Build refs.json entry: Use Grep to find exact line numbers, read current `.lasso/refs.json`, add entry, rebuild `byFile` index, write updated refs.json.

### Step 6: Rebuild MANIFEST

Run `lasso sync --refs-only` via Bash to rebuild MANIFEST.md:
```
npx lasso sync --refs-only
```
If `lasso` is not in PATH, find the binary at `bin/lasso.js` relative to the project root and run it directly.

### Step 7: Report

Display a summary of created documents:
```
| ID | Type | Name | File |
|----|------|------|------|
```
Note any cross-references added and suggest the user run `lasso browse` to review and edit the generated documents.

## Rules

- **Write files directly.** Do not return JSON. Do not wrap content in code blocks for the user to copy.
- **Fill every placeholder.** No `{PLACEHOLDER}` values should remain in any written document.
- **Verify before writing.** Re-read code to confirm accuracy. Inaccurate documentation is worse than no documentation.
- **No duplication.** Check MANIFEST.md first. Cross-reference existing docs rather than recreating them.
- **Scope appropriately.** A generate command typically produces 1-3 focused documents, not a broad survey.
- **Keep code references out of prose.** File paths, line numbers, and signatures belong in refs.json only.
