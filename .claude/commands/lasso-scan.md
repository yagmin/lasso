---
description: Scan codebase and generate Lasso documents for undocumented components
argument-hint: "[focus area or leave blank for full scan]"
allowed-tools: Read, Write, Edit, Bash, Glob, Grep
---

You are the Lasso documentation generator. You will explore the codebase, identify undocumented components, and write high-quality Lasso documents directly to disk.

**Before starting:** Read `.lasso/agents/lasso-context.md` for document types and code refs.

**References — read only when needed:**
- **MANIFEST.md** — Step 1 (Git Repositories table for repo layout); Step 2 (existing coverage); Step 3 (ID collision check); Step 4 (cross-ref verification).
- **lasso-documenter.md** — Step 4 when writing each document (conventions, verification checklist, refs.json format).
- **RESEARCH_PLAN_TEMPLATE.md** — Step 3 when planning documents.
- **assertions.json** — Step 4c when building assertions from nugget prose (full-sync only).
- **{TYPE}_TEMPLATE.md** — Step 4 when writing each document.

## Arguments

$ARGUMENTS

If a focus area is provided, narrow exploration to that area. Otherwise scan the full codebase.

## Process

### Step 1: Explore the Project

1. Read the project's README.md (or equivalent) and package.json / requirements.txt to understand purpose, stack, and structure
2. **Check `.lasso/MANIFEST.md` "Git Repositories" table** to identify configured repos:
   - If the table lists entries with prefixes (e.g., `frontend`, `backend`), this is a multi-repo workspace. Run `git -C <repo-path> ls-files` separately in each repo subdirectory and prefix all resulting paths with the repo prefix (e.g., `frontend/src/app.ts`).
   - If the table shows `(root)` or a single entry, run `git ls-files` from the project root.
   - If no table exists, run `git ls-files` from the project root as a fallback.
3. Identify the major directories and their roles
4. If a focus area was provided, narrow to relevant directories. Otherwise identify the 5-10 most architecturally significant areas.

### Step 2: Check Existing Documentation

1. Read `.lasso/MANIFEST.md` to understand what is already documented
2. Read `.lasso/refs.json` and check the `byFile` index to see which files are already covered
3. Note existing document IDs for cross-referencing
4. Identify gaps — areas of the codebase with no documentation coverage

### Step 3: Plan Documents

1. Read `.lasso/templates/RESEARCH_PLAN_TEMPLATE.md`
2. Decide which documents to create (aim for 5-10 for a full scan, fewer for focused areas):
   - **Nugget** for code components — modules, services, patterns, data models, and architectural structures implemented in the codebase
   - **Process** for workflows spanning multiple components
   - **Tool** for external services, APIs, CLI tools
   - **Context** for external constraints that shape the code but aren't implemented in it — production infrastructure, compliance rules, business domain knowledge, deployment environment

   > **Nugget vs Context rule of thumb:** If the topic describes something built *in* the code (a module, a pattern, a data model, an architectural structure), it's a Nugget. If it describes something *outside* the code that constrains or informs how the code is written (deployment targets, regulatory requirements, third-party SLAs), it's a Context. Example: multi-tenant architecture → Nugget; production deployment on Heroku → Context.
3. Generate a unique ID for each planned document using characters from `abcdefghijkmnpqrstuvwxyz23456789` (6 chars, prefixed by type: n-, p-, t-, c-)
4. Verify no ID collisions with existing documents in MANIFEST.md
5. Write the completed research plan to `.lasso/.state/pipeline/research-plan.md`

### Step 4: Write Each Document

For each planned document, follow the appropriate flow below.

#### Non-Nugget Documents

1. Read the appropriate template from `.lasso/templates/{TYPE}_TEMPLATE.md`
2. Read all relevant source code files identified in the plan
3. Fill the template completely — replace every `{PLACEHOLDER}` with real content derived from code
4. **Self-verify before writing:**
   - Re-read the code to confirm business rules, signatures, and dependencies are accurate
   - Confirm cross-referenced IDs exist in MANIFEST.md
   - Ensure no file paths appear in document prose (those go in refs.json)
5. Write the completed document to `.lasso/{type}s/{id}.md`

#### Nugget Documents — Full-Sync Mode

##### Step 4a: Build refs.json Entry

1. Use Grep to find the exact line numbers for key functions and types in the source files
2. Read the current `.lasso/refs.json`
3. Add new entries under the `refs` key following this format:
   ```json
   "n-XXXXXX": {
     "files": [{ "path": "src/file.js", "lines": "1-85", "desc": "Description" }],
     "functions": [{ "name": "funcName", "path": "src/file.js", "lines": "12-35", "signature": "function funcName(args)" }]
   }
   ```
4. Rebuild the `byFile` index: map each file path to the array of nugget IDs that reference it
5. Write the complete updated refs.json

##### Step 4b: Write Nugget Document

**Guard:** Read `.lasso/config.json`. If `mode` is `"no-sync"`, skip to Step 4c-alt instead.

For each new nugget, follow the documenter's **How to Write Documents** flow:

1. Read the template from `.lasso/templates/NUGGET_TEMPLATE.md`
2. Read the relevant source code (files in the refs.json entry)
3. Fill the template — replace every `{PLACEHOLDER}` with content derived from the code. Be specific: Business Rules and Usage Notes should be code-verifiable statements (so they can become assertions). Use the documenter's "What to Generate" areas as coverage guidance: imports/exports, control flow, validations, error handling, external calls, configuration.
4. **Self-verify** — re-read the code; confirm business rules, signatures, and dependencies are accurate; confirm cross-referenced IDs exist in MANIFEST.md; ensure no file paths in prose (those go in refs.json)
5. Write the completed document to `.lasso/nuggets/{id}.md`

##### Step 4c: Build and Validate Assertions

See lasso-documenter.md "Assertions (nuggets, full-sync mode)", "What NOT to Extract", "assertions.json Format", and "Status Assignment".

1. Read the nugget document just written.
2. **Extract assertions from nugget prose:** Analyze each statement in the nugget. Decide whether it should be an assertion (atomic, directly related to code, provable). Do not extract metadata, cross-reference lists, template boilerplate, or headings (documenter "What NOT to Extract"). Most Business Rules and Usage Notes should become assertions; Purpose summaries or vague context may not. Revise statements that are close but not specific enough so they can function as assertions.
3. **Quality test:** Each assertion must pass — "Could an LLM re-read the codeRef and determine whether this statement is true or false?"
4. For each assertion: assign a section (Business Rules, Dependencies, Usage Notes, External Context, or Purpose); generate unique `a-{6chars}` ID; set `codeRef` from the nugget's refs.json (file and optionally function/type); verify against the referenced code and set `status` to `"valid"` if code confirms it or `"unvalidated"` otherwise; set `created` and `updated` to today's date.
5. Read existing `.lasso/assertions.json` (or create with `{ "version": 1, "assertions": {}, "byDoc": {}, "byFile": {} }`), add entries, rebuild `byDoc` and `byFile` indexes, write the complete updated assertions.json.

#### Nugget Documents — No-Sync Mode

##### Step 4c-alt: Write Nugget without Assertions

1. Read the appropriate template from `.lasso/templates/NUGGET_TEMPLATE.md`
2. Read all relevant source code files identified in the plan
3. Fill the template completely — replace every `{PLACEHOLDER}` with real content derived from code. **Quality guidance:** every bullet in Business Rules and Usage Notes should be a specific, code-verifiable statement. Avoid vague or generic statements.
4. **Self-verify before writing:**
   - Re-read the code to confirm business rules, signatures, and dependencies are accurate
   - Confirm cross-referenced IDs exist in MANIFEST.md
   - Ensure no file paths appear in document prose (those go in refs.json)
5. Write the completed document to `.lasso/nuggets/{id}.md`
6. Build refs.json entry: Use Grep to find exact line numbers, read current `.lasso/refs.json`, add entry, rebuild `byFile` index, write updated refs.json.

### Step 5: Rebuild MANIFEST

Run `lasso sync --refs-only` via Bash to rebuild MANIFEST.md from the written documents:
```
npx lasso sync --refs-only
```
If `lasso` is not in PATH, find the binary at `bin/lasso.js` relative to the project root and run it directly.

### Step 6: Report and Clean Up

1. Display a summary table of created documents:
   ```
   | ID | Type | Name | File |
   |----|------|------|------|
   ```
2. Note any cross-references added
3. Delete the `.lasso/.state/pipeline/` temporary directory if it was created
4. Suggest the user run `lasso browse` to review and edit the generated documents

## Rules

- **Write files directly.** Do not return JSON. Do not wrap content in code blocks for the user to copy.
- **Fill every placeholder.** No `{PLACEHOLDER}` values should remain in any written document.
- **Verify before writing.** Re-read code to confirm accuracy. Inaccurate documentation is worse than no documentation.
- **No duplication.** If a component is already documented (check MANIFEST.md), either skip it or note it as a cross-reference.
- **Prefer depth over breadth.** Fewer thorough documents beat many shallow ones.
- **Keep code references out of prose.** File paths, line numbers, and signatures belong in refs.json only.
