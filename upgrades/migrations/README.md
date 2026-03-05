# Lasso upgrade migrations

Migrations run during `lasso upgrade` when crossing **boundary versions** (x.y.0). They apply in ascending order so any installed version can be safely upgraded to the current package version.

## Convention

- **One script per boundary version:** e.g. `1.0.0.js`, `1.1.0.js`. The filename is the target version (major.minor.0).
- **Discovery:** Upgrade reads this directory, parses filenames matching `(\d+)\.(\d+)\.0\.js`, and runs only those in the range `(currentVersion, newVersion]` in order.

## Migration contract

Each migration module must export:

- **`run(lassoDir, projectRoot, fromVersion, toVersion)`** — Synchronous function that performs the migration. It may throw; the upgrade command will catch and exit without copying files or updating VERSION.
- **`tier`** (optional) — `'minor'` or `'major'` for logging. Minor = infra/structure only (refs, config, renames under `.lasso/`). Major = may also modify user documents (nuggets/, processes/, tools/, contexts/, plans/).

## Rules

- **Minor migrations:** Must not modify user content (nuggets/, processes/, tools/, contexts/, plans/). Use for file renames, refs.json/config.json schema tweaks, and structural changes under `.lasso/`.
- **Major migrations:** May modify user documents. Prefer idempotent or guarded logic so re-runs do not corrupt data.

## Example

Add a `1.0.0.js` (or next boundary) when a release needs structural changes; until then, upgrade only copies infra and updates VERSION.
