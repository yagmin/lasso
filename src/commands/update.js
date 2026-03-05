'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const logger = require('../util/logger');

const parseMarkdown = require('../sync/parse-markdown');
const gitOps = require('../sync/git-ops');
const validateRefs = require('../sync/validate-refs');
const autoFix = require('../sync/auto-fix');
const rebuild = require('../sync/rebuild');
const refsJson = require('../sync/refs-json');
const docHistory = require('../sync/doc-history');
const consistencyCheck = require('../sync/consistency-check');
const updateQueue = require('../sync/update-queue');
const updateGrouper = require('../sync/update-grouper');
const cascade = require('../sync/cascade');
const collectData = require('../sync/collect-data');
const planResolve = require('../sync/plan-resolve');
const assertionsJson = require('../sync/assertions-json');
const gitContextHelpers = require('../sync/git-context-helpers');
const { ensureManifest } = require('../sync/manifest-rebuild');
const statusMod = require('../sync/status');
const { isNoSync } = require('../util/config');

const VALID_RESOLUTIONS = ['doc-updated', 'doc-removed', 'skipped'];

/**
 * Get the value of a flag (e.g. --resolve-docs n-a,n-b -> "n-a,n-b").
 */
function getFlagValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx === args.length - 1) return null;
  return args[idx + 1];
}

/**
 * lasso update -- Unified scan + queue for doc-code divergence.
 *
 * Default:      Scan + update queue + print human-readable summary
 * --json:       JSON output for slash command consumption
 * --scan-only:  Refresh queue without grouping
 * --force:      Treat all docs as potentially stale
 * --resolve-docs <ids> --resolution <type>: Resolve queue items by docId (no scan)
 * --resolve-group <id> --resolution <type>: Resolve a group (e.g. skipped)
 */

function run(lassoDir, args) {
  if (!lassoDir) {
    logger.error('No .lasso/ directory found. Run "lasso init" first.');
    process.exit(2);
  }

  if (isNoSync(lassoDir)) {
    logger.error('lasso update is not available in no sync mode.');
    logger.info('Run "lasso init --reconfigure" and choose full sync when prompted to enable doc–code syncing.');
    process.exit(1);
  }

  const resolveDocsRaw = getFlagValue(args, '--resolve-docs');
  const resolveGroupId = getFlagValue(args, '--resolve-group');
  const resolution = getFlagValue(args, '--resolution');

  if (resolveDocsRaw !== null || resolveGroupId !== null) {
    runResolveOnly(lassoDir, { resolveDocsRaw, resolveGroupId, resolution });
    return;
  }

  ensureManifest(lassoDir);

  const isJson = args.includes('--json');
  const isScanOnly = args.includes('--scan-only');
  const isForce = args.includes('--force');
  const projectRoot = path.dirname(lassoDir);

  // Resolve any completed plans/revisions before scanning.
  const resolveResult = planResolve.resolveAll(lassoDir, projectRoot, null, 'update');
  if (!isJson) {
    const totalResolved = resolveResult.resolvedPlans.length + resolveResult.resolvedRevisions.length;
    if (totalResolved > 0) {
      logger.success(`${totalResolved} completed plan(s) auto-resolved.`);
    }
  }

  // Step 1: Run refs validation (same as sync --refs-only)
  const refsResult = runRefsValidation(lassoDir, projectRoot, isForce);

  if (refsResult.status === 'error') {
    if (isJson) {
      console.log(JSON.stringify({ status: 'error', message: refsResult.message }));
    } else {
      logger.error(refsResult.message);
    }
    process.exit(2);
  }

  // Capture just-resolved doc IDs for post-implementation auto-resolution
  const justResolvedDocIds = new Set();
  for (const p of resolveResult.resolvedPlans) {
    for (const id of (p.sourceDocIds || [])) justResolvedDocIds.add(id);
  }
  for (const r of resolveResult.resolvedRevisions) {
    for (const id of (r.staleDocIds || [])) justResolvedDocIds.add(id);
  }

  // Step 2: Detect all divergence and populate queue
  const queueData = updateQueue.load(lassoDir);
  const scanResult = scanDivergence(lassoDir, projectRoot, queueData, refsResult, isForce, justResolvedDocIds);

  // Step 3: Auto-resolve items where divergence no longer exists
  const { trivialCount } = autoResolveItems(queueData, lassoDir, projectRoot, justResolvedDocIds, refsResult);

  // Step 4: Group pending items (unless --scan-only)
  if (!isScanOnly) {
    groupPendingItems(lassoDir, queueData, refsResult);
  }

  // Save queue
  updateQueue.save(lassoDir, queueData);

  // Step 5: Output
  const stats = updateQueue.getStats(queueData);
  const pending = updateQueue.getPending(queueData);

  if (isJson) {
    outputJson(lassoDir, queueData, refsResult, scanResult, stats);
  } else {
    if (trivialCount > 0) {
      logger.success(`${trivialCount} minor change(s) auto-verified.`);
    }
    outputHuman(queueData, refsResult, scanResult, stats, pending);
  }

  process.exit(0);
}

// ── Resolve-only (no scan) ──────────────────────────────────────────────

function runResolveOnly(lassoDir, opts) {
  const { resolveDocsRaw, resolveGroupId, resolution } = opts;

  if (resolveDocsRaw !== null && resolveGroupId !== null) {
    logger.error('Cannot use both --resolve-docs and --resolve-group.');
    process.exit(2);
  }
  if (!VALID_RESOLUTIONS.includes(resolution)) {
    logger.error(`--resolution required and must be one of: ${VALID_RESOLUTIONS.join(', ')}`);
    process.exit(2);
  }

  const queueData = updateQueue.load(lassoDir);

  if (resolveDocsRaw !== null) {
    const docIds = resolveDocsRaw.split(',').map(s => s.trim()).filter(Boolean);
    if (docIds.length === 0) {
      logger.error('--resolve-docs requires at least one doc ID.');
      process.exit(2);
    }

    // When marking code-leads items as doc-updated, require that the
    // corresponding document file has actually changed since the item
    // was detected. This prevents \"I promise I updated docs\" from
    // silently clearing real code-led divergence.
    if (resolution === 'doc-updated') {
      const projectRoot = path.dirname(lassoDir);
      for (const docId of docIds) {
        const item = queueData.items.find(
          i =>
            i.docId === docId &&
            (i.status === 'pending' || i.status === 'grouped' || i.status === 'in-progress')
        );
        if (!item || !item.detectedAt) continue;
        if (item.direction !== 'code-leads' && item.direction !== 'both') continue;

        const typeDir = { n: 'nuggets', p: 'processes', t: 'tools', c: 'contexts' }[docId.charAt(0)];
        if (!typeDir) continue;

        const docPath = path.join(lassoDir, typeDir, `${docId}.md`);
        if (!fs.existsSync(docPath)) {
          logger.error(
            `Cannot mark ${docId} as doc-updated: document file ${path.relative(
              projectRoot,
              docPath
            )} does not exist. Use --resolution doc-removed instead.`
          );
          process.exit(2);
        }

        let mtimeMs;
        try {
          const stat = fs.statSync(docPath);
          mtimeMs = stat.mtimeMs;
        } catch (e) {
          logger.error(
            `Cannot read document file for ${docId}: ${path.relative(projectRoot, docPath)}`
          );
          process.exit(2);
        }

        const detectedTime = new Date(item.detectedAt).getTime();
        if (!(mtimeMs > detectedTime)) {
          logger.error(
            `Cannot mark ${docId} as doc-updated: the document has not been modified since the update queue item was created. ` +
              'Edit the document to reflect the code changes, save it, and run lasso update --resolve-docs again.'
          );
          process.exit(2);
        }
      }
    }

    for (const docId of docIds) {
      updateQueue.resolveItem(queueData, docId, resolution);
    }
    if (resolution === 'doc-updated') {
      const historyData = docHistory.load(lassoDir);
      for (const docId of docIds) {
        docHistory.recordRevision(historyData, docId, {
          author: 'machine',
          source: 'cli',
          command: 'update',
          summary: 'Updated to match code',
        });
      }
      docHistory.save(lassoDir, historyData);
    }
  } else {
    const group = queueData.groups.find(g => g.id === resolveGroupId);
    if (!group) {
      logger.error(`Group not found: ${resolveGroupId}`);
      process.exit(2);
    }
    if (updateQueue.isGroupBlocked(queueData, group)) {
      const blocking = updateQueue.getUnresolvedBlockingGroupIds(queueData, group);
      logger.error(
        `Group ${resolveGroupId} cannot be resolved until these groups are resolved: ${blocking.join(', ')}`
      );
      process.exit(2);
    }
    updateQueue.resolveGroup(queueData, resolveGroupId, resolution);
  }

  updateQueue.save(lassoDir, queueData);
  process.exit(0);
}

// ── Refs Validation ─────────────────────────────────────────────────────

function runRefsValidation(lassoDir, projectRoot, force) {
  const manifest = parseMarkdown.parseManifest(lassoDir);
  if (!manifest) {
    return { status: 'error', message: 'Cannot read MANIFEST.md' };
  }

  const refsData = refsJson.load(lassoDir);
  const gitContext = gitOps.detectGitContext(projectRoot, manifest.gitRepos);

  // Capture the pre-sync commit BEFORE updateRefsSync overwrites sync-state.json.
  // This is needed so collectCodeLeadsData can diff from the old sync point.
  const syncStateModule = require('../sync/sync-state');
  const syncState = syncStateModule.load(lassoDir);
  const preSyncCommit = syncState.lastSyncCommit || null;

  let changeSummary;
  if (force) {
    changeSummary = getForceChangeSummary(gitContext);
  } else {
    changeSummary = getChangeSummary(gitContext, manifest, lassoDir, syncState);
  }

  const nuggetCount = Object.keys(refsData.refs).length;
  if (nuggetCount === 0) {
    return { status: 'clean', refsData, gitContext, changeSummary, manifest, autoFixed: [], blockers: [], preSyncCommit };
  }

  const results = validateRefs.validateAllRefs(refsData, null, projectRoot, changeSummary, gitContext, null);
  const fixes = autoFix.applyAutoFixes(refsData, results);

  const blockers = results
    .filter(r => r.classification === validateRefs.DRIFT.MISSING)
    .map(r => ({
      nugget: r.ref.nuggetId,
      type: 'MISSING',
      file: r.details.file || r.ref.file,
      name: r.details.name || r.ref.name || null,
      reason: r.details.reason || 'not_found',
    }));

  // Get MISSING ref doc IDs for grouper
  const missingRefDocIds = new Set(blockers.map(b => b.nugget));

  // Update refs.json and MANIFEST
  const commitHash = gitContextHelpers.getCommitForContext(gitContext);
  const repoCommits = gitContextHelpers.getRepoCommitsForContext(gitContext);
  rebuild.updateRefsSync(lassoDir, refsData, commitHash, repoCommits);
  rebuild.updateManifestSync(lassoDir, commitHash, repoCommits);
  rebuild.rebuildManifestTables(lassoDir);

  return {
    status: blockers.length > 0 ? 'blocked' : 'ok',
    refsData,
    gitContext,
    changeSummary,
    manifest,
    autoFixed: fixes,
    blockers,
    missingRefDocIds,
    lastSyncCommit: commitHash,
    preSyncCommit,
  };
}

// ── Divergence Scanning ─────────────────────────────────────────────────

function scanDivergence(lassoDir, projectRoot, queueData, refsResult, force, justResolvedDocIds) {
  const { refsData, gitContext, changeSummary, manifest } = refsResult;
  if (!refsData || !gitContext) return { codeLeadsCount: 0, docLeadsCount: 0, bothCount: 0 };

  const draftIds = statusMod.loadDraftDocIds(lassoDir);

  let codeLeadsCount = 0;
  let docLeadsCount = 0;
  let bothCount = 0;

  // ── Code-leads-doc: detect stale nuggets from code changes ──
  const staleNuggets = new Map();

  if (force) {
    for (const [filePath, nuggetIds] of Object.entries(refsData.byFile || {})) {
      for (const nuggetId of nuggetIds) {
        if (!staleNuggets.has(nuggetId)) staleNuggets.set(nuggetId, { changedFiles: [] });
        staleNuggets.get(nuggetId).changedFiles.push(filePath);
      }
    }
  } else if (changeSummary && changeSummary.changedFiles && changeSummary.changedFiles.size > 0) {
    for (const changedFile of changeSummary.changedFiles) {
      const nuggetIds = refsJson.getNuggetsForFile(refsData, changedFile);
      for (const nuggetId of nuggetIds) {
        if (!staleNuggets.has(nuggetId)) staleNuggets.set(nuggetId, { changedFiles: [] });
        staleNuggets.get(nuggetId).changedFiles.push(changedFile);
      }
    }
  }

  const nuggets = parseMarkdown.loadNuggets(lassoDir, null);
  const nuggetNameMap = new Map(nuggets.map(n => [n.id, n.name]));

  // Add code-leads items to queue (skip just-resolved docs and drafts)
  for (const [nuggetId, info] of staleNuggets) {
    if (draftIds.has(nuggetId)) continue;
    if (justResolvedDocIds && justResolvedDocIds.has(nuggetId)) continue;
    const codeDate = consistencyCheck.getLatestCodeDate(info.changedFiles, projectRoot, refsResult.preSyncCommit);
    updateQueue.addItem(queueData, {
      docId: nuggetId,
      docName: nuggetNameMap.get(nuggetId) || nuggetId,
      direction: 'code-leads',
      codeDate,
      changedFiles: info.changedFiles,
    });
    codeLeadsCount++;
  }

  // ── Doc-leads-code: detect doc changes ──
  // (a) When --force, use allMode so all docs are treated as potentially changed
  const docChanges = gitOps.getDocChanges(projectRoot, lassoDir, force ? { allMode: true } : undefined);

  // (b) When git-based detection returns zero results (and not force), fall back to mtime
  if (docChanges.size === 0 && !force) {
    const mtimeChanges = gitOps.getDocChangesByMtime(lassoDir, queueData.lastDocScanTime);
    for (const f of mtimeChanges) docChanges.add(f);
  }

  // (c) Merge in existing pending doc-leads queue items (from browser/hooks)
  for (const item of queueData.items) {
    if (item.status !== 'pending' && item.status !== 'grouped') continue;
    if (item.direction !== 'doc-leads' && item.direction !== 'both') continue;
    const docId = item.docId;
    if (!docId) continue;
    const typeDir = { n: 'nuggets', p: 'processes', t: 'tools', c: 'contexts' }[docId.charAt(0)];
    if (!typeDir) continue;
    const lassoRelPath = path.relative(projectRoot, lassoDir);
    const candidatePath = path.join(lassoRelPath, typeDir, docId + '.md');
    if (fs.existsSync(path.join(projectRoot, candidatePath))) {
      docChanges.add(candidatePath);
    }
  }

  const now = new Date().toISOString();
  for (const relPath of docChanges) {
    const base = path.basename(relPath, '.md');
    const docId = /^[nptc]-[a-z0-9]{6}$/.test(base) ? base : null;
    if (!docId) continue;
    if (draftIds.has(docId)) continue;
    let docDiff = null;
    try {
      let diff = execFileSync(
        'git',
        ['diff', 'HEAD', '--', relPath],
        { cwd: projectRoot, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }
      ).trim();
      if (!diff) {
        diff = execFileSync(
          'git',
          ['diff', '--cached', '--', relPath],
          { cwd: projectRoot, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }
        ).trim();
      }
      if (diff && diff.length > 8000) {
        logger.warn(`Diff for ${relPath} truncated (${diff.length} → 8000 chars); LLM analysis may miss changes`);
        diff = diff.slice(0, 8000);
      }
      docDiff = diff || null;
    } catch (_) {}
    const existing = queueData.items.find(
      i => i.docId === docId && (i.status === 'pending' || i.status === 'grouped')
    );
    if (existing && existing.direction === 'code-leads') {
      existing.direction = 'both';
      existing.docDate = now;
      // Preserve existing docDiff from browser save if git diff returned nothing
      if (docDiff) existing.docDiff = docDiff;
      bothCount++;
      codeLeadsCount--;
    } else if (!existing) {
      updateQueue.addItem(queueData, {
        docId,
        docName: nuggetNameMap.get(docId) || docId,
        direction: 'doc-leads',
        docDate: now,
        docDiff,
      });
      docLeadsCount++;
    } else if (existing && !docDiff && existing.docDiff) {
      // Git diff returned nothing but existing item has a docDiff (e.g., from browser save) — preserve it
    } else if (existing && docDiff) {
      existing.docDiff = docDiff;
    }
  }

  // (d) Update lastDocScanTime for next mtime comparison
  queueData.lastDocScanTime = Date.now();

  // ── Cascade: detect affected processes/tools/contexts ──
  let autoResolvedCascadeCount = 0;
  if (staleNuggets.size > 0) {
    const docGraph = cascade.buildDocGraph(lassoDir);
    const staleIds = [...staleNuggets.keys()];
    const impacts = cascade.findCascade(docGraph, staleIds);

    for (const impact of impacts) {
      if (impact.type === 'nugget') continue; // Already handled
      if (draftIds.has(impact.id)) continue;
      const assessment = cascade.assessCascadeImpact(lassoDir, impact, staleNuggets);
      if (assessment.severity === 'none') continue;
      if (assessment.severity === 'trivial') {
        const item = updateQueue.addItem(queueData, {
          docId: impact.id,
          docName: impact.name,
          direction: 'code-leads',
          changedFiles: [],
        });
        if (item) updateQueue.resolveItem(queueData, item.id, 'auto-resolved');
        autoResolvedCascadeCount++;
        continue;
      }
      // substantive: add normally (will be grouped)
      updateQueue.addItem(queueData, {
        docId: impact.id,
        docName: impact.name,
        direction: 'code-leads',
        changedFiles: [],
      });
    }
  }

  // Update lastScanCommit
  if (refsResult.lastSyncCommit) {
    queueData.lastScanCommit = refsResult.lastSyncCommit;
  }

  return { codeLeadsCount, docLeadsCount, bothCount };
}

// ── Assertion-Based Relevance Filter ────────────────────────────────────

/**
 * Check if a code diff is relevant to documented behavior using assertions as a baseline.
 * Returns 'relevant' if assertions are potentially affected or new public API detected,
 * 'irrelevant' if no assertions affected and no new public API.
 *
 * Only applies when assertions exist for the file — returns 'relevant' if no assertions.
 */
function classifyCodeChangeRelevance(diffText, fileAssertions) {
  if (!diffText || !fileAssertions || fileAssertions.length === 0) {
    // No assertions means no baseline to filter against — always relevant
    return 'relevant';
  }

  const diffLines = diffText.split('\n');
  const addedLines = [];
  const removedLines = [];

  for (const line of diffLines) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      addedLines.push(line.slice(1));
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      removedLines.push(line.slice(1));
    }
  }

  const changedText = [...addedLines, ...removedLines].join('\n');

  // Check 1: New exports/public API — always relevant
  const exportPatterns = [
    /^\s*export\s+(default\s+)?(function|class|const|let|var|async\s+function)\s/,
    /^\s*module\.exports\s*[=.]/,
    /^\s*exports\.\w+\s*=/,
  ];
  for (const line of addedLines) {
    if (exportPatterns.some(p => p.test(line))) {
      return 'relevant';
    }
  }

  // Check 2: Signature/export changes in removed+added lines
  const signaturePatterns = [
    /^\s*export\s/,
    /^\s*module\.exports/,
    /^\s*(async\s+)?function\s+\w+\s*\(/,
    /^\s*class\s+\w+/,
    /^\s*(static\s+)?(async\s+)?\w+\s*\([^)]*\)\s*\{/,
    /^\s*\w+\s*:\s*(async\s+)?function/,
  ];
  for (const line of removedLines) {
    if (signaturePatterns.some(p => p.test(line))) {
      return 'relevant';
    }
  }

  // Check 3: Assertion keyword match — extract identifiers from assertion text
  // and check if any appear in changed diff lines
  for (const assertion of fileAssertions) {
    const text = assertion.text || '';
    // Extract potential identifiers from assertion text (camelCase, snake_case, etc.)
    const identifiers = text.match(/[a-zA-Z_]\w{2,}/g) || [];
    // Also use function name from codeRef if present
    if (assertion.codeRef && assertion.codeRef.function) {
      identifiers.push(assertion.codeRef.function);
    }

    for (const identifier of identifiers) {
      // Check if identifier appears in changed lines (case-sensitive word boundary)
      const pattern = new RegExp(`\\b${identifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
      if (pattern.test(changedText)) {
        return 'relevant';
      }
    }
  }

  // No assertion keywords matched, no new exports, no signature changes → irrelevant
  return 'irrelevant';
}

// ── Auto-Resolution ─────────────────────────────────────────────────────

/**
 * Check if a unified diff contains only trivial changes (metadata, dates, whitespace).
 * @param {string} docDiff - Unified diff string
 * @returns {boolean}
 */
function isTrivialDocChange(docDiff) {
  if (!docDiff) return false;
  const lines = docDiff.split('\n');
  const trivialPatterns = [
    /^\*\*Updated:\*\*/,
    /^\*\*Version:\*\*/,
    /^\*\*Last Synced:\*\*/,
    /^\*\*Date:\*\*/,
    /^\*\*Modified:\*\*/,
    /^\s*$/,
  ];

  for (const line of lines) {
    // Skip diff headers and context lines
    if (line.startsWith('diff ') || line.startsWith('index ') ||
        line.startsWith('--- ') || line.startsWith('+++ ') ||
        line.startsWith('@@') || !line.startsWith('+') && !line.startsWith('-')) {
      continue;
    }
    // Strip the +/- prefix for pattern matching
    const content = line.slice(1);
    const isTrivial = trivialPatterns.some(p => p.test(content));
    if (!isTrivial) return false;
  }

  return true;
}

/**
 * Auto-resolve items where divergence no longer exists or is trivial.
 * @returns {{ trivialCount: number }} - Count of trivially auto-resolved items
 */
function autoResolveItems(queueData, lassoDir, projectRoot, justResolvedDocIds, refsResult) {
  const refsData = refsJson.load(lassoDir);
  const historyData = docHistory.load(lassoDir);
  const draftIds = statusMod.loadDraftDocIds(lassoDir);
  let trivialCount = 0;

  for (const item of queueData.items) {
    if (item.status !== 'pending') continue;

    // Auto-resolve items for draft docs
    if (draftIds.has(item.docId)) {
      updateQueue.resolveItem(queueData, item.id, 'auto-resolved');
      continue;
    }

    // Auto-resolve items whose docs were just resolved from plans/revisions
    if (justResolvedDocIds && justResolvedDocIds.has(item.docId)) {
      updateQueue.resolveItem(queueData, item.id, 'auto-resolved');
      continue;
    }

    // For code-leads items: check if doc has been revised since detection
    if (item.direction === 'code-leads' && item.detectedAt) {
      const docId = item.docId;
      if (historyData && historyData.documents && historyData.documents[docId]) {
        const revisions = historyData.documents[docId].revisions || [];
        if (revisions.length > 0) {
          const latest = revisions[revisions.length - 1];
          const latestTime = new Date(latest.date).getTime();
          const detectedTime = new Date(item.detectedAt).getTime();
          if (latestTime > detectedTime) {
            updateQueue.resolveItem(queueData, item.id, 'auto-resolved');
            continue;
          }
        }
      }
    }

    // For doc-leads items with trivial diffs: auto-resolve silently
    if (item.direction === 'doc-leads' && item.docDiff && isTrivialDocChange(item.docDiff)) {
      updateQueue.resolveItem(queueData, item.id, 'auto-resolved');
      trivialCount++;
      continue;
    }

    // For doc-leads items where the latest revision is machine-authored: auto-resolve.
    // Machine-generated docs can't diverge from code since they were generated FROM code.
    // If a human edited the doc after the machine, getLatestRevision() returns the human edit.
    // Do not auto-resolve when the item has a non-trivial docDiff (e.g. from browser save);
    // that represents an explicit edit we are tracking.
    if (item.direction === 'doc-leads') {
      const latestRev = docHistory.getLatestRevision(historyData, item.docId);
      if (latestRev && latestRev.author === 'machine' && (!item.docDiff || isTrivialDocChange(item.docDiff))) {
        updateQueue.resolveItem(queueData, item.id, 'auto-resolved');
        continue;
      }
    }

    // For code-leads items: assertion-based relevance filter
    // If all changed files are classified as irrelevant (no assertion keywords matched,
    // no new public API), auto-resolve the item.
    if (item.direction === 'code-leads' && item.changedFiles && item.changedFiles.length > 0) {
      const assertionsData = assertionsJson.load(lassoDir);
      const hasAnyAssertions = item.changedFiles.some(
        f => (assertionsData.byFile[f] || []).length > 0
      );

      // Only apply filter when assertions exist as a baseline
      if (hasAnyAssertions) {
        let allIrrelevant = true;
        for (const changedFile of item.changedFiles) {
          const fileAssertions = assertionsJson.getAssertionsForFile(assertionsData, changedFile);
          // Get diff for this file
          let diff = null;
          try {
            const resolved = require('../sync/diff-extract').resolveFileRepo(changedFile, refsResult.gitContext);
            if (resolved) {
              diff = require('../sync/diff-extract').getFileDiff(
                resolved.repoDir, refsResult.preSyncCommit, resolved.relPath
              );
            }
          } catch (_) {}

          const relevance = classifyCodeChangeRelevance(diff, fileAssertions);
          if (relevance === 'relevant') {
            allIrrelevant = false;
            break;
          }
        }

        if (allIrrelevant) {
          updateQueue.resolveItem(queueData, item.id, 'auto-resolved');
          trivialCount++;
          continue;
        }
      }
    }

    // Doc-leads items are NOT auto-resolved. A newer code commit does not mean
    // the code was updated to match the doc — it could be an unrelated change.
    // Doc-leads items should only be resolved explicitly by the user via the
    // slash command or --resolve-docs.
  }

  return { trivialCount };
}

// ── Grouping ────────────────────────────────────────────────────────────

function groupPendingItems(lassoDir, queueData, refsResult) {
  // Clear existing pending groups (re-group from scratch)
  queueData.groups = queueData.groups.filter(g => g.status === 'resolved');

  // Reset grouped items back to pending
  for (const item of queueData.items) {
    if (item.status === 'grouped') {
      item.status = 'pending';
      item.groupId = null;
    }
  }

  const pending = updateQueue.getPending(queueData);
  if (pending.length === 0) return;

  const missingRefDocIds = refsResult.missingRefDocIds || new Set();

  // Build cascade graph for connectivity-based grouping
  let cascadeGraph = null;
  try {
    cascadeGraph = cascade.loadOrBuildDocGraph(lassoDir);
  } catch (_) {}

  const groups = updateGrouper.groupItems(pending, { missingRefDocIds, cascadeGraph });

  for (const group of groups) {
    updateQueue.addGroup(queueData, group);
  }

  // Populate blockedBy for update-cascade groups (blocked by all update-docs/plan-code groups)
  const nuggetGroupIds = queueData.groups
    .filter(g => g.action === 'update-docs' || g.action === 'plan-code')
    .map(g => g.id);
  for (const g of queueData.groups) {
    if (g.action === 'update-cascade') {
      g.blockedBy = [...nuggetGroupIds];
    }
  }
}

// ── Output ──────────────────────────────────────────────────────────────

function computeSkipDecisionPhase(pendingGroups) {
  const decisionGroups = pendingGroups.filter(g => g.action !== 'update-cascade');
  if (decisionGroups.length === 0) return true;
  const actionTypes = new Set(decisionGroups.map(g => g.action));
  if (actionTypes.size > 1) return false;
  const itemCount = decisionGroups.reduce((sum, g) => sum + g.itemIds.length, 0);
  return itemCount <= 2;
}

function outputJson(lassoDir, queueData, refsResult, scanResult, stats) {
  const pending = updateQueue.getPending(queueData);
  const pendingGroups = queueData.groups.filter(g => g.status === 'pending');

  const output = {
    status: refsResult.status === 'blocked' ? 'blocked' : (stats.pending === 0 ? 'clean' : 'pending'),
    skipDecisionPhase: computeSkipDecisionPhase(pendingGroups),
    autoFixed: refsResult.autoFixed || [],
    blockers: refsResult.blockers || [],
    stats,
    items: pending.map(item => ({
      id: item.id,
      docId: item.docId,
      docName: item.docName,
      direction: item.direction,
      status: item.status,
      groupId: item.groupId,
      codeDate: item.codeDate,
      docDate: item.docDate,
      changedFiles: item.changedFiles,
      docDiff: item.docDiff,
    })),
    groups: pendingGroups.map(g => {
      const groupOut = {
        id: g.id,
        label: g.label,
        action: g.action,
        itemIds: g.itemIds,
        blockedBy: g.blockedBy,
        blocked: updateQueue.isGroupBlocked(queueData, g),
        unresolvedBlockingGroupIds: updateQueue.getUnresolvedBlockingGroupIds(queueData, g),
      };
      if (g.action === 'plan-code' && g.itemIds && g.itemIds.length > 0) {
        const sourceDocIds = g.itemIds
          .map(id => queueData.items.find(i => i.id === id))
          .filter(Boolean)
          .map(item => item.docId);
        const dup = planResolve.findDuplicatePlan(lassoDir, sourceDocIds);
        if (dup.duplicate && dup.existingFile) {
          groupOut.existingPlan = dup.existingFile;
        }
        // Enrich with doc content + referenced code for slash command consumption
        const refsData = refsJson.load(lassoDir);
        groupOut.docLeadsData = g.itemIds
          .map(id => queueData.items.find(i => i.id === id))
          .filter(Boolean)
          .map(item => collectData.collectDocLeadsData(lassoDir, item, refsData));
      }
      if (g.action === 'update-docs' && g.itemIds && g.itemIds.length > 0) {
        const refsDataForCodeLeads = refsJson.load(lassoDir);
        groupOut.codeLeadsData = g.itemIds
          .map(id => queueData.items.find(i => i.id === id))
          .filter(Boolean)
          .map(item => collectData.collectCodeLeadsData(lassoDir, item, refsDataForCodeLeads, refsResult));
      }
      return groupOut;
    }),
  };

  // When there are pending plans and uncommitted code, surface so the agent can prompt before continuing
  if (output.status === 'pending' && refsResult.gitContext) {
    const pendingPlans = planResolve.findPendingPlans(lassoDir);
    if (pendingPlans.length > 0 && hasUncommittedCode(refsResult.gitContext)) {
      output.unresolvedPlanWithUncommittedCode = true;
      output.pendingPlanFiles = pendingPlans.map(p => p.file);
    }
  }

  console.log(JSON.stringify(output, null, 2));
}

function outputHuman(queueData, refsResult, scanResult, stats, pending) {
  // Report auto-fixes (brief)
  if (refsResult.autoFixed && refsResult.autoFixed.length > 0) {
    logger.success(`Refs validated (${refsResult.autoFixed.length} auto-fixed).`);
  }

  // Report blockers
  if (refsResult.blockers && refsResult.blockers.length > 0) {
    logger.error(`${refsResult.blockers.length} MISSING ref(s) — resolve before updating:`);
    for (const b of refsResult.blockers) {
      console.log(`  ${b.nugget}: ${b.file} (${b.reason})`);
    }
    return;
  }

  if (stats.pending === 0) {
    logger.success('Everything in sync. No pending updates.');
    return;
  }

  // Show groups
  const pendingGroups = queueData.groups.filter(g => g.status === 'pending');

  // Skip-decision fast path: brief summary instead of full group listing
  if (computeSkipDecisionPhase(pendingGroups)) {
    const decisionGroups = pendingGroups.filter(g => g.action !== 'update-cascade');
    const cascadeGroups = pendingGroups.filter(g => g.action === 'update-cascade');
    console.log('');
    for (const group of decisionGroups) {
      for (const itemId of group.itemIds) {
        const item = queueData.items.find(i => i.id === itemId);
        if (!item) continue;
        const dirDesc = item.direction === 'code-leads' ? 'code changed, doc needs updating'
          : item.direction === 'doc-leads' ? 'doc changed, code needs updating'
          : 'both changed';
        logger.info(`Update: ${item.docId} (${item.docName}) — ${dirDesc}.`);
      }
    }
    const cascadeItemCount = cascadeGroups.reduce((sum, g) => sum + g.itemIds.length, 0);
    if (cascadeItemCount > 0) {
      logger.info(`+ ${cascadeItemCount} downstream doc${cascadeItemCount === 1 ? '' : 's'} will update automatically.`);
    }
    logger.info('Run /lasso-update to resolve.');
    return;
  }

  console.log('');
  logger.info(`Update queue: ${stats.pending} pending, ${stats.resolved} resolved`);
  console.log('');

  for (const group of pendingGroups) {
    const items = group.itemIds
      .map(id => queueData.items.find(i => i.id === id))
      .filter(Boolean);
    const blocked = updateQueue.isGroupBlocked(queueData, group);
    const blockingIds = blocked ? updateQueue.getUnresolvedBlockingGroupIds(queueData, group) : [];

    const actionLabel = {
      'remove-docs': 'Remove',
      'update-docs': 'Update docs',
      'plan-code': 'Plan code',
      'cascade-review': 'Update downstream',  // legacy
      'update-cascade': 'Update downstream',
    }[group.action] || group.action;

    console.log(`  [${actionLabel}] ${group.label}${blocked ? ` (blocked by ${blockingIds.join(', ')})` : ''}`);
    for (const item of items) {
      const dirLabel = item.direction === 'both' ? 'both' : item.direction;
      console.log(`    ${item.docId} ${item.docName} (${dirLabel})`);
    }
    console.log('');
  }

  // Ungrouped pending items
  const ungrouped = pending.filter(i => !i.groupId);
  if (ungrouped.length > 0) {
    console.log(`  [Ungrouped] ${ungrouped.length} item(s):`);
    for (const item of ungrouped) {
      console.log(`    ${item.docId} ${item.docName} (${item.direction})`);
    }
    console.log('');
  }

  logger.info('Run /lasso-update to review and resolve these items.');
}

// ── Git Helpers (adapted from sync.js) ──────────────────────────────────

function getChangeSummary(gitContext, manifest, lassoDir, preloadedState) {
  if (gitContext.mode === 'no-git') return null;

  let state;
  if (preloadedState) {
    state = preloadedState;
  } else {
    const syncStateModule = require('../sync/sync-state');
    state = lassoDir ? syncStateModule.load(lassoDir) : { lastSyncCommit: null, repoCommits: null };
  }

  if (gitContext.mode === 'single-repo') {
    const repo = gitContext.repos[0];
    const lastSyncCommit = state.lastSyncCommit;
    const status = gitOps.validateLastSyncCommit(lastSyncCommit, repo.repoPath);
    if (status === 'none' || status === 'invalid') {
      return { changedFiles: new Set(), renames: new Map(), addedFiles: new Set(), deletedFiles: new Set() };
    }
    return gitOps.getChangeSummary(repo.repoPath, lastSyncCommit, '');
  }

  if (gitContext.mode === 'multi-repo') {
    const merged = { changedFiles: new Set(), renames: new Map(), addedFiles: new Set(), deletedFiles: new Set() };
    const repoCommits = state.repoCommits || {};

    for (const repo of gitContext.repos) {
      if (!repo.isGit) continue;
      const lastSyncCommit = repoCommits[repo.prefix] || repo.lastSyncCommit;
      const status = gitOps.validateLastSyncCommit(lastSyncCommit, repo.repoPath);
      if (status === 'none' || status === 'invalid') continue;
      const prefix = repo.prefix || '';
      const summary = gitOps.getChangeSummary(repo.repoPath, lastSyncCommit, prefix);
      for (const f of summary.changedFiles) merged.changedFiles.add(f);
      for (const [k, v] of summary.renames) merged.renames.set(k, v);
      for (const f of summary.addedFiles) merged.addedFiles.add(f);
      for (const f of summary.deletedFiles) merged.deletedFiles.add(f);
    }

    return merged;
  }

  return null;
}

function getForceChangeSummary(gitContext) {
  if (gitContext.mode === 'no-git') return null;
  return gitOps.getForceChangeSummary ? gitOps.getForceChangeSummary(gitContext) : null;
}

/**
 * True if any repo in gitContext has uncommitted or staged changes.
 * Used to prompt user when they have unresolved plans + uncommitted code.
 */
function hasUncommittedCode(gitContext) {
  if (!gitContext || !gitContext.repos || gitContext.repos.length === 0) return false;
  for (const repo of gitContext.repos) {
    if (!repo.isGit || !repo.repoPath) continue;
    try {
      const changes = gitOps.getChanges(repo.repoPath, null);
      if (changes.uncommitted.length > 0 || changes.staged.length > 0) return true;
    } catch (_) {
      // ignore per-repo errors
    }
  }
  return false;
}
module.exports = {
  run,
  outputJson,
  computeSkipDecisionPhase,
  getFlagValue,
  getChangeSummary,
  getForceChangeSummary,
  autoResolveItems,
};
