# Lasso Usage

This guide walks through how to use Lasso with either **Claude Code** or **Cursor**.

---

## Quickstart

The fastest way to get started is to generate a document base from your existing codebase, then use it as a searchable, browsable knowledge layer for your LLM sessions.

### Step 1: Generate initial document(s)

You can run a broad scan to generate 5-10 documents across all major areas of your codebase:

```
/lasso-scan
```

Or focus on a specific area:

```
/lasso-scan authentication and session management
/lasso-scan payment processing flow
```

For a specific component you know you want documented:

```
/lasso-generate the job queue and background task system
/lasso-generate the external Stripe payment integration
```

### Step 2: Navigate and search

To view and edit Lasso docs, Lasso spins up a small web server at `localhost:8383`:

```bash
lasso browse  # from CLI, open the document browser at localhost:8383
```

From here, you can easily read, navigate and alter any generated documents. You can also create new documents directly or delete ones you no longer want. You can set documents to **draft** in the browser so they are excluded from context injection until you set them to active; see the GUIDE in `.lasso/` for details.

### Step 3: Update changes *(full-sync only)*

> This step only applies in full sync mode (chosen during lasso init). In no sync mode, skip to the next section.

Lasso is more than a document store, as it maintains *context-aware documentation*. After any changes to either docs or code, you can run `/lasso-update` to trigger the syncing process.

Syncing is entirely optional, but fully-synced documents provide the most value for dynamic context, as Lasso maintains direct references to lines of code. `/lasso-update` can become token intensive, since it examines both doc and code changes, resolves clear updates automatically, and surfaces questions to the user through an interactive process.

To update your Lasso code references cheaply, run `lasso sync` from the CLI. This updates shifting code references without using LLMs. It does not analyze any conceptual changes, but Lasso's dynamic context is smart enough to ignore stale documentation when it disagrees with the code.

See [HOW_LASSO_UPDATE_WORKS.md](HOW_LASSO_UPDATE_WORKS.md) for more details.

---

## No-sync mode (default)

Lasso defaults to no sync: no code references or staleness tracking. What's available in no sync mode:

- `lasso find <query>` — keyword search across doc names, keywords, summaries
- `lasso find --related <id>` — cross-reference graph traversal
- `/lasso-generate` — generate a new Lasso document for a specific area
- `/lasso-scan` — scan the codebase and generate multiple documents
- `lasso browse` — open the document browser at localhost:8383
- Session orientation index (doc counts, keywords, search instructions)
- Intent ranking (top docs matched to your first prompt)

Not available in no sync: `lasso find --file`, `/lasso-update`, `lasso update`, `lasso sync`, `lasso check`, staleness markers, and background change detection.

To enable full syncing, run `lasso init --reconfigure` and choose full sync when prompted.
