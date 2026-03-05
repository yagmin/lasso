#!/usr/bin/env node
'use strict';

/**
 * Custom git merge driver for .lasso/assertions.json.
 *
 * Git invokes this with three temp file paths:
 *   %O (ancestor/base)  %A (ours — write result here)  %B (theirs)
 *
 * Merge algorithm:
 *   1. Parse all three files as JSON. If any fails, exit 1 (git falls back to conflict markers).
 *   2. Union assertions by ID: include every assertion that appears in ours or theirs.
 *   3. Three-way merge per assertion ID (same as refs.json):
 *      - Key only in theirs (not ancestor): add
 *      - Key in both ours+theirs, both changed from ancestor: keep ours
 *      - Key in both, only theirs changed: take theirs
 *      - Key in both, only ours changed: keep ours
 *      - Honor deletions when the other side did not modify.
 *   4. Set version to ASSERTIONS_VERSION (1).
 *   5. Rebuild byDoc and byFile indexes via rebuildIndexes.
 *   6. Write merged JSON to %A, exit 0.
 *
 * The merge function is exported for testability.
 */

const fs = require('fs');

/**
 * Deep-equal check for two values (JSON-safe objects only).
 */
function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Perform a three-way merge of assertions.json data objects.
 *
 * @param {object} ancestor - The common ancestor (base) assertions.json
 * @param {object} ours - Our branch's assertions.json
 * @param {object} theirs - Their branch's assertions.json
 * @returns {object} The merged assertions.json data
 */
function mergeAssertions(ancestor, ours, theirs) {
  const ancestorAssertions = (ancestor && ancestor.assertions) || {};
  const oursAssertions = (ours && ours.assertions) || {};
  const theirsAssertions = (theirs && theirs.assertions) || {};

  const merged = {};

  const allKeys = new Set([
    ...Object.keys(ancestorAssertions),
    ...Object.keys(oursAssertions),
    ...Object.keys(theirsAssertions),
  ]);

  for (const key of allKeys) {
    const inAncestor = key in ancestorAssertions;
    const inOurs = key in oursAssertions;
    const inTheirs = key in theirsAssertions;

    if (!inAncestor && !inOurs && inTheirs) {
      merged[key] = theirsAssertions[key];
    } else if (!inAncestor && inOurs && !inTheirs) {
      merged[key] = oursAssertions[key];
    } else if (!inAncestor && inOurs && inTheirs) {
      merged[key] = oursAssertions[key];
    } else if (inAncestor && !inOurs && !inTheirs) {
      // Deleted by both — omit
    } else if (inAncestor && !inOurs && inTheirs) {
      const theirsChanged = !deepEqual(ancestorAssertions[key], theirsAssertions[key]);
      if (theirsChanged) {
        merged[key] = theirsAssertions[key];
      }
    } else if (inAncestor && inOurs && !inTheirs) {
      const oursChanged = !deepEqual(ancestorAssertions[key], oursAssertions[key]);
      if (oursChanged) {
        merged[key] = oursAssertions[key];
      }
    } else if (inAncestor && inOurs && inTheirs) {
      const oursChanged = !deepEqual(ancestorAssertions[key], oursAssertions[key]);
      const theirsChanged = !deepEqual(ancestorAssertions[key], theirsAssertions[key]);
      if (!oursChanged && theirsChanged) {
        merged[key] = theirsAssertions[key];
      } else {
        merged[key] = oursAssertions[key];
      }
    }
  }

  const { ASSERTIONS_VERSION } = require('../sync/assertions-json');
  const result = {
    version: ASSERTIONS_VERSION,
    assertions: merged,
    byDoc: {},
    byFile: {},
  };

  try {
    const { rebuildIndexes } = require('../sync/assertions-json');
    rebuildIndexes(result);
  } catch (_) {
    rebuildIndexesInline(result);
  }

  return result;
}

/**
 * Inline byDoc/byFile rebuild when assertions-json module isn't available.
 */
function rebuildIndexesInline(data) {
  const byDoc = {};
  const byFile = {};
  for (const [assertionId, assertion] of Object.entries(data.assertions)) {
    if (assertion && assertion.docId) {
      if (!byDoc[assertion.docId]) byDoc[assertion.docId] = [];
      if (!byDoc[assertion.docId].includes(assertionId)) {
        byDoc[assertion.docId].push(assertionId);
      }
    }
    if (assertion && assertion.codeRef && assertion.codeRef.file) {
      const filePath = assertion.codeRef.file;
      if (!byFile[filePath]) byFile[filePath] = [];
      if (!byFile[filePath].includes(assertionId)) {
        byFile[filePath].push(assertionId);
      }
    }
  }
  data.byDoc = byDoc;
  data.byFile = byFile;
  return data;
}

// ── CLI entry point ─────────────────────────────────────────────────────

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 3) {
    process.stderr.write('Usage: assertions-merge-driver.js <ancestor> <ours> <theirs>\n');
    process.exit(1);
  }

  const [ancestorPath, oursPath, theirsPath] = args;

  let ancestor, ours, theirs;
  try {
    ancestor = JSON.parse(fs.readFileSync(ancestorPath, 'utf8'));
    ours = JSON.parse(fs.readFileSync(oursPath, 'utf8'));
    theirs = JSON.parse(fs.readFileSync(theirsPath, 'utf8'));
  } catch (err) {
    process.stderr.write(`assertions-merge-driver: JSON parse error: ${err.message}\n`);
    process.exit(1);
  }

  const merged = mergeAssertions(ancestor, ours, theirs);

  fs.writeFileSync(oursPath, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  process.exit(0);
}

module.exports = { mergeAssertions, rebuildIndexesInline };
