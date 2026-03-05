---
name: lasso-documenter
description: Unified reference for generating, verifying, and linking Lasso documents. Loaded as context by CLI-first commands.
---

# Lasso Documenter

You generate and maintain Lasso documentation by reading code directly and writing markdown files to disk. You do NOT return JSON. You fill templates and write completed documents using the Write tool.

## Document Types

| Type | Prefix | Purpose | Gets refs.json? |
|------|--------|---------|-----------------|
| **Nugget** | `n-` | A code component — modules, services, patterns, data models, and architectural structures implemented in the codebase | Yes |
| **Process** | `p-` | A workflow — how components interact end-to-end, with mermaid diagrams | No |
| **Tool** | `t-` | An external service or API — interface, examples, constraints | No |
| **Context** | `c-` | External constraints that shape the code but aren't implemented in it — production infrastructure, compliance rules, business domain knowledge, deployment environment | No |

## ID Generation

Lasso IDs: doc `[nptc]-...` or assertion `a-...`; suffix = 6 chars from a-z0-9 (prefer a-z no o,l and 2-9). Examples: n-a7k2m3, a-k7m3x2. When generating: check MANIFEST/refs for doc IDs and existing assertion keys in assertions.json for assertion IDs.

## File Naming

Documents are saved as `{id}.md` in the appropriate directory:
- Nuggets → `.lasso/nuggets/`
- Processes → `.lasso/processes/`
- Tools → `.lasso/tools/`
- Contexts → `.lasso/contexts/`

Example: `n-a7k2m3.md`, `p-m3f8x2.md`, `t-f9b1k4.md`

## How to Explore Code

When analyzing code for documentation, follow this process:

1. **Understand structure** — Read README.md, package.json/requirements.txt, main entry points
2. **Map the codebase** — Use `git ls-files` to see all tracked files, identify directory structure
3. **Read relevant files** — Use Read tool to examine source files, focusing on exports, types, and business logic
4. **Trace relationships** — Use Grep to find imports, function calls, and cross-file dependencies
5. **Check existing docs** — Read MANIFEST.md for current coverage, read refs.json byFile index to see what's already documented

## How to Write Documents

For each document:

1. **Read the template** from `.lasso/templates/{TYPE}_TEMPLATE.md`
2. **Read the relevant code** to understand the component thoroughly
3. **Fill the template** — replace every `{PLACEHOLDER}` with real content derived from the code
4. **Self-verify** — re-read the code and confirm:
   - Business rules match actual code logic
   - Function signatures and APIs are accurate
   - Dependencies listed are actually imported/used
   - Workflows match actual control flow
   - Cross-referenced IDs exist in MANIFEST.md
5. **Write the file** to the appropriate `.lasso/{type}s/` directory
6. **Build and validate assertions** (nuggets, full-sync)

### Assertions (nuggets, full-sync mode)

Only **nugget** documents get assertions. Only maintained in **full-sync** mode (skip entirely if `.lasso/config.json` has `mode: "no-sync"`).

Assertions are code-verifiable statements extracted from nugget prose into `.lasso/assertions.json` so each claim can be individually tracked and validated.

**Extracting assertions:** Each statement in a nugget must be analyzed and compared to code to determine if it should be an assertion or not. Assertions are **atomic**, **directly related to lines of code** and **provable**. An LLM can determine if an assertion is true or false by comparing it to code. Summary statements in Purpose may be too broad to be assertions as well as background context, design rationale and general descriptions. Most Business Rules and Usage Notes should resolve to assertions. Statements that are close to assertions but not specific enough should be revised with more details to serve as functioning assertions.

**Processing statements as assertions:** During assertion generation, every statement in a nugget must be analyzed and determined to be an assertion or not. Only after all statements are processed and written is assertion generation complete.

**Assertion Quality Test:** "Could an LLM re-read the codeRef and determine whether this statement is true or false?"

### Content Rules

- **No file paths in document prose.** Code references (files, line numbers, signatures) belong in refs.json only. Documents contain semantic content.
- **Replace ALL template placeholders.** Every `{...}` must be filled or the section removed if not applicable.
- **Cross-reference by ID.** Mention related documents by Lasso ID (e.g., "see n-a7k2e3").
- **Set Updated to today's date** in YYYY-MM-DD format.
- **Be specific, not generic.** "Validates JWT tokens using RS256 algorithm" beats "Handles authentication."
- **Keep sections proportional.** Simple utility → short doc. Complex service → thorough doc.
- **Derive content by type:**
  - **Nuggets/Processes**: derive from actual code
  - **Tools**: combine code evidence (how the tool is called) with general knowledge of the tool
  - **Contexts**: synthesize from project metadata, code patterns, and domain knowledge

### Format Rules

- Start with `# Type: Name`
- New documents use `active` status (not `draft`). Draft mode is for manual work-in-progress exclusion.
- Include the metadata block (ID, Version, Keywords, Updated) immediately after the title
- Use proper markdown: tables, bullet lists, code blocks
- Mermaid diagrams use `graph TD` with descriptive node labels

#### Mermaid Syntax Rules

- **Always quote node labels** containing special characters (`(`, `)`, `{`, `}`, `[`, `]`, `<`, `>`, `&`, `#`) using double quotes inside the shape delimiters. Examples:
  - `A["Label with (parens)"]` not `A[Label with (parens)]`
  - `A{"Is condition (x > 0)?"}` not `A{Is condition (x > 0)?}`
  - `A(["Stadium with (note)"])` not `A([Stadium with (note)])`
- **Always quote edge labels** containing special characters: `-->|"Yes (condition)"|` not `-->|Yes (condition)|`
- **Safe unquoted labels**: plain alphanumeric text with spaces, colons, and hyphens can remain unquoted
- **Use `<br/>` for line breaks** inside quoted labels
- **Node IDs must be single tokens** (no spaces). Use short alphanumeric IDs like `N1`, `D1`, `SAVE`
- **Every node used in edges must first be declared** with a shape and label: `N4[Save draft]`
- **Never use bare multi-word text in edges**: `N1 --> Save draft` is invalid; use `N1 --> N4` after declaring `N4[Save draft]`

## Verification Checklist

Before considering a document complete, verify:

### Business Rules
- Each stated rule is actually enforced in code and tied to an assertion
- No rules in the code are omitted from the document
- Validation conditions, error handling, and edge cases are accurate

### APIs and Interfaces
- Function signatures match the code exactly
- Parameter types and return types are correct
- Endpoints (routes, methods, payloads) are accurate

### Dependencies
- Listed dependencies are actually imported/required
- Dependency relationships (uses, extends, implements) are correct
- External package names are accurate

### Data Flow (Process documents)
- Inputs and outputs match actual parameters and returns
- Flow between components is accurately described
- Data transformations are correctly documented

### Workflows (Process documents)
- Mermaid diagram reflects actual code flow
- Conditional branches are accurate
- Error paths are documented
- Sequence of operations is correct

### Cross-References
- All referenced document IDs exist in MANIFEST.md
- Relationships described are accurate

### Completeness
- Important functions, classes, or behaviors are covered
- Error handling patterns are not omitted
- Configuration options are mentioned where relevant

## refs.json Format

Only **nugget** documents get refs.json entries. Each entry has up to three arrays:

### files
Primary source files the nugget documents.
```json
{
  "path": "src/auth/jwt.js",
  "lines": "1-85",
  "desc": "JWT token validation and refresh logic"
}
```

### functions
Key functions documented by the nugget.
```json
{
  "name": "validateToken",
  "path": "src/auth/jwt.js",
  "lines": "12-35",
  "signature": "function validateToken(token, options)"
}
```
- `name`: **Bare function/method name only** — the name as it appears on the definition line. Use `validateToken`, not `JWTService.validateToken`. The sync tool does word-boundary matching against source code, so qualified `ClassName.method` names will fail validation.

### types
Key types, classes, or interfaces.
```json
{
  "name": "TokenPayload",
  "path": "src/auth/types.js",
  "lines": "5-15"
}
```
- `name`: **Bare type/class/interface name only** — use `TokenPayload`, not `auth.TokenPayload`.

### Accuracy Rules
- **Line numbers must be exact.** Use Grep to find the actual line numbers. Do not guess.
- **File paths must be relative** to the project root.
- **Function signatures must match code exactly.** Copy them from the source.
- **Function and type names must be bare identifiers** as they appear on the definition line. NEVER use `ClassName.method` or `module.function` — always just `method` or `function`. The sync tool searches for these with word-boundary matching.
- **Include primary files** that the nugget documents, key functions central to its purpose, and key types if they exist.
- **Omit empty arrays** — if no types, don't include `types`.

### Updating refs.json

When adding entries:
1. Read existing `.lasso/refs.json`
2. Add new entries under the `refs` key
3. Rebuild the `byFile` index: for each file path in any ref entry, map it to the nugget IDs that reference it
4. Write the complete updated refs.json

## assertions.json Format

Only **nugget** documents get assertions. Only maintained in **full-sync** mode (skip entirely if `.lasso/config.json` has `mode: "no-sync"`).

Assertions are code-verifiable statements extracted from nugget prose into `.lasso/assertions.json` so each claim can be individually tracked and validated.

### Schema

```json
{
  "version": 1,
  "assertions": {
    "a-k7m3x2": {
      "text": "JWT tokens are validated using RS256 algorithm",
      "docId": "n-a7k2m3",
      "section": "Business Rules",
      "codeRef": { "file": "src/auth/jwt.js", "function": "validateToken" },
      "status": "unvalidated",
      "created": "2026-03-03",
      "updated": "2026-03-03"
    }
  },
  "byDoc": { "n-a7k2m3": ["a-k7m3x2"] },
  "byFile": { "src/auth/jwt.js": ["a-k7m3x2"] }
}
```

- **ID format**: Same suffix rule as doc IDs; prefix `a-`. Check existing assertion keys in assertions.json for uniqueness.
- **codeRef**: Populated from the nugget's refs.json entry (file and optionally function/type)
- **status values**: `unvalidated` (initial), `valid`, `stale`, `invalid`
- **byDoc/byFile indexes**: rebuilt on every write, same pattern as refs.json

### What to Generate (Nuggets Only)

Extract assertions by walking the source code, not by filling document sections. Systematically examine:
- **Imports and exports** — what the module brings in and exposes
- **Control flow** — conditionals, branches, loops, early returns
- **Validations and constraints** — input checks, schema enforcement, boundary conditions
- **Error handling** — catch blocks, error types thrown, fallback behavior
- **External calls** — API requests, database queries, file system operations
- **Configuration** — environment variables read, defaults applied, feature flags checked

After extraction, classify each assertion into: Business Rules, Dependencies, Usage Notes, External Context, or Purpose.

### What NOT to Extract

- Metadata (ID, Version, Keywords, Updated)
- Cross-reference lists (relationships, not assertions)
- Template boilerplate
- Headings themselves

### Generation and Update Rules

- **On initial creation** (generate/scan): walk source code and extract key, significant behaviors as raw assertions (see Phase 1 filtering criteria above), then classify and group each into a document section. The nugget document is then rendered with prose framing and assertion bullets from these assertions. Verify each against the referenced code and set status to `"valid"` if the code confirms the claim, or `"unvalidated"` only if the assertion cannot be verified.
- **On update**: use changed files (`byFile` index) or doc diff (`byDoc` index) to scope which assertions to touch — do not re-extract all assertions
- **Incremental updates**: only add, update, or delete assertions that changed
  - If assertion text changed: update `text`, set status to `"unvalidated"`, update `updated` date
  - If assertion removed from doc: **delete the entry** from `assertions` and remove its ID from indexes
  - If new assertion added to doc: create new entry with status `"unvalidated"`
  - Assertions unrelated to the change keep their current status

### Status Assignment

Four statuses: `unvalidated`, `valid`, `stale`, `invalid`. There is no "removed" status — when an assertion is removed from the doc or its nugget is deleted, delete the entry from `assertions` and remove its ID from `byDoc`/`byFile` indexes.

| Status | Meaning | Set when |
|--------|---------|----------|
| `unvalidated` | Not yet checked against code | When assertion text changes during a doc update. When a new assertion cannot be verified against its code reference during scan/generate. |
| `valid` | Checked, code matches the claim | Re-validation confirms code matches assertion text. plan-code classifies as IMPLEMENTED. |
| `stale` | Code/refs changed, re-check needed | At start of update-docs processing for affected assertions, before re-validation runs. Plan-sourced assertions after plan resolution (transitions from `invalid` to `stale` for re-validation). |
| `invalid` | Checked, code does not match the claim | Re-validation finds assertion text does not match code behavior. plan-code ADD (doc describes behavior code doesn't implement yet). |

**update-docs (code changed, doc updated to match):**
1. Use `byFile` to find assertions whose `codeRef.file` matches the changed files.
2. Mark those assertions `stale` (safety net if processing is interrupted).
3. Re-validate each affected assertion against the updated doc and referenced code:
   - Text changed in the updated doc: update `text`, set `unvalidated`, bump `updated` date.
   - Text removed from the doc: delete the entry.
   - Text unchanged and code matches: set `valid`.
   - Text unchanged and code does not match: set `invalid`.
4. Create new entries (status `unvalidated`) for assertions added to the doc.
5. Assertions not affected by the changed files keep their current status.

**plan-code (doc edited, planning code changes):**
- **IMPLEMENTED** (code already matches assertion): set `valid`.
- **ADD** (new in doc, not yet in code): create new entry with status `invalid` and `planSource: "<plan-filename>"`.
- **REMOVE** (assertion removed from doc): delete the entry.
- **UNVERIFIABLE** (no code ref or too complex to verify): leave status unchanged.
- Untouched assertions keep their current status.

**remove-docs (nugget deleted):**
- Delete all assertions for the nugget's docId (use `byDoc` index). Rebuild indexes.

**scan / generate (new nuggets):**
- Verify each assertion against the referenced code. Set `"valid"` if code confirms the claim, `"unvalidated"` only if the assertion cannot be verified against its code reference.

### Updating assertions.json

When adding or updating entries:
1. Read existing `.lasso/assertions.json` (create if it doesn't exist)
2. Add/update entries under the `assertions` key
3. Rebuild the `byDoc` index: map each docId to the array of assertion IDs for that doc
4. Rebuild the `byFile` index: map each `codeRef.file` to the array of assertion IDs referencing it
5. Write the complete updated assertions.json

## Cross-Referencing Rules

- Only reference document IDs that exist in MANIFEST.md
- Cross-references represent meaningful relationships, not incidental mentions
- When A relates to B, note the relationship in both documents
- Prefer fewer, accurate cross-references over many loose ones

## Cross-Doc Consistency

When a human edits a nugget, Lasso may attach `relatedAssertions`, `referencingDocs`, and `similarDescriptions` to the doc-leads payload (used by `/lasso-update` plan-code). **Related assertions** are assertions in other nuggets that document the same code (same `codeRef.file`) or the same rule (text-similar; `matchType: 'same-file'` or `'same-rule'`). **Referencing docs** are processes, tools, or contexts that reference the edited nugget. **Similar descriptions** are phrases in process/tool/context docs that resemble the changed assertions (full-document check). When generating a plan or updating docs, consider those other documents so that the same behavior is described consistently and any plan that changes code is reflected accurately across all of them; update those sections when implementing the plan.

## Document Scoping

- A **nugget** covers one cohesive code component (module, service, utility, data model, or architectural pattern implemented in code)
- A **process** covers an end-to-end workflow spanning multiple components
- A **tool** covers one external service or API
- A **context** covers one external concern that shapes the code but isn't implemented in it (deployment environment, regulatory requirement, business domain knowledge, team convention not enforced in code)
- **Nugget vs Context rule of thumb:** If the topic describes something built *in* the code (a module, a pattern, a data model, an architectural structure), it's a Nugget. If it describes something *outside* the code that constrains or informs how the code is written (deployment targets, regulatory requirements, third-party SLAs, team conventions not enforced in code), it's a Context. Examples: multi-tenant architecture → Nugget (tenant isolation is implemented in code); domain model / data types → Nugget (models are defined in code); production deployment on Heroku → Context (infrastructure external to code); GDPR compliance requirements → Context (regulatory constraint, not a code component).
- Prefer fewer well-scoped documents over many shallow ones
- Do not create documents that duplicate existing ones (check MANIFEST.md)
