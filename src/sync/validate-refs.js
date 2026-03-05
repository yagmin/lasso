'use strict';

const fs = require('fs');
const path = require('path');
const gitOps = require('./git-ops');

/**
 * Drift classifications.
 */
const DRIFT = {
  SYNCED: 'SYNCED',
  SHIFTED: 'SHIFTED',
  RENAMED: 'RENAMED',
  MOVED: 'MOVED',
  CHANGED: 'CHANGED',
  MISSING: 'MISSING',
  NEW: 'NEW',
};

/**
 * Read a source file and return its lines array (1-indexed access via lines[i-1]).
 * Returns null if file doesn't exist.
 */
function readSourceFile(projectRoot, relPath) {
  const fullPath = path.join(projectRoot, relPath);
  if (!fs.existsSync(fullPath)) return null;
  try {
    return fs.readFileSync(fullPath, 'utf8').split('\n');
  } catch (e) {
    return null;
  }
}

/**
 * Find a function/type name in a file's lines.
 * Returns the 1-indexed line number where the name is found, or null.
 * If multiple occurrences, returns the first.
 *
 * Uses word-boundary-aware matching to handle diverse language syntaxes:
 * - JS/TS: function foo, const foo =, class Foo
 * - Python: def foo, class Foo
 * - Go: func Foo, type Foo struct
 * - Rust: fn foo, struct Foo, impl Foo
 * - Java/C#: public void foo, class Foo
 * - Ruby: def foo, class Foo, module Foo
 * - PHP: function foo, class Foo
 * Falls back to simple includes() if word-boundary match fails.
 *
 * Also handles qualified names (e.g. "ClassName.method") — if the full
 * qualified name is not found, retries with just the bare name after the
 * last dot. This is a defensive fallback for LLM-generated refs that use
 * ClassName.method format instead of the expected bare function name.
 */
function findNameInLines(lines, name) {
  if (!lines || !name) return null;

  const result = findNameInLinesExact(lines, name);
  if (result !== null) return result;

  // Fallback: if name contains a dot (e.g. "ClassName.method"), try the bare name
  if (name.includes('.')) {
    const bareName = name.slice(name.lastIndexOf('.') + 1);
    if (bareName) {
      return findNameInLinesExact(lines, bareName);
    }
  }

  return null;
}

/**
 * Core name-finding logic using word-boundary matching.
 * Returns the 1-indexed line number or null.
 */
function findNameInLinesExact(lines, name) {
  // First pass: try word-boundary match (more precise)
  const wordRegex = new RegExp('\\b' + escapeRegex(name) + '\\b');
  for (let i = 0; i < lines.length; i++) {
    if (wordRegex.test(lines[i])) {
      return i + 1; // 1-indexed
    }
  }

  // Second pass: fallback with boundary check (handles unusual naming
  // without false-positives like "render" matching "prerender")
  for (let i = 0; i < lines.length; i++) {
    const idx = lines[i].indexOf(name);
    if (idx === -1) continue;
    const before = idx > 0 ? lines[i][idx - 1] : ' ';
    const after = idx + name.length < lines[i].length ? lines[i][idx + name.length] : ' ';
    if (/[a-zA-Z0-9_]/.test(before) || /[a-zA-Z0-9_]/.test(after)) continue;
    return i + 1;
  }

  return null;
}

/**
 * Escape special regex characters in a string.
 */
function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Check if a name exists at or near the expected line range.
 * Returns { found: boolean, line: number|null, exact: boolean }
 *
 * Handles qualified names (e.g. "ClassName.method") — tries the full name
 * first, then falls back to the bare name after the last dot.
 */
function checkNameAtLines(lines, name, expectedRange) {
  if (!lines || !name || !expectedRange) {
    return { found: false, line: null, exact: false };
  }

  // Determine search names: full name first, then bare name if qualified
  const searchNames = [name];
  if (name.includes('.')) {
    const bareName = name.slice(name.lastIndexOf('.') + 1);
    if (bareName) searchNames.push(bareName);
  }

  // Check within the expected range first (1-indexed)
  const start = Math.max(0, expectedRange.start - 1);
  const end = Math.min(lines.length, expectedRange.end);

  for (const searchName of searchNames) {
    for (let i = start; i < end; i++) {
      if (lines[i].includes(searchName)) {
        return { found: true, line: i + 1, exact: true };
      }
    }
  }

  // Not found at expected lines — search the whole file
  const globalLine = findNameInLines(lines, name);
  if (globalLine !== null) {
    return { found: true, line: globalLine, exact: false };
  }

  return { found: false, line: null, exact: false };
}

/**
 * Extract the actual signature from a source file at a given line.
 * Reads the line and attempts to capture the full signature.
 */
function extractSignature(lines, lineNum) {
  if (!lines || lineNum < 1 || lineNum > lines.length) return null;
  const line = lines[lineNum - 1].trim();
  return line;
}

/**
 * Validate a single code reference against the actual source code.
 *
 * @param {Object} ref - Code reference { nuggetId, file, lines, linesRaw, name?, signature?, refType }
 * @param {string} projectRoot - Absolute path to project root
 * @param {Object} changeSummary - { changedFiles, renames, addedFiles, deletedFiles }
 * @param {Object} gitContext - { mode, repos }
 * @returns {Object} { classification, ref, details }
 */
function validateRef(ref, projectRoot, changeSummary, gitContext) {
  const result = {
    classification: DRIFT.SYNCED,
    ref,
    details: {},
  };

  const filePath = ref.file;

  // 1. Check if file was renamed
  if (changeSummary && changeSummary.renames.has(filePath)) {
    const newPath = changeSummary.renames.get(filePath);
    result.classification = DRIFT.RENAMED;
    result.details = {
      oldFile: filePath,
      newFile: newPath,
    };

    // Also check if the content at the new location still matches
    const lines = readSourceFile(projectRoot, newPath);
    if (lines && ref.name) {
      const check = checkNameAtLines(lines, ref.name, ref.lines);
      if (check.found && !check.exact) {
        // Renamed AND shifted
        result.details.newLines = estimateNewRange(ref.lines, check.line);
        result.details.shifted = true;
      }
    }
    return result;
  }

  // 2. Check if file exists
  const lines = readSourceFile(projectRoot, filePath);

  if (!lines) {
    // File doesn't exist — check if deleted
    if (changeSummary && changeSummary.deletedFiles.has(filePath)) {
      // Try to find via function movement detection if we have a name
      if (ref.name && gitContext && gitContext.mode !== 'no-git') {
        const repo = findRepoForFile(filePath, gitContext);
        if (repo) {
          const newFile = gitOps.findFunctionMovement(ref.name, repo.repoPath, repo.prefix);
          if (newFile) {
            result.classification = DRIFT.MOVED;
            const newLines = readSourceFile(projectRoot, newFile);
            const newLine = newLines ? findNameInLines(newLines, ref.name) : null;
            result.details = {
              oldFile: filePath,
              newFile,
              newLines: newLine ? estimateNewRange(ref.lines, newLine) : null,
            };
            return result;
          }
        }
      }
    }

    // Cannot locate file
    result.classification = DRIFT.MISSING;
    result.details = {
      file: filePath,
      name: ref.name || null,
      reason: 'file_not_found',
    };
    return result;
  }

  // 3. File exists — validate content
  if (ref.name) {
    const check = checkNameAtLines(lines, ref.name, ref.lines);

    if (!check.found) {
      // Name not in file — try git movement detection
      if (gitContext && gitContext.mode !== 'no-git') {
        const repo = findRepoForFile(filePath, gitContext);
        if (repo) {
          const newFile = gitOps.findFunctionMovement(ref.name, repo.repoPath, repo.prefix);
          if (newFile && newFile !== filePath) {
            result.classification = DRIFT.MOVED;
            const newLines = readSourceFile(projectRoot, newFile);
            const newLine = newLines ? findNameInLines(newLines, ref.name) : null;
            result.details = {
              oldFile: filePath,
              newFile,
              newLines: newLine ? estimateNewRange(ref.lines, newLine) : null,
            };
            return result;
          }
        }
      }

      // Cannot find function anywhere
      result.classification = DRIFT.MISSING;
      result.details = {
        file: filePath,
        name: ref.name,
        reason: 'name_not_found',
      };
      return result;
    }

    if (check.exact) {
      // Found at expected lines — check signature if applicable
      if (ref.signature && ref.refType === 'function') {
        const actualSig = extractSignature(lines, check.line);
        if (actualSig && !actualSig.includes(ref.name)) {
          // Signature line doesn't even contain the function name — something is off
          result.classification = DRIFT.CHANGED;
          result.details = {
            oldSignature: ref.signature,
            newSignature: actualSig,
            line: check.line,
          };
          return result;
        }
      }
      // Everything matches
      result.classification = DRIFT.SYNCED;
      return result;
    }

    // Found but at different line
    result.classification = DRIFT.SHIFTED;
    result.details = {
      oldLines: ref.lines,
      oldLinesRaw: ref.linesRaw,
      newLines: estimateNewRange(ref.lines, check.line),
      newStartLine: check.line,
    };

    // Also check signature if applicable
    if (ref.signature && ref.refType === 'function') {
      const actualSig = extractSignature(lines, check.line);
      if (actualSig && !signatureMatches(ref.signature, actualSig, ref.name)) {
        result.details.signatureChanged = true;
        result.details.oldSignature = ref.signature;
        result.details.newSignature = actualSig;
      }
    }

    return result;
  }

  // 4. No name — only file + lines (Primary Files refs)
  // Check that lines are within file bounds
  if (ref.lines) {
    if (ref.lines.end > lines.length) {
      // Lines exceed file length — likely shifted or file truncated
      result.classification = DRIFT.SHIFTED;
      result.details = {
        oldLines: ref.lines,
        oldLinesRaw: ref.linesRaw,
        newLines: { start: Math.min(ref.lines.start, lines.length), end: lines.length },
        reason: 'lines_exceed_file_length',
      };
      return result;
    }
  }

  // File exists and lines are in bounds — consider synced
  result.classification = DRIFT.SYNCED;
  return result;
}

/**
 * Estimate a new line range after a shift.
 * Preserves the same range width, shifted to start at the new line.
 */
function estimateNewRange(oldRange, newStartLine) {
  if (!oldRange || !newStartLine) return oldRange;
  const width = oldRange.end - oldRange.start;
  return {
    start: newStartLine,
    end: newStartLine + width,
  };
}

/**
 * Simple signature match: check if the actual line contains the function name.
 * This is intentionally lenient — exact signature matching would be too brittle.
 */
function signatureMatches(storedSig, actualLine, functionName) {
  // If the actual line contains the function name, consider it a match
  // This handles formatting changes, added parameters, etc.
  if (!actualLine || !functionName) return true;
  return actualLine.includes(functionName);
}

/**
 * Find which repo a file belongs to based on prefix matching.
 */
function findRepoForFile(filePath, gitContext) {
  if (gitContext.mode === 'single-repo') {
    return gitContext.repos[0] || null;
  }

  if (gitContext.mode === 'multi-repo') {
    for (const repo of gitContext.repos) {
      if (!repo.isGit) continue;
      const prefix = repo.prefix ? (repo.prefix.endsWith('/') ? repo.prefix : repo.prefix + '/') : '';
      if (prefix && filePath.startsWith(prefix)) {
        return repo;
      }
    }
  }

  return null;
}

/**
 * Validate all refs from refs.json for a set of nugget IDs.
 *
 * @param {Object} refsData - The refs.json data object
 * @param {Array<string>} nuggetIds - Nugget IDs to validate (null = all)
 * @param {string} projectRoot - Project root path
 * @param {Object} changeSummary - From git-ops.getChangeSummary
 * @param {Object} gitContext - From git-ops.detectGitContext
 * @param {Set<string>|null} scopeFiles - If set, only validate refs for these files (pre-command mode)
 * @returns {Array} Array of validation results
 */
function validateAllRefs(refsData, nuggetIds, projectRoot, changeSummary, gitContext, scopeFiles) {
  const refsJson = require('./refs-json');
  const results = [];

  const idsToCheck = nuggetIds || Object.keys(refsData.refs);

  for (const nuggetId of idsToCheck) {
    if (!refsData.refs[nuggetId]) continue;

    const refs = refsJson.getAllRefsFlat(refsData, nuggetId);

    for (const ref of refs) {
      // In pre-command mode, only check refs whose files are in scope
      if (scopeFiles && !scopeFiles.has(ref.file)) {
        continue;
      }

      const result = validateRef(ref, projectRoot, changeSummary, gitContext);
      results.push(result);
    }
  }

  return results;
}

/**
 * Detect NEW code (full mode only): files that were added but not referenced by any nugget.
 */
function detectNewCode(addedFiles, refsData) {
  const referencedFiles = new Set(Object.keys(refsData.byFile || {}));

  const undocumented = [];
  for (const file of addedFiles) {
    // Skip .lasso/ files
    if (file.startsWith('.lasso/') || file.startsWith('.lasso\\')) continue;
    // Skip common non-code files
    if (file.match(/\.(md|txt|json|yml|yaml|toml|lock|gitkeep|gitignore)$/i)) continue;

    if (!referencedFiles.has(file)) {
      undocumented.push(file);
    }
  }

  return undocumented;
}

module.exports = {
  DRIFT,
  validateRef,
  validateAllRefs,
  detectNewCode,
  readSourceFile,
  findNameInLines,
  checkNameAtLines,
  estimateNewRange,
  findRepoForFile,
};
