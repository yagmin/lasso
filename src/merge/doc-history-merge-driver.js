#!/usr/bin/env node
'use strict';

/**
 * Custom git merge driver for .lasso/doc-history.json.
 *
 * Git invokes this with three temp file paths:
 *   %O (ancestor/base)  %A (ours — write result here)  %B (theirs)
 *
 * Merge algorithm:
 *   1. Parse all three files as JSON. If any fails, exit 1 (git falls back to conflict markers).
 *   2. Union document IDs from ours and theirs.
 *   3. Per docId: union revisions from ours and theirs, deduplicate by revision.version (later date wins),
 *      sort by semver then date. Set currentVersion to max(ours.currentVersion, theirs.currentVersion).
 *   4. Root version = max(ours.version, theirs.version).
 *   5. Write merged JSON to %A, exit 0.
 *
 * The merge function is exported for testability.
 */

const fs = require('fs');
const { compare: semverCompare } = require('../util/semver');
const { deduplicateRevisions } = require('../sync/doc-history');

/**
 * Perform a three-way merge of doc-history.json data objects.
 *
 * @param {object} ancestor - The common ancestor (base) doc-history.json
 * @param {object} ours - Our branch's doc-history.json (result is written here)
 * @param {object} theirs - Their branch's doc-history.json
 * @returns {object} The merged doc-history.json data
 */
function mergeDocHistory(ancestor, ours, theirs) {
  const oursDocs = (ours && ours.documents) || {};
  const theirsDocs = (theirs && theirs.documents) || {};

  const allDocIds = new Set([
    ...Object.keys(oursDocs),
    ...Object.keys(theirsDocs),
  ]);

  const documents = {};

  for (const docId of allDocIds) {
    const oursDoc = oursDocs[docId];
    const theirsDoc = theirsDocs[docId];
    const oursRevisions = (oursDoc && oursDoc.revisions) || [];
    const theirsRevisions = (theirsDoc && theirsDoc.revisions) || [];
    const mergedRevisions = [...oursRevisions, ...theirsRevisions];
    const { revisions, currentVersion: maxFromRevisions } = deduplicateRevisions(mergedRevisions);

    const oursCurrent = (oursDoc && oursDoc.currentVersion) || '0.0.0';
    const theirsCurrent = (theirsDoc && theirsDoc.currentVersion) || '0.0.0';
    const currentVersion = semverCompare(oursCurrent, theirsCurrent) >= 0 ? oursCurrent : theirsCurrent;
    const finalCurrent = semverCompare(maxFromRevisions, currentVersion) > 0 ? maxFromRevisions : currentVersion;

    documents[docId] = {
      currentVersion: finalCurrent,
      revisions,
    };
  }

  const rootVersion = Math.max(
    (ours && typeof ours.version === 'number' ? ours.version : 0),
    (theirs && typeof theirs.version === 'number' ? theirs.version : 0),
  ) || 1;

  return {
    version: rootVersion,
    documents,
  };
}

// ── CLI entry point ─────────────────────────────────────────────────────

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 3) {
    process.stderr.write('Usage: doc-history-merge-driver.js <ancestor> <ours> <theirs>\n');
    process.exit(1);
  }

  const [ancestorPath, oursPath, theirsPath] = args;

  let ancestor, ours, theirs;
  try {
    ancestor = JSON.parse(fs.readFileSync(ancestorPath, 'utf8'));
    ours = JSON.parse(fs.readFileSync(oursPath, 'utf8'));
    theirs = JSON.parse(fs.readFileSync(theirsPath, 'utf8'));
  } catch (err) {
    process.stderr.write(`doc-history-merge-driver: JSON parse error: ${err.message}\n`);
    process.exit(1);
  }

  const merged = mergeDocHistory(ancestor, ours, theirs);

  fs.writeFileSync(oursPath, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  process.exit(0);
}

module.exports = { mergeDocHistory };
