'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const logger = require('../util/logger');
const parseMarkdown = require('../sync/parse-markdown');
const { ensureManifest, rebuildManifest } = require('../sync/manifest-rebuild');
const { deduplicateRevisions, load: loadDocHistory, save: saveDocHistory } = require('../sync/doc-history');
const refsJson = require('../sync/refs-json');

/**
 * lasso merge-check -- Post-merge validation for .lasso/ files.
 *
 * Validates that all .lasso/ files parse correctly after a merge:
 * 1. All document files (.md) in nuggets/, processes/, tools/, contexts/ parse correctly
 * 2. refs.json is valid JSON with expected structure
 * 3. doc-history.json is valid JSON
 * 4. No duplicate document IDs across the full doc set
 * 5. MANIFEST.md parses correctly
 *
 * Exits 0 if everything is valid, 1 if issues found, 2 if .lasso/ not found.
 *
 * With --fix: resolves duplicate IDs by renaming one of the duplicates to a new ID
 * and updating refs.json, doc-history.json, and MANIFEST.md.
 *
 * With --check-only: validation only, no writes. Missing MANIFEST.md is an error
 * (does not regenerate). Use in CI for gating.
 */

/**
 * Generate a new unique document ID with the same type prefix.
 * @param {string} prefix - One of n, p, t, c
 * @param {Set<string>} existingIds - IDs already in use (and any assigned this run)
 * @returns {string} - e.g. n-a1b2c3
 */
function generateUniqueId(prefix, existingIds) {
  const idRegex = /^[nptc]-[a-z0-9]{6}$/;
  let candidate;
  do {
    candidate = prefix + '-' + crypto.randomBytes(3).toString('hex');
  } while (!idRegex.test(candidate) || existingIds.has(candidate));
  return candidate;
}

function run(lassoDir, args) {
  if (!lassoDir) {
    logger.error('No .lasso/ directory found. Run "lasso init" first.');
    process.exit(2);
  }

  const jsonOutput = args.includes('--json');
  const autoFix = args.includes('--fix');
  const checkOnly = args.includes('--check-only');
  const issues = [];
  const stats = { docsChecked: 0, refsValid: false, manifestValid: false, historyValid: false };

  // 1. Validate MANIFEST.md (in check-only mode: do not create; treat missing as error)
  const manifestPath = path.join(lassoDir, 'MANIFEST.md');
  try {
    if (checkOnly && !fs.existsSync(manifestPath)) {
      issues.push({ severity: 'error', file: 'MANIFEST.md', message: 'MANIFEST.md is missing (use merge-check without --check-only to regenerate, or run lasso sync)' });
    } else {
      if (!checkOnly) {
        const rebuilt = ensureManifest(lassoDir);
        if (rebuilt) {
          issues.push({ severity: 'warn', file: 'MANIFEST.md', message: 'MANIFEST.md was missing and has been regenerated' });
        }
      }
      const manifest = parseMarkdown.parseManifest(lassoDir);
      if (manifest) {
        stats.manifestValid = true;
      } else {
        issues.push({ severity: 'error', file: 'MANIFEST.md', message: 'Failed to parse MANIFEST.md' });
      }
    }
  } catch (err) {
    issues.push({ severity: 'error', file: 'MANIFEST.md', message: `MANIFEST.md parse error: ${err.message}` });
  }

  // 2. Validate refs.json (parse directly to detect invalid JSON — refsJson.load swallows errors)
  const refsPath = path.join(lassoDir, 'refs.json');
  let refsData = null;
  if (fs.existsSync(refsPath)) {
    try {
      const raw = fs.readFileSync(refsPath, 'utf8');
      refsData = JSON.parse(raw);
      if (refsData && typeof refsData === 'object' && refsData.refs && refsData.byFile) {
        stats.refsValid = true;
      } else if (refsData && typeof refsData === 'object') {
        // Parseable but missing fields — likely needs rebuild
        issues.push({ severity: 'error', file: 'refs.json', message: 'refs.json missing required fields (refs, byFile)' });
      } else {
        issues.push({ severity: 'error', file: 'refs.json', message: 'refs.json is not a valid object' });
      }
    } catch (err) {
      issues.push({ severity: 'error', file: 'refs.json', message: `refs.json parse error: ${err.message}` });
    }
  } else {
    issues.push({ severity: 'warn', file: 'refs.json', message: 'refs.json not found' });
  }

  // 3. Validate doc-history.json
  const historyPath = path.join(lassoDir, 'doc-history.json');
  let historyData = null;
  if (fs.existsSync(historyPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(historyPath, 'utf8'));
      if (data && typeof data === 'object') {
        stats.historyValid = true;
        historyData = data;
      } else {
        issues.push({ severity: 'error', file: 'doc-history.json', message: 'doc-history.json is not a valid object' });
      }
    } catch (err) {
      issues.push({ severity: 'error', file: 'doc-history.json', message: `doc-history.json parse error: ${err.message}` });
    }
  }

  // 3b. --fix: repair doc-history.json by deduplicating revision entries
  let historyRepaired = false;
  if (autoFix && historyData && historyData.documents && typeof historyData.documents === 'object') {
    for (const docId of Object.keys(historyData.documents)) {
      const doc = historyData.documents[docId];
      const revs = doc && Array.isArray(doc.revisions) ? doc.revisions : [];
      const { revisions, currentVersion } = deduplicateRevisions(revs);
      if (revs.length !== revisions.length) historyRepaired = true;
      historyData.documents[docId] = {
        currentVersion,
        revisions,
      };
    }
    saveDocHistory(lassoDir, historyData);
  }

  // 4. Validate all document files and check for duplicate IDs
  const docDirMap = {
    nuggets: 'nugget',
    processes: 'process',
    tools: 'tool',
    contexts: 'context',
  };
  const seenIds = new Map(); // id -> single file path (first occurrence)
  const duplicateGroups = new Map(); // id -> [path0, path1, ...] (first is canonical)

  for (const [dirName, docType] of Object.entries(docDirMap)) {
    const dirPath = path.join(lassoDir, dirName);
    if (!fs.existsSync(dirPath)) continue;

    let entries;
    try {
      entries = fs.readdirSync(dirPath).filter(f => f.endsWith('.md')).sort();
    } catch {
      issues.push({ severity: 'error', file: dirName + '/', message: `Cannot read directory ${dirName}/` });
      continue;
    }

    for (const file of entries) {
      stats.docsChecked++;
      const filePath = path.join(dirPath, file);
      const relPath = `${dirName}/${file}`;
      try {
        const meta = parseMarkdown.parseDocument(filePath, docType);

        if (!meta || !meta.id) {
          issues.push({ severity: 'error', file: relPath, message: 'Cannot parse document metadata (missing ID)' });
          continue;
        }

        // Check for duplicate IDs
        if (seenIds.has(meta.id)) {
          if (!duplicateGroups.has(meta.id)) {
            duplicateGroups.set(meta.id, [seenIds.get(meta.id), relPath]);
          } else {
            duplicateGroups.get(meta.id).push(relPath);
          }
          issues.push({
            severity: 'error',
            file: relPath,
            message: `Duplicate document ID "${meta.id}" — also found in ${seenIds.get(meta.id)}`,
          });
        } else {
          seenIds.set(meta.id, relPath);
        }

        // Validate required metadata fields
        if (!meta.version) {
          issues.push({ severity: 'warn', file: relPath, message: 'Missing Version in metadata' });
        }
      } catch (err) {
        issues.push({ severity: 'error', file: relPath, message: `File read/parse error: ${err.message}` });
      }
    }
  }

  // 5. Cross-check refs.json IDs against actual documents
  if (stats.refsValid && refsData) {
    for (const refId of Object.keys(refsData.refs || {})) {
      if (!seenIds.has(refId)) {
        issues.push({ severity: 'warn', file: 'refs.json', message: `refs.json references "${refId}" but no matching document file found` });
      }
    }
    for (const [docId] of seenIds) {
      if (!refsData.refs[docId]) {
        issues.push({ severity: 'warn', file: 'refs.json', message: `Document "${docId}" exists but has no entry in refs.json` });
      }
    }
  }

  // 6. --fix: resolve duplicate IDs by renaming duplicates to new IDs
  const appliedFixes = [];
  if (autoFix && duplicateGroups.size > 0) {
    if (historyData === null) {
      historyData = loadDocHistory(lassoDir);
    }
    if (!refsData) {
      refsData = refsJson.load(lassoDir);
    }
    const allIds = new Set(seenIds.keys());
    const stateDir = path.join(lassoDir, '.state');
    const docGraphPath = path.join(stateDir, 'doc-graph.json');
    let historyModified = false;

    for (const oldId of [...duplicateGroups.keys()].sort()) {
      const paths = duplicateGroups.get(oldId);
      const prefix = oldId.charAt(0); // n, p, t, c

      for (let i = 1; i < paths.length; i++) {
        const relPath = paths[i];
        const oldFilePath = path.join(lassoDir, relPath);
        const dirName = path.dirname(relPath);
        const newId = generateUniqueId(prefix, allIds);
        allIds.add(newId);

        let content = fs.readFileSync(oldFilePath, 'utf8');
        content = content.replace(new RegExp(`\\*\\*ID:\\*\\*\\s*${oldId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i'), `**ID:** ${newId}`);
        const newFilePath = path.join(lassoDir, dirName, `${newId}.md`);
        fs.writeFileSync(newFilePath, content, 'utf8');
        fs.unlinkSync(oldFilePath);

        if (refsData && refsData.refs && prefix === 'n') {
          refsData.refs[newId] = { files: [], functions: [] };
          refsJson.rebuildByFile(refsData);
          refsJson.save(lassoDir, refsData);
        }

        if (historyData && historyData.documents) {
          if (!historyData.documents[newId]) {
            historyData.documents[newId] = { currentVersion: '1.0.0', revisions: [{ version: '1.0.0', date: new Date().toISOString(), author: 'machine', summary: 'ID deduplicated by merge-check --fix' }] };
            historyModified = true;
          }
        }

        appliedFixes.push({ oldId, newId, file: relPath });
      }
    }

    if (historyModified && historyData) {
      saveDocHistory(lassoDir, historyData);
    }

    rebuildManifest(lassoDir);
    if (fs.existsSync(docGraphPath)) {
      try {
        fs.unlinkSync(docGraphPath);
      } catch (_) {}
    }

    // Remove duplicate-ID errors; we will re-validate below
    for (let i = issues.length - 1; i >= 0; i--) {
      if (issues[i].message && issues[i].message.includes('Duplicate document ID')) {
        issues.splice(i, 1);
      }
    }

    // Re-scan documents to ensure no duplicates remain
    const seenIds2 = new Map();
    const docDirMap2 = { nuggets: 'nugget', processes: 'process', tools: 'tool', contexts: 'context' };
    for (const [dirName, docType] of Object.entries(docDirMap2)) {
      const dirPath = path.join(lassoDir, dirName);
      if (!fs.existsSync(dirPath)) continue;
      let entries;
      try {
        entries = fs.readdirSync(dirPath).filter(f => f.endsWith('.md'));
      } catch {
        continue;
      }
      for (const file of entries) {
        const filePath = path.join(dirPath, file);
        const meta = parseMarkdown.parseDocument(filePath, docType);
        if (!meta || !meta.id) continue;
        if (seenIds2.has(meta.id)) {
          issues.push({
            severity: 'error',
            file: `${dirName}/${file}`,
            message: `Duplicate document ID "${meta.id}" — also found in ${seenIds2.get(meta.id)}`,
          });
        } else {
          seenIds2.set(meta.id, `${dirName}/${file}`);
        }
      }
    }
  }

  // Output results
  const errors = issues.filter(i => i.severity === 'error');
  const warnings = issues.filter(i => i.severity === 'warn');

  if (jsonOutput) {
    const out = {
      valid: errors.length === 0,
      stats,
      errors: errors.map(i => ({ file: i.file, message: i.message })),
      warnings: warnings.map(i => ({ file: i.file, message: i.message })),
      fixAvailable: errors.length > 0 && !autoFix,
    };
    if (appliedFixes.length > 0) {
      out.fixes = appliedFixes;
    }
    console.log(JSON.stringify(out, null, 2));
  } else {
    console.log('');
    logger.info(logger.bold('Lasso merge-check'));
    console.log('─────────────────────');
    console.log('');
    console.log(`  Documents checked: ${stats.docsChecked}`);
    console.log(`  MANIFEST.md:       ${stats.manifestValid ? 'OK' : 'FAILED'}`);
    console.log(`  refs.json:         ${stats.refsValid ? 'OK' : 'FAILED'}`);
    console.log(`  doc-history.json:  ${stats.historyValid ? 'OK' : 'N/A'}`);
    if (historyRepaired) {
      console.log('  doc-history.json:  repaired (deduplicated revisions)');
    }
    console.log('');

    if (errors.length > 0) {
      logger.error(`${errors.length} error(s) found:`);
      for (const issue of errors) {
        console.log(`  ✗ ${issue.file}: ${issue.message}`);
      }
      console.log('');
    }

    if (warnings.length > 0) {
      logger.warn(`${warnings.length} warning(s):`);
      for (const issue of warnings) {
        console.log(`  ! ${issue.file}: ${issue.message}`);
      }
      console.log('');
    }

    if (appliedFixes.length > 0) {
      logger.success(`Fixed ${appliedFixes.length} duplicate ID(s):`);
      for (const f of appliedFixes) {
        console.log(`  Renamed ${f.oldId} (${f.file}) → ${f.newId}`);
      }
      console.log('');
    }

    if (errors.length === 0 && warnings.length === 0) {
      logger.success('All .lasso/ files are valid.');
      console.log('');
    } else if (errors.length > 0) {
      logger.info('To auto-fix structural issues, run:');
      console.log('  lasso sync --refs-only');
      if (errors.some(e => e.message && e.message.includes('Duplicate document ID'))) {
        console.log('  lasso merge-check --fix   # to resolve duplicate IDs');
      }
      console.log('');
    }
  }

  process.exit(errors.length > 0 ? 1 : 0);
}

module.exports = { run };
