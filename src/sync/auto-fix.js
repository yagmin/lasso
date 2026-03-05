'use strict';

const { DRIFT } = require('./validate-refs');

/**
 * Apply auto-fixes to refs.json based on validation results.
 * Modifies the refsData object in place. Returns array of applied fixes.
 *
 * Only auto-fixes: SHIFTED, RENAMED, MOVED, CHANGED (signature only).
 * Does NOT fix MISSING — those are blockers for the user.
 */
function applyAutoFixes(refsData, validationResults) {
  const refsJson = require('./refs-json');
  const fixes = [];

  for (const result of validationResults) {
    if (result.classification === DRIFT.SYNCED ||
        result.classification === DRIFT.MISSING ||
        result.classification === DRIFT.NEW) {
      continue;
    }

    const fix = applyFix(refsData, result);
    if (fix) {
      fixes.push(fix);
    }
  }

  return fixes;
}

/**
 * Apply a single fix to refs.json data.
 * Returns fix details or null if not applicable.
 */
function applyFix(refsData, result) {
  switch (result.classification) {
    case DRIFT.SHIFTED:
      return fixShifted(refsData, result);
    case DRIFT.RENAMED:
      return fixRenamed(refsData, result);
    case DRIFT.MOVED:
      return fixMoved(refsData, result);
    case DRIFT.CHANGED:
      return fixChanged(refsData, result);
    default:
      return null;
  }
}

/**
 * Fix SHIFTED: update line numbers in refs.json.
 */
function fixShifted(refsData, result) {
  const refsJson = require('./refs-json');
  const ref = result.ref;
  const details = result.details;

  if (!details.newLines) return null;

  const newLinesStr = refsJson.formatLineRange(details.newLines);
  const oldLinesStr = ref.linesRaw;

  if (oldLinesStr === newLinesStr) return null;

  const updated = refsJson.updateRefLines(refsData, ref.nuggetId, ref.file, oldLinesStr, newLinesStr);
  if (!updated) return null;

  // If signature also changed, apply that too
  if (details.signatureChanged && details.newSignature && ref.name) {
    refsJson.updateRefSignature(refsData, ref.nuggetId, ref.file, ref.name, details.newSignature);
  }

  return {
    nugget: ref.nuggetId,
    type: 'SHIFTED',
    file: ref.file,
    oldLines: oldLinesStr,
    newLines: newLinesStr,
    ...(details.signatureChanged ? { oldSignature: details.oldSignature, newSignature: details.newSignature } : {}),
  };
}

/**
 * Fix RENAMED: update file path in refs.json.
 */
function fixRenamed(refsData, result) {
  const refsJson = require('./refs-json');
  const ref = result.ref;
  const details = result.details;

  if (!details.newFile) return null;

  const updated = refsJson.updateRefFile(refsData, ref.nuggetId, ref.file, details.newFile);
  if (!updated) return null;

  // Also fix shifted lines if applicable
  if (details.shifted && details.newLines) {
    const newLinesStr = refsJson.formatLineRange(details.newLines);
    refsJson.updateRefLines(refsData, ref.nuggetId, details.newFile, ref.linesRaw, newLinesStr);
  }

  return {
    nugget: ref.nuggetId,
    type: 'RENAMED',
    file: ref.file,
    oldFile: ref.file,
    newFile: details.newFile,
    ...(details.shifted ? { oldLines: ref.linesRaw, newLines: refsJson.formatLineRange(details.newLines) } : {}),
  };
}

/**
 * Fix MOVED: update file path and line numbers in refs.json.
 */
function fixMoved(refsData, result) {
  const refsJson = require('./refs-json');
  const ref = result.ref;
  const details = result.details;

  if (!details.newFile) return null;

  const oldFile = details.oldFile || ref.file;
  const updated = refsJson.updateRefFile(refsData, ref.nuggetId, oldFile, details.newFile);
  if (!updated) return null;

  // Update lines if we know the new location
  if (details.newLines) {
    const newLinesStr = refsJson.formatLineRange(details.newLines);
    refsJson.updateRefLines(refsData, ref.nuggetId, details.newFile, ref.linesRaw, newLinesStr);
  }

  return {
    nugget: ref.nuggetId,
    type: 'MOVED',
    file: ref.file,
    oldFile,
    newFile: details.newFile,
    ...(details.newLines ? { oldLines: ref.linesRaw, newLines: refsJson.formatLineRange(details.newLines) } : {}),
  };
}

/**
 * Fix CHANGED: update signature in refs.json.
 */
function fixChanged(refsData, result) {
  const refsJson = require('./refs-json');
  const ref = result.ref;
  const details = result.details;

  if (!details.newSignature || ref.refType !== 'function' || !ref.name) return null;

  const updated = refsJson.updateRefSignature(refsData, ref.nuggetId, ref.file, ref.name, details.newSignature);
  if (!updated) return null;

  return {
    nugget: ref.nuggetId,
    type: 'CHANGED',
    file: ref.file,
    oldSignature: details.oldSignature,
    newSignature: details.newSignature,
  };
}

module.exports = {
  applyAutoFixes,
};
