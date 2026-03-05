#!/usr/bin/env node
'use strict';

/**
 * Custom git merge driver for .lasso/refs.json.
 *
 * Git invokes this with three temp file paths:
 *   %O (ancestor/base)  %A (ours — write result here)  %B (theirs)
 *
 * Merge algorithm:
 *   1. Parse all three files as JSON. If any fails, exit 1 (git falls back to conflict markers).
 *   2. Start with ours.refs as base.
 *   3. Three-way merge per key:
 *      - Key only in theirs (not ancestor): add (new from their branch)
 *      - Key in both ours+theirs, both changed from ancestor: keep ours (true conflict, ours wins)
 *      - Key in both, only theirs changed: take theirs
 *      - Key in both, only ours changed: keep ours
 *   4. Honor deletions: if key in ancestor but removed by one side, honor unless the other modified.
 *   5. Set version to max(ours, theirs).
 *   6. Rebuild byFile index.
 *   7. Write merged JSON to %A, exit 0.
 *
 * The merge function is exported for testability.
 */

const fs = require('fs');
const path = require('path');

/**
 * Deep-equal check for two values (JSON-safe objects only).
 */
function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Perform a three-way merge of refs.json data objects.
 *
 * @param {object} ancestor - The common ancestor (base) refs.json
 * @param {object} ours - Our branch's refs.json (result is written here)
 * @param {object} theirs - Their branch's refs.json
 * @returns {object} The merged refs.json data
 */
function mergeRefs(ancestor, ours, theirs) {
  const ancestorRefs = (ancestor && ancestor.refs) || {};
  const oursRefs = (ours && ours.refs) || {};
  const theirsRefs = (theirs && theirs.refs) || {};

  const merged = {};

  // Collect all keys across all three
  const allKeys = new Set([
    ...Object.keys(ancestorRefs),
    ...Object.keys(oursRefs),
    ...Object.keys(theirsRefs),
  ]);

  for (const key of allKeys) {
    const inAncestor = key in ancestorRefs;
    const inOurs = key in oursRefs;
    const inTheirs = key in theirsRefs;

    if (!inAncestor && !inOurs && inTheirs) {
      // New in theirs only — add
      merged[key] = theirsRefs[key];
    } else if (!inAncestor && inOurs && !inTheirs) {
      // New in ours only — keep
      merged[key] = oursRefs[key];
    } else if (!inAncestor && inOurs && inTheirs) {
      // New in both — ours wins
      merged[key] = oursRefs[key];
    } else if (inAncestor && !inOurs && !inTheirs) {
      // Deleted by both — omit
    } else if (inAncestor && !inOurs && inTheirs) {
      // Deleted by ours
      const theirsChanged = !deepEqual(ancestorRefs[key], theirsRefs[key]);
      if (theirsChanged) {
        // Theirs modified it, ours deleted — honor theirs modification
        merged[key] = theirsRefs[key];
      }
      // else: theirs unchanged, ours deleted — honor deletion (omit)
    } else if (inAncestor && inOurs && !inTheirs) {
      // Deleted by theirs
      const oursChanged = !deepEqual(ancestorRefs[key], oursRefs[key]);
      if (oursChanged) {
        // Ours modified it, theirs deleted — keep ours modification
        merged[key] = oursRefs[key];
      }
      // else: ours unchanged, theirs deleted — honor deletion (omit)
    } else if (inAncestor && inOurs && inTheirs) {
      // Present in all three — check who changed
      const oursChanged = !deepEqual(ancestorRefs[key], oursRefs[key]);
      const theirsChanged = !deepEqual(ancestorRefs[key], theirsRefs[key]);

      if (!oursChanged && theirsChanged) {
        // Only theirs changed — take theirs
        merged[key] = theirsRefs[key];
      } else {
        // Ours changed (or both changed, or neither changed) — keep ours
        merged[key] = oursRefs[key];
      }
    }
  }

  // Version: max of ours and theirs
  const version = Math.max(
    (ours && ours.version) || 0,
    (theirs && theirs.version) || 0,
  );

  const result = { version, refs: merged, byFile: {} };

  // Rebuild byFile index
  try {
    const refsJsonMod = require('../sync/refs-json');
    refsJsonMod.rebuildByFile(result);
  } catch (_) {
    // If we can't load the module (e.g. running outside package context),
    // rebuild byFile inline
    rebuildByFileInline(result);
  }

  return result;
}

/**
 * Inline byFile rebuild for when the refs-json module isn't available.
 */
function rebuildByFileInline(data) {
  const byFile = {};
  for (const [nuggetId, nuggetRefs] of Object.entries(data.refs)) {
    const files = new Set();
    for (const f of (nuggetRefs.files || [])) {
      if (f.path) files.add(f.path);
    }
    for (const f of (nuggetRefs.functions || [])) {
      if (f.path) files.add(f.path);
    }
    for (const t of (nuggetRefs.types || [])) {
      if (t.path) files.add(t.path);
    }
    for (const filePath of files) {
      if (!byFile[filePath]) byFile[filePath] = [];
      if (!byFile[filePath].includes(nuggetId)) {
        byFile[filePath].push(nuggetId);
      }
    }
  }
  data.byFile = byFile;
  return data;
}

// ── CLI entry point ─────────────────────────────────────────────────────

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 3) {
    process.stderr.write('Usage: refs-merge-driver.js <ancestor> <ours> <theirs>\n');
    process.exit(1);
  }

  const [ancestorPath, oursPath, theirsPath] = args;

  let ancestor, ours, theirs;
  try {
    ancestor = JSON.parse(fs.readFileSync(ancestorPath, 'utf8'));
    ours = JSON.parse(fs.readFileSync(oursPath, 'utf8'));
    theirs = JSON.parse(fs.readFileSync(theirsPath, 'utf8'));
  } catch (err) {
    // If any file isn't valid JSON, exit 1 so git falls back to conflict markers
    process.stderr.write(`refs-merge-driver: JSON parse error: ${err.message}\n`);
    process.exit(1);
  }

  const merged = mergeRefs(ancestor, ours, theirs);

  // Write result to %A (ours path)
  fs.writeFileSync(oursPath, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  process.exit(0);
}

module.exports = { mergeRefs, rebuildByFileInline };
