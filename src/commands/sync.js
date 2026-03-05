'use strict';

const fs = require('fs');
const path = require('path');
const logger = require('../util/logger');

const parseMarkdown = require('../sync/parse-markdown');
const gitOps = require('../sync/git-ops');
const validateRefs = require('../sync/validate-refs');
const autoFix = require('../sync/auto-fix');
const rebuild = require('../sync/rebuild');
const refsJson = require('../sync/refs-json');
const statusMod = require('../sync/status');
const docHistory = require('../sync/doc-history');
const gitContextHelpers = require('../sync/git-context-helpers');
const { ensureManifest } = require('../sync/manifest-rebuild');
const { verifyAndRestoreAgentSpecs } = require('../util/agent-specs');
const { isNoSync } = require('../util/config');
const { validateMermaidBlocks } = require('../sync/validate-mermaid');

/**
 * lasso sync -- Deterministic drift detection and auto-resolution.
 *
 * Default (terminal):  Full validation + stale detection (human-readable output)
 * --collect:           Run deterministic sync + collect stale data as JSON
 *                      Used by /lasso-update Claude Code command for native analysis
 * --write-plan:        Read .lasso/.state/sync-analysis.json and write revision plan
 *                      Used by /lasso-update after Claude Code analysis step
 * --refs-only:         Validate all refs, auto-fix drift (no stale detection)
 */

function run(lassoDir, args) {
  if (!lassoDir) {
    logger.error('No .lasso/ directory found. Run "lasso init" first.');
    process.exit(2);
  }

  ensureManifest(lassoDir);

  if (isNoSync(lassoDir)) {
    // no sync: only rebuild MANIFEST (no refs, no git, no stale detection)
    const { rebuildManifest } = require('../sync/manifest-rebuild');
    rebuildManifest(lassoDir);
    logger.success('MANIFEST.md rebuilt (no-sync mode).');
    process.exit(0);
  }

  const { restored: agentRestored } = verifyAndRestoreAgentSpecs(lassoDir);
  if (agentRestored.length > 0) {
    logger.info(`Restored ${agentRestored.length} agent spec(s) from package: ${agentRestored.map(r => `.lasso/${r}`).join(', ')}`);
  }

  const isCollect = args.includes('--collect');
  const isWritePlan = args.includes('--write-plan');
  const isRefsOnly = args.includes('--refs-only');
  const isForce = args.includes('--force');
  const projectRoot = path.dirname(lassoDir);

  // Internal: collect mode for Claude Code native analysis
  if (isCollect) {
    runCollect(lassoDir, projectRoot, isForce);
    return;
  }

  // Internal: write-plan mode after Claude Code analysis
  if (isWritePlan) {
    runWritePlan(lassoDir, projectRoot);
    return;
  }

  // Print note when git is absent (refs messaging is derived from git)
  const manifest = parseMarkdown.parseManifest(lassoDir);
  const gitContext = manifest ? gitOps.detectGitContext(projectRoot, manifest.gitRepos) : { mode: 'no-git' };
  if (gitContext.mode === 'no-git') {
    logger.info('No git detected. Code references may not reflect current codebase state.');
    if (!isRefsOnly) {
      logger.info('Note: analysis works best with git,');
      logger.info('where git history provides a reliable sync baseline. Attempting anyway...');
    }
  }

  if (isRefsOnly) {
    const result = runFull(lassoDir, projectRoot, isForce);

    const hasMermaidIssuesRefsOnly = validateProcessMermaid(lassoDir);

    printResult(result, false);
    if (result.status === 'error') {
      process.exit(2);
    } else if (result.status === 'blocked') {
      process.exit(1);
    } else if (hasMermaidIssuesRefsOnly) {
      process.exit(1);
    } else {
      process.exit(0);
    }
    return;
  }

  // Capture change summary BEFORE runFull advances lastSyncCommit to HEAD.
  // Without this, runStale would compare HEAD..HEAD and find zero changes.
  const preStaleChanges = isForce ? null : precomputeChangeSummary(lassoDir, projectRoot);

  // Default: full validation + stale detection (deterministic, no LLM)
  const syncResult = runFull(lassoDir, projectRoot, isForce);
  printResult(syncResult, false);

  const hasMermaidIssues = validateProcessMermaid(lassoDir);
  if (hasMermaidIssues) {
    logger.error('Invalid Mermaid diagram(s) found in process documents. Fix diagrams before proceeding.');
    process.exit(1);
  }

  if (syncResult.status === 'error') {
    process.exit(2);
  }

  if (syncResult.status === 'blocked') {
    logger.error('Resolve blockers before running analysis.');
    process.exit(1);
  }

  // Run stale detection using pre-computed changes
  const staleResult = runStale(lassoDir, projectRoot, isForce, preStaleChanges);
  if (staleResult.status !== 'error') {
    let cascadeImpacts = { staleProcesses: [], staleTools: [], staleContexts: [] };
    if (staleResult.staleNuggets && staleResult.staleNuggets.length > 0) {
      const cascade = require('../sync/cascade');
      const docGraph = cascade.buildDocGraph(lassoDir);
      const staleIds = staleResult.staleNuggets.map(n => n.nuggetId);
      const impacts = cascade.findCascade(docGraph, staleIds);
      cascadeImpacts = {
        staleProcesses: cascade.filterByType(impacts, 'process'),
        staleTools: cascade.filterByType(impacts, 'tool'),
        staleContexts: cascade.filterByType(impacts, 'context'),
      };
    }
    printResult(staleResult, true, cascadeImpacts);
  }

  // Apply status transitions for stale nuggets
  if (staleResult.staleNuggets && staleResult.staleNuggets.length > 0) {
    const { bothChangedIds, transitions: conflictTransitions } =
      detectBothChanged(lassoDir, projectRoot, staleResult.staleNuggets);
    const codeLeadsTransitions = applyCodeLeadsTransitions(lassoDir, staleResult.staleNuggets, bothChangedIds);

    if (conflictTransitions.length > 0) {
      logger.warn(`${conflictTransitions.length} nugget(s) have both code and doc changes (conflict).`);
    }
    if (codeLeadsTransitions.length > 0) {
      logger.info(`${codeLeadsTransitions.length} nugget(s) transitioned to pending-review.`);
    }

    console.log('');
    logger.info('Use /lasso-update for full analysis and revision planning.');
  }

  // Auto-resolve completed plans and revisions
  const planResolve = require('../sync/plan-resolve');
  const staleIds = new Set((staleResult.staleNuggets || []).map(n => n.nuggetId));
  const resolveOpts = isForce ? { force: true } : undefined;
  const { resolvedPlans, skippedPlans, resolvedRevisions, skippedRevisions } = planResolve.resolveAll(lassoDir, projectRoot, staleIds, 'sync', resolveOpts);
  if (resolvedPlans.length > 0) {
    logger.success(`${resolvedPlans.length} plan(s) auto-resolved.`);
    for (const r of resolvedPlans) console.log(`  ${r.file}`);
  }
  if (skippedPlans.length > 0) {
    logger.warn(`${skippedPlans.length} pending plan(s) not resolved:`);
    for (const s of skippedPlans) {
      console.log(`  ${s.file}: ${s.reason}`);
    }
  }
  if (resolvedRevisions.length > 0) {
    logger.success(`${resolvedRevisions.length} revision(s) auto-resolved.`);
    for (const r of resolvedRevisions) console.log(`  ${r.file}`);
  }
  if (skippedRevisions.length > 0) {
    logger.warn(`${skippedRevisions.length} pending revision(s) not resolved:`);
    for (const s of skippedRevisions) {
      console.log(`  ${s.file}: ${s.reason}`);
    }
  }

  process.exit(0);
}

// ── Full Sync ───────────────────────────────────────────────────────────

function runFull(lassoDir, projectRoot, force) {
  const manifest = parseMarkdown.parseManifest(lassoDir);
  if (!manifest) {
    return { status: 'error', message: 'Cannot read MANIFEST.md' };
  }

  if (force) {
    logger.info('Force mode: re-validating all refs against full codebase...');
  }

  const refsData = refsJson.load(lassoDir);
  const gitContext = gitOps.detectGitContext(projectRoot, manifest.gitRepos);
  const changeSummary = force
    ? getForceChangeSummary(gitContext)
    : getChangeSummaryForContext(gitContext, manifest, lassoDir);

  const nuggetCount = Object.keys(refsData.refs).length;
  if (nuggetCount === 0) {
    const commitHash = gitContextHelpers.getCommitForContext(gitContext);
    const repoCommits = gitContextHelpers.getRepoCommitsForContext(gitContext);
    rebuild.updateRefsSync(lassoDir, refsData, commitHash, repoCommits);
    rebuild.updateManifestSync(lassoDir, commitHash, repoCommits);
    rebuild.rebuildManifestTables(lassoDir);

    return {
      status: 'clean',
      checked: 0,
      synced: 0,
      autoFixed: [],
      blockers: [],
      newCode: [],
      lastSyncCommit: commitHash,
    };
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

  const addedFiles = changeSummary ? changeSummary.addedFiles : new Set();
  const newCode = validateRefs.detectNewCode(addedFiles, refsData);

  const commitHash = gitContextHelpers.getCommitForContext(gitContext);
  const repoCommits = gitContextHelpers.getRepoCommitsForContext(gitContext);

  const indexStats = rebuild.updateRefsSync(lassoDir, refsData, commitHash, repoCommits);
  rebuild.updateManifestSync(lassoDir, commitHash, repoCommits);
  rebuild.rebuildManifestTables(lassoDir);

  // Record doc-history for any docs that don't have entries yet (e.g. machine-generated by scan)
  const historyData = docHistory.load(lassoDir);
  const allDocs = parseMarkdown.discoverAllDocFiles(lassoDir);
  let historyAdded = 0;
  for (const dirName of ['nuggets', 'processes', 'tools', 'contexts']) {
    for (const filePath of allDocs[dirName]) {
      const docId = path.basename(filePath, '.md');
      if (!docHistory.hasHistory(historyData, docId)) {
        docHistory.recordCreation(historyData, docId, {
          author: 'machine',
          source: 'cli',
          command: 'sync',
          summary: 'Initial creation',
        });
        historyAdded++;
      }
    }
  }
  if (historyAdded > 0) {
    docHistory.save(lassoDir, historyData);
  }

  const synced = results.filter(r => r.classification === validateRefs.DRIFT.SYNCED).length;

  return {
    status: blockers.length > 0 ? 'blocked' : (fixes.length > 0 ? 'fixed' : 'clean'),
    checked: results.length,
    synced,
    autoFixed: fixes,
    blockers,
    newCode,
    lastSyncCommit: commitHash,
    nuggetsIndexed: indexStats.nuggetsIndexed,
    filesIndexed: indexStats.filesIndexed,
  };
}

// ── Stale Detection ─────────────────────────────────────────────────────

function runStale(lassoDir, projectRoot, force, precomputedChanges) {
  const manifest = parseMarkdown.parseManifest(lassoDir);
  if (!manifest) {
    return { status: 'error', message: 'Cannot read MANIFEST.md' };
  }

  const refsData = refsJson.load(lassoDir);

  const staleNuggets = new Map();

  if (force) {
    // Force mode: treat ALL referenced files as changed
    logger.info('Force mode: treating all referenced files as changed...');
    for (const [filePath, nuggetIds] of Object.entries(refsData.byFile || {})) {
      for (const nuggetId of nuggetIds) {
        if (!staleNuggets.has(nuggetId)) {
          staleNuggets.set(nuggetId, { changedFiles: [] });
        }
        staleNuggets.get(nuggetId).changedFiles.push(filePath);
      }
    }
  } else {
    // Use pre-computed changes if available (avoids stale lastSyncCommit after runFull)
    let changeSummary = precomputedChanges || null;

    if (!changeSummary) {
      const gitContext = gitOps.detectGitContext(projectRoot, manifest.gitRepos);

      if (gitContext.mode === 'no-git') {
        logger.warn('Git not available. Stale detection requires git to compare against the last sync commit.');
        logger.info('Run "lasso init" to verify git setup, or see INSTALL.md for git configuration.');
        return { status: 'no-git', staleNuggets: [] };
      }

      changeSummary = getChangeSummaryForContext(gitContext, manifest, lassoDir);
    }

    if (!changeSummary || changeSummary.changedFiles.size === 0) {
      return { status: 'clean', staleNuggets: [] };
    }

    for (const changedFile of changeSummary.changedFiles) {
      const nuggetIds = refsJson.getNuggetsForFile(refsData, changedFile);
      for (const nuggetId of nuggetIds) {
        if (!staleNuggets.has(nuggetId)) {
          staleNuggets.set(nuggetId, { changedFiles: [] });
        }
        staleNuggets.get(nuggetId).changedFiles.push(changedFile);
      }
    }
  }

  const nuggets = parseMarkdown.loadNuggets(lassoDir, null);
  const nuggetNameMap = new Map(nuggets.map(n => [n.id, n.name]));

  const staleList = [];
  for (const [nuggetId, info] of staleNuggets) {
    staleList.push({
      nuggetId,
      nuggetName: nuggetNameMap.get(nuggetId) || nuggetId,
      changedFiles: info.changedFiles,
    });
  }

  return {
    status: staleList.length > 0 ? 'stale' : 'clean',
    staleNuggets: staleList,
  };
}

// ── Status Transitions ──────────────────────────────────────────────────

/**
 * Apply code-leads status transitions for stale nuggets.
 * When code changes make a nugget stale, transition active → pending-review.
 *
 * @param {string} lassoDir
 * @param {Array} staleNuggets - From runStale(): [{ nuggetId, nuggetName, changedFiles }]
 * @param {Set<string>} [bothChangedIds] - Nugget IDs with both-changed conflict (skip these)
 * @returns {Array} - Status transitions applied: [{ nuggetId, filePath, oldStatus, newStatus }]
 */
function applyCodeLeadsTransitions(lassoDir, staleNuggets, bothChangedIds) {
  const skipIds = bothChangedIds || new Set();
  const transitions = [];

  for (const stale of staleNuggets) {
    if (skipIds.has(stale.nuggetId)) continue;

    // Find the document file for this nugget
    const nuggetFiles = parseMarkdown.discoverNuggetFiles(lassoDir);
    const nuggetFile = nuggetFiles.find(f => {
      const parsed = parseMarkdown.parseDocument(f, 'nugget');
      return parsed && parsed.id === stale.nuggetId;
    });

    if (!nuggetFile) continue;

    const currentStatus = statusMod.readDocumentStatus(nuggetFile);

    if (currentStatus === 'draft') continue;

    if (currentStatus === 'active') {
      const result = statusMod.updateDocumentStatus(nuggetFile, 'pending-review');
      if (result.success) {
        transitions.push({
          nuggetId: stale.nuggetId,
          filePath: nuggetFile,
          oldStatus: result.oldStatus,
          newStatus: result.newStatus,
        });
        logger.info(`  Status: ${stale.nuggetId} active → pending-review (code changed)`);
      }
    }
  }

  return transitions;
}

/**
 * Detect nuggets where both code and docs changed independently (both-changed conflict).
 * Cross-references stale nuggets (code changed) with doc-side git changes (human edits).
 *
 * @param {string} lassoDir
 * @param {string} projectRoot
 * @param {Array} staleNuggets - From runStale()
 * @returns {{ bothChangedIds: Set<string>, transitions: Array }}
 */
function detectBothChanged(lassoDir, projectRoot, staleNuggets) {
  const bothChangedIds = new Set();
  const transitions = [];

  // Get doc-side changes via git
  const docChanges = gitOps.getDocChanges(projectRoot, lassoDir);
  if (docChanges.size === 0) {
    return { bothChangedIds, transitions };
  }

  // Load doc-history to distinguish human vs machine edits
  const historyData = docHistory.load(lassoDir);

  // Build a map of nugget ID → file path from stale nuggets
  const nuggetFiles = parseMarkdown.discoverNuggetFiles(lassoDir);
  const nuggetFileMap = new Map();
  for (const f of nuggetFiles) {
    const parsed = parseMarkdown.parseDocument(f, 'nugget');
    if (parsed && parsed.id) {
      nuggetFileMap.set(parsed.id, { filePath: f, relPath: path.relative(projectRoot, f) });
    }
  }

  for (const stale of staleNuggets) {
    const info = nuggetFileMap.get(stale.nuggetId);
    if (!info) continue;

    // Check if this document's file also has changes
    if (!docChanges.has(info.relPath)) continue;

    // Check if the doc change is from a human (not just machine revision)
    const latestHuman = docHistory.getLatestHumanRevision(historyData, stale.nuggetId);
    const latestMachine = docHistory.getLatestMachineRevision
      ? docHistory.getLatestMachineRevision(historyData, stale.nuggetId)
      : null;

    // If there's a human revision more recent than the last machine revision,
    // this is a genuine both-changed conflict
    let isHumanChanged = false;
    if (latestHuman) {
      if (!latestMachine) {
        isHumanChanged = true;
      } else {
        const humanDate = new Date(latestHuman.date).getTime();
        const machineDate = new Date(latestMachine.date).getTime();
        isHumanChanged = humanDate > machineDate;
      }
    }

    if (!isHumanChanged) continue;

    bothChangedIds.add(stale.nuggetId);

    const currentStatus = statusMod.readDocumentStatus(info.filePath);
    if (currentStatus === 'draft') continue;
    if (currentStatus !== 'conflict' && currentStatus !== 'deprecated') {
      const result = statusMod.updateDocumentStatus(info.filePath, 'conflict');
      if (result.success) {
        transitions.push({
          nuggetId: stale.nuggetId,
          filePath: info.filePath,
          oldStatus: result.oldStatus,
          newStatus: result.newStatus,
        });
        logger.warn(`  Status: ${stale.nuggetId} ${result.oldStatus} → conflict (both code and doc changed)`);
      }
    }
  }

  return { bothChangedIds, transitions };
}

// ── Collect Mode (for Claude Code native analysis) ──────────────────────

/**
 * Run deterministic sync + collect stale nugget data as JSON.
 * No LLM calls. Outputs JSON to stdout for the /lasso-update slash command.
 */
function runCollect(lassoDir, projectRoot, force) {
  const collectData = require('../sync/collect-data');
  const cascade = require('../sync/cascade');

  // Capture pre-sync commit before runFull advances it to HEAD
  const preSyncRefsData = refsJson.load(lassoDir);
  const preSyncCommit = preSyncRefsData.lastSyncCommit || null;

  // Pre-compute stale changes before runFull updates lastSyncCommit
  const preStaleChangesCollect = force ? null : precomputeChangeSummary(lassoDir, projectRoot);

  // Redirect stdout logging to stderr so JSON output stays clean
  const origLog = console.log;
  console.log = (...args) => process.stderr.write(args.join(' ') + '\n');

  const syncResult = runFull(lassoDir, projectRoot, force);

  console.log = origLog;

  if (syncResult.status === 'blocked') {
    process.stdout.write(JSON.stringify({
      status: 'blocked',
      blockers: syncResult.blockers,
      autoFixed: syncResult.autoFixed || [],
      staleNuggets: [],
      staleProcesses: [],
      staleTools: [],
      staleContexts: [],
    }, null, 2) + '\n');
    process.exit(1);
  }

  // Detect stale nuggets — if no git, fall back to treating all as stale
  const manifest = parseMarkdown.parseManifest(lassoDir);
  const refsData = refsJson.load(lassoDir);
  const gitContext = gitOps.detectGitContext(projectRoot, manifest.gitRepos);
  const effectiveForce = force || gitContext.mode === 'no-git';

  const staleResult = runStale(lassoDir, projectRoot, effectiveForce, effectiveForce ? null : preStaleChangesCollect);

  if (staleResult.staleNuggets.length === 0) {
    // Still check for resolvable plans/revisions even when no stale nuggets
    const planResolveClean = require('../sync/plan-resolve');
    const collectResolveOpts = force ? { force: true } : undefined;
    const { resolvedPlans: rp, skippedPlans: sp, resolvedRevisions: rr, skippedRevisions: sr } = planResolveClean.resolveAll(lassoDir, projectRoot, new Set(), 'sync', collectResolveOpts);

    process.stdout.write(JSON.stringify({
      status: 'clean',
      blockers: [],
      autoFixed: syncResult.autoFixed || [],
      staleNuggets: [],
      staleProcesses: [],
      staleTools: [],
      staleContexts: [],
      statusTransitions: [],
      resolvedPlans: rp.map(r => r.file),
      resolvedRevisions: rr.map(r => r.file),
      skippedPlans: sp.map(s => ({ file: s.file, reason: s.reason })),
      skippedRevisions: sr.map(s => ({ file: s.file, reason: s.reason })),
    }, null, 2) + '\n');
    process.exit(0);
  }

  // Apply status transitions for stale nuggets
  const { bothChangedIds, transitions: conflictTransitions } =
    detectBothChanged(lassoDir, projectRoot, staleResult.staleNuggets);
  const codeLeadsTransitions = applyCodeLeadsTransitions(lassoDir, staleResult.staleNuggets, bothChangedIds);
  const allTransitions = [...conflictTransitions, ...codeLeadsTransitions];

  // Collect nugget data (content + diffs)
  const staleNuggetData = staleResult.staleNuggets.map(stale =>
    collectData.collectNuggetData(lassoDir, stale, gitContext, refsData, { preSyncCommit, force })
  );

  // Build cascade for stale nuggets and collect process, tool, and context data
  const docGraph = cascade.buildDocGraph(lassoDir);
  const staleIds = staleResult.staleNuggets.map(n => n.nuggetId);
  const cascadeImpacts = cascade.findCascade(docGraph, staleIds);
  const processImpacts = cascade.filterByType(cascadeImpacts, 'process');
  const toolImpacts = cascade.filterByType(cascadeImpacts, 'tool');
  const contextImpacts = cascade.filterByType(cascadeImpacts, 'context');

  const staleProcessData = processImpacts.map(impact =>
    collectData.collectProcessData(lassoDir, impact, staleIds)
  );
  const staleToolData = toolImpacts.map(impact =>
    collectData.collectToolData(lassoDir, impact, staleIds)
  );
  const staleContextData = contextImpacts.map(impact =>
    collectData.collectContextData(lassoDir, impact, staleIds)
  );

  // Auto-resolve completed plans and revisions
  const planResolve = require('../sync/plan-resolve');
  const staleIdSet = new Set(staleIds);
  const collectResolveOpts2 = force ? { force: true } : undefined;
  const { resolvedPlans, skippedPlans, resolvedRevisions, skippedRevisions } = planResolve.resolveAll(lassoDir, projectRoot, staleIdSet, 'sync', collectResolveOpts2);

  process.stdout.write(JSON.stringify({
    status: 'ok',
    blockers: [],
    autoFixed: syncResult.autoFixed || [],
    staleNuggets: staleNuggetData,
    staleProcesses: staleProcessData,
    staleTools: staleToolData,
    staleContexts: staleContextData,
    statusTransitions: allTransitions.map(t => ({
      nuggetId: t.nuggetId,
      oldStatus: t.oldStatus,
      newStatus: t.newStatus,
    })),
    resolvedPlans: resolvedPlans.map(r => r.file),
    resolvedRevisions: resolvedRevisions.map(r => r.file),
    skippedPlans: skippedPlans.map(s => ({ file: s.file, reason: s.reason })),
    skippedRevisions: skippedRevisions.map(s => ({ file: s.file, reason: s.reason })),
  }, null, 2) + '\n');
  process.exit(0);
}

// ── Write Plan Mode (after Claude Code analysis) ─────────────────────────

/**
 * Read .lasso/.state/sync-analysis.json (written by Claude Code) and write the revision plan.
 * Updates refs.json analysis tracking and cleans up the temp file.
 */
function runWritePlan(lassoDir, projectRoot) {
  const stateDir = path.join(lassoDir, '.state');
  const analysisFile = path.join(stateDir, 'sync-analysis.json');

  if (!fs.existsSync(analysisFile)) {
    logger.error('No sync analysis found at .lasso/.state/sync-analysis.json');
    logger.error('Run /lasso-update to generate analysis.');
    process.exit(2);
  }

  let analysis;
  try {
    analysis = JSON.parse(fs.readFileSync(analysisFile, 'utf8'));
  } catch (e) {
    logger.error(`Cannot parse sync analysis: ${e.message}`);
    process.exit(2);
  }

  const nuggetAnalyses = analysis.nuggetAnalyses || [];
  const processAnalyses = analysis.processAnalyses || [];
  const toolAnalyses = analysis.toolAnalyses || [];
  const contextAnalyses = analysis.contextAnalyses || [];

  const needsRevision = nuggetAnalyses.filter(a => a.needsRevision);
  const processesNeedRevision = processAnalyses.filter(p => p.needsRevision);
  const toolsNeedRevision = toolAnalyses.filter(t => t.needsRevision);
  const contextsNeedRevision = contextAnalyses.filter(c => c.needsRevision);

  // Update refs.json analysis tracking (per nugget)
  const manifest = parseMarkdown.parseManifest(lassoDir);
  const gitContext = gitOps.detectGitContext(projectRoot, manifest ? manifest.gitRepos : null);
  const currentHead = gitContext.mode !== 'no-git' ? (gitContext.repos[0]?.currentHead || null) : null;

  const refsData = refsJson.load(lassoDir);
  const now = new Date().toISOString();
  for (const a of nuggetAnalyses) {
    const entry = refsData.refs[a.nuggetId];
    if (entry) {
      entry.lastAnalysis = now;
      entry.lastAnalysisCommit = currentHead;
    }
  }
  refsJson.save(lassoDir, refsData);

  // Clean up temp file
  try { fs.unlinkSync(analysisFile); } catch (e) { /* ignore */ }

  if (needsRevision.length === 0 && processesNeedRevision.length === 0 &&
      toolsNeedRevision.length === 0 && contextsNeedRevision.length === 0) {
    logger.success('No documents need revision. Sync complete.');
    process.exit(0);
  }

  // Build cascade context for the plan (impacts not already in process/tool/context analyses)
  const cascade = require('../sync/cascade');
  const docGraph = cascade.buildDocGraph(lassoDir);
  const changedIds = needsRevision.map(a => a.nuggetId);
  const cascadeImpacts = cascade.findCascade(docGraph, changedIds);
  const analyzedIds = new Set([
    ...processesNeedRevision.map(p => p.processId),
    ...toolsNeedRevision.map(t => t.toolId),
    ...contextsNeedRevision.map(c => c.contextId),
  ]);
  const otherCascadeImpacts = cascadeImpacts.filter(i => !analyzedIds.has(i.id));

  const planPath = writeRevisionPlan(lassoDir, needsRevision, otherCascadeImpacts, processAnalyses, toolAnalyses, contextAnalyses);

  if (planPath) {
    logger.info(`Revision plan written to: ${planPath}`);
    logger.info('Review the plan, then use /lasso-update in your IDE to apply revisions.');
  }
  process.exit(0);
}

/**
 * Write a revision plan file from analysis results.
 * @param {string} lassoDir
 * @param {Array} analyses - Nugget analyses
 * @param {Array} cascadeImpacts - Other cascade impacts (excluding analyzed process/tool/context)
 * @param {Array} [processAnalyses]
 * @param {Array} [toolAnalyses]
 * @param {Array} [contextAnalyses]
 */
// Revision plans go to .lasso/revisions/ (generated by sync --analyze).
// Pre-revision backups go to .lasso/revisions/backup/ (created by revise).
function writeRevisionPlan(lassoDir, analyses, cascadeImpacts, processAnalyses, toolAnalyses, contextAnalyses) {
  const planResolveDedup = require('../sync/plan-resolve');

  const processList = processAnalyses || [];
  const toolList = toolAnalyses || [];
  const contextList = contextAnalyses || [];
  const processesNeedingRevision = processList.filter(p => p.needsRevision);
  const toolsNeedingRevision = toolList.filter(t => t.needsRevision);
  const contextsNeedingRevision = contextList.filter(c => c.needsRevision);

  // Collect all doc IDs and check for duplicates before writing
  const allStaleDocIds = [
    ...analyses.map(a => a.nuggetId),
    ...processesNeedingRevision.map(p => p.processId),
    ...toolsNeedingRevision.map(t => t.toolId),
    ...contextsNeedingRevision.map(c => c.contextId),
  ];

  const dupCheck = planResolveDedup.findDuplicateRevision(lassoDir, allStaleDocIds);
  if (dupCheck.duplicate) {
    logger.info(`Skipping revision plan — pending revision already exists: ${dupCheck.existingFile}`);
    return null;
  }

  const revisionsDir = path.join(lassoDir, 'revisions');
  fs.mkdirSync(revisionsDir, { recursive: true });

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const planPath = path.join(revisionsDir, `rev-${timestamp}.md`);

  // Partition nuggets by changeType
  const conceptualNuggets = analyses.filter(a => a.changeType === 'conceptual');
  const additiveNuggets = analyses.filter(a => a.changeType !== 'conceptual');

  // Partition processes by changeType
  const conceptualProcesses = processesNeedingRevision.filter(p => p.changeType === 'conceptual');
  const additiveProcesses = processesNeedingRevision.filter(p => p.changeType !== 'conceptual');

  const conceptualTools = toolsNeedingRevision.filter(t => t.changeType === 'conceptual');
  const additiveTools = toolsNeedingRevision.filter(t => t.changeType !== 'conceptual');
  const conceptualContexts = contextsNeedingRevision.filter(c => c.changeType === 'conceptual');
  const additiveContexts = contextsNeedingRevision.filter(c => c.changeType !== 'conceptual');

  const headerLines = [
    '# Revision Plan',
    '',
    `> **Status:** pending`,
    `> **Stale Documents:** ${allStaleDocIds.join(', ')}`,
    `> Generated: ${new Date().toISOString()}`,
    `> Nuggets: ${analyses.length} (${conceptualNuggets.length} conceptual, ${additiveNuggets.length} additive)`,
    `> Processes: ${processesNeedingRevision.length} (${conceptualProcesses.length} conceptual, ${additiveProcesses.length} additive)`,
  ];
  if (toolsNeedingRevision.length > 0) {
    headerLines.push(`> Tools: ${toolsNeedingRevision.length} (${conceptualTools.length} conceptual, ${additiveTools.length} additive)`);
  }
  if (contextsNeedingRevision.length > 0) {
    headerLines.push(`> Contexts: ${contextsNeedingRevision.length} (${conceptualContexts.length} conceptual, ${additiveContexts.length} additive)`);
  }
  headerLines.push('', '');
  const lines = headerLines;

  // ── Conceptual Revisions ────────────────────────────────────────────
  if (conceptualNuggets.length > 0 || conceptualProcesses.length > 0 ||
      conceptualTools.length > 0 || conceptualContexts.length > 0) {
    lines.push('## Conceptual Revisions');
    lines.push('');
    lines.push('These changes invalidate or contradict existing documentation and require correction.');
    lines.push('');

    if (conceptualNuggets.length > 0) {
      lines.push('### Nuggets');
      lines.push('');
      lines.push('| Nugget | Confidence | Notes |');
      lines.push('|--------|------------|-------|');

      for (const a of conceptualNuggets) {
        lines.push(`| ${a.nuggetId} (${a.nuggetName}) | ${a.confidence} | ${a.revisionNotes.replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`);
      }

      lines.push('');

      for (const a of conceptualNuggets) {
        lines.push(`#### ${a.nuggetId}: ${a.nuggetName}`);
        lines.push('');
        lines.push(`**Confidence:** ${a.confidence}`);
        lines.push('');
        lines.push(a.revisionNotes);
        lines.push('');
        if (a.changedFiles && a.changedFiles.length > 0) {
          lines.push('**Changed files:**');
          for (const f of a.changedFiles) {
            lines.push(`- ${f}`);
          }
          lines.push('');
        }
      }
    }

    if (conceptualProcesses.length > 0) {
      lines.push('### Processes');
      lines.push('');
      lines.push('| Process | Confidence | Triggering Nuggets | Affected Sections | Notes |');
      lines.push('|---------|------------|--------------------|--------------------|-------|');

      for (const p of conceptualProcesses) {
        const triggers = p.triggeringNuggets.join(', ');
        const sections = p.affectedSections.join(', ');
        const notes = (p.revisionNotes || '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
        lines.push(`| ${p.processId} (${p.processName}) | ${p.confidence} | ${triggers} | ${sections} | ${notes} |`);
      }

      lines.push('');

      for (const p of conceptualProcesses) {
        lines.push(`#### ${p.processId}: ${p.processName}`);
        lines.push('');
        lines.push(`**Confidence:** ${p.confidence}`);
        lines.push('');
        lines.push(`**Triggering Nuggets:** ${p.triggeringNuggets.join(', ')}`);
        lines.push('');
        lines.push(`**Affected Sections:** ${p.affectedSections.join(', ')}`);
        lines.push('');
        lines.push(p.revisionNotes);
        lines.push('');
      }
    }

    if (conceptualTools.length > 0) {
      lines.push('### Tools');
      lines.push('');
      lines.push('| Tool | Confidence | Triggering Nuggets | Affected Sections | Notes |');
      lines.push('|------|------------|--------------------|--------------------|-------|');

      for (const t of conceptualTools) {
        const triggers = (t.triggeringNuggets || []).join(', ');
        const sections = (t.affectedSections || []).join(', ');
        const notes = (t.revisionNotes || '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
        lines.push(`| ${t.toolId} (${t.toolName}) | ${t.confidence} | ${triggers} | ${sections} | ${notes} |`);
      }

      lines.push('');

      for (const t of conceptualTools) {
        lines.push(`#### ${t.toolId}: ${t.toolName}`);
        lines.push('');
        lines.push(`**Confidence:** ${t.confidence}`);
        lines.push('');
        lines.push(`**Triggering Nuggets:** ${(t.triggeringNuggets || []).join(', ')}`);
        lines.push('');
        lines.push(`**Affected Sections:** ${(t.affectedSections || []).join(', ')}`);
        lines.push('');
        lines.push(t.revisionNotes);
        lines.push('');
      }
    }

    if (conceptualContexts.length > 0) {
      lines.push('### Contexts');
      lines.push('');
      lines.push('| Context | Confidence | Triggering Nuggets | Affected Sections | Notes |');
      lines.push('|---------|------------|--------------------|--------------------|-------|');

      for (const c of conceptualContexts) {
        const triggers = (c.triggeringNuggets || []).join(', ');
        const sections = (c.affectedSections || []).join(', ');
        const notes = (c.revisionNotes || '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
        lines.push(`| ${c.contextId} (${c.contextName}) | ${c.confidence} | ${triggers} | ${sections} | ${notes} |`);
      }

      lines.push('');

      for (const c of conceptualContexts) {
        lines.push(`#### ${c.contextId}: ${c.contextName}`);
        lines.push('');
        lines.push(`**Confidence:** ${c.confidence}`);
        lines.push('');
        lines.push(`**Triggering Nuggets:** ${(c.triggeringNuggets || []).join(', ')}`);
        lines.push('');
        lines.push(`**Affected Sections:** ${(c.affectedSections || []).join(', ')}`);
        lines.push('');
        lines.push(c.revisionNotes);
        lines.push('');
      }
    }
  }

  // ── Additive Revisions ──────────────────────────────────────────────
  if (additiveNuggets.length > 0 || additiveProcesses.length > 0 ||
      additiveTools.length > 0 || additiveContexts.length > 0) {
    lines.push('## Additive Revisions');
    lines.push('');
    lines.push('These changes add new concepts or coverage without invalidating existing documentation.');
    lines.push('');

    if (additiveNuggets.length > 0) {
      lines.push('### Nuggets');
      lines.push('');
      lines.push('| Nugget | Confidence | Notes |');
      lines.push('|--------|------------|-------|');

      for (const a of additiveNuggets) {
        lines.push(`| ${a.nuggetId} (${a.nuggetName}) | ${a.confidence} | ${a.revisionNotes.replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`);
      }

      lines.push('');

      for (const a of additiveNuggets) {
        lines.push(`#### ${a.nuggetId}: ${a.nuggetName}`);
        lines.push('');
        lines.push(`**Confidence:** ${a.confidence}`);
        lines.push('');
        lines.push(a.revisionNotes);
        lines.push('');
        if (a.changedFiles && a.changedFiles.length > 0) {
          lines.push('**Changed files:**');
          for (const f of a.changedFiles) {
            lines.push(`- ${f}`);
          }
          lines.push('');
        }
      }
    }

    if (additiveProcesses.length > 0) {
      lines.push('### Processes');
      lines.push('');
      lines.push('| Process | Confidence | Triggering Nuggets | Affected Sections | Notes |');
      lines.push('|---------|------------|--------------------|--------------------|-------|');

      for (const p of additiveProcesses) {
        const triggers = p.triggeringNuggets.join(', ');
        const sections = p.affectedSections.join(', ');
        const notes = (p.revisionNotes || '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
        lines.push(`| ${p.processId} (${p.processName}) | ${p.confidence} | ${triggers} | ${sections} | ${notes} |`);
      }

      lines.push('');

      for (const p of additiveProcesses) {
        lines.push(`#### ${p.processId}: ${p.processName}`);
        lines.push('');
        lines.push(`**Confidence:** ${p.confidence}`);
        lines.push('');
        lines.push(`**Triggering Nuggets:** ${p.triggeringNuggets.join(', ')}`);
        lines.push('');
        lines.push(`**Affected Sections:** ${p.affectedSections.join(', ')}`);
        lines.push('');
        lines.push(p.revisionNotes);
        lines.push('');
      }
    }

    if (additiveTools.length > 0) {
      lines.push('### Tools');
      lines.push('');
      lines.push('| Tool | Confidence | Triggering Nuggets | Affected Sections | Notes |');
      lines.push('|------|------------|--------------------|--------------------|-------|');

      for (const t of additiveTools) {
        const triggers = (t.triggeringNuggets || []).join(', ');
        const sections = (t.affectedSections || []).join(', ');
        const notes = (t.revisionNotes || '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
        lines.push(`| ${t.toolId} (${t.toolName}) | ${t.confidence} | ${triggers} | ${sections} | ${notes} |`);
      }

      lines.push('');

      for (const t of additiveTools) {
        lines.push(`#### ${t.toolId}: ${t.toolName}`);
        lines.push('');
        lines.push(`**Confidence:** ${t.confidence}`);
        lines.push('');
        lines.push(`**Triggering Nuggets:** ${(t.triggeringNuggets || []).join(', ')}`);
        lines.push('');
        lines.push(`**Affected Sections:** ${(t.affectedSections || []).join(', ')}`);
        lines.push('');
        lines.push(t.revisionNotes);
        lines.push('');
      }
    }

    if (additiveContexts.length > 0) {
      lines.push('### Contexts');
      lines.push('');
      lines.push('| Context | Confidence | Triggering Nuggets | Affected Sections | Notes |');
      lines.push('|---------|------------|--------------------|--------------------|-------|');

      for (const c of additiveContexts) {
        const triggers = (c.triggeringNuggets || []).join(', ');
        const sections = (c.affectedSections || []).join(', ');
        const notes = (c.revisionNotes || '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
        lines.push(`| ${c.contextId} (${c.contextName}) | ${c.confidence} | ${triggers} | ${sections} | ${notes} |`);
      }

      lines.push('');

      for (const c of additiveContexts) {
        lines.push(`#### ${c.contextId}: ${c.contextName}`);
        lines.push('');
        lines.push(`**Confidence:** ${c.confidence}`);
        lines.push('');
        lines.push(`**Triggering Nuggets:** ${(c.triggeringNuggets || []).join(', ')}`);
        lines.push('');
        lines.push(`**Affected Sections:** ${(c.affectedSections || []).join(', ')}`);
        lines.push('');
        lines.push(c.revisionNotes);
        lines.push('');
      }
    }
  }

  // Cascade Impacts section (other impacts not in process/tool/context analyses)
  if (cascadeImpacts && cascadeImpacts.length > 0) {
    lines.push('## Cascade Impacts');
    lines.push('');
    lines.push('The following related documents may also need updating:');
    lines.push('');
    lines.push('| Document | Type | Relationship Path | Depth |');
    lines.push('|----------|------|-------------------|-------|');

    for (const impact of cascadeImpacts) {
      const pathStr = impact.path.join(' -> ');
      lines.push(`| ${impact.id} (${impact.name}) | ${impact.type} | ${pathStr} | ${impact.depth} |`);
    }
    lines.push('');
  }

  fs.writeFileSync(planPath, lines.join('\n'), 'utf8');
  return planPath;
}

// ── Helpers ─────────────────────────────────────────────────────────────

/**
 * Snapshot the change summary BEFORE runFull updates lastSyncCommit.
 * This prevents the HEAD..HEAD empty-diff bug in stale detection.
 */
function precomputeChangeSummary(lassoDir, projectRoot) {
  const manifest = parseMarkdown.parseManifest(lassoDir);
  if (!manifest) return null;

  const gitContext = gitOps.detectGitContext(projectRoot, manifest.gitRepos);
  if (gitContext.mode === 'no-git') return null;

  return getChangeSummaryForContext(gitContext, manifest, lassoDir);
}

/**
 * Build a change summary covering ALL tracked files (--force mode).
 * Bypasses incremental git diff so every file appears as "changed".
 */
function getForceChangeSummary(gitContext) {
  if (gitContext.mode === 'no-git') return null;

  const merged = { changedFiles: new Set(), renames: new Map(), addedFiles: new Set(), deletedFiles: new Set() };

  for (const repo of gitContext.repos) {
    if (!repo.isGit) continue;
    const summary = gitOps.getFullChangeSummary(repo.repoPath, repo.prefix || '');
    for (const f of summary.changedFiles) merged.changedFiles.add(f);
    for (const f of summary.addedFiles) merged.addedFiles.add(f);
  }

  return merged;
}

function getChangeSummaryForContext(gitContext, manifest, lassoDir) {
  if (gitContext.mode === 'no-git') return null;

  if (gitContext.mode === 'single-repo') {
    const repo = gitContext.repos[0];
    // Read lastSyncCommit from local sync-state (gitignored) instead of shared refs.json
    const syncState = require('../sync/sync-state');
    const state = lassoDir ? syncState.load(lassoDir) : { lastSyncCommit: null };
    const lastSync = state.lastSyncCommit;
    const status = gitOps.validateLastSyncCommit(lastSync, repo.repoPath);

    if (status === 'none' || status === 'invalid') {
      return { changedFiles: new Set(), renames: new Map(), addedFiles: new Set(), deletedFiles: new Set() };
    }

    return gitOps.getChangeSummary(repo.repoPath, lastSync, '');
  }

  if (gitContext.mode === 'multi-repo') {
    const merged = { changedFiles: new Set(), renames: new Map(), addedFiles: new Set(), deletedFiles: new Set() };
    // Read per-repo commits from local sync-state
    const syncState = require('../sync/sync-state');
    const state = lassoDir ? syncState.load(lassoDir) : { repoCommits: null };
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

// ── Mermaid validation for process documents ─────────────────────────────

/**
 * Validate Mermaid diagrams in all process documents under .lasso/processes/.
 * Returns true if any issues are detected.
 *
 * @param {string} lassoDir
 * @returns {boolean}
 */
function validateProcessMermaid(lassoDir) {
  const processDir = path.join(lassoDir, 'processes');
  if (!fs.existsSync(processDir)) {
    return false;
  }

  const mdFiles = fs.readdirSync(processDir).filter(f => f.endsWith('.md'));
  let hasIssues = false;

  for (const file of mdFiles) {
    const content = fs.readFileSync(path.join(processDir, file), 'utf8');
    const results = validateMermaidBlocks(content);
    for (const { warnings } of results) {
      for (const w of warnings) {
        hasIssues = true;
        logger.warn(`Mermaid issue in processes/${file} line ${w.line}: ${w.message}`);
      }
    }
  }

  return hasIssues;
}

// ── Output ──────────────────────────────────────────────────────────────

function printResult(result, isStale, cascadeImpacts) {
  if (result.status === 'error') {
    logger.error(result.message);
    return;
  }

  if (isStale) {
    if (result.status === 'no-git') {
      return; // Warning already printed in runStale
    }
    if (result.staleNuggets.length === 0) {
      logger.success('No stale nuggets detected.');
    } else {
      logger.warn(`${result.staleNuggets.length} potentially stale nugget(s):`);
      for (const entry of result.staleNuggets) {
        console.log(`  ${entry.nuggetId} (${entry.nuggetName}): ${entry.changedFiles.length} file(s) changed`);
        for (const f of entry.changedFiles.slice(0, 5)) {
          console.log(`    - ${f}`);
        }
        if (entry.changedFiles.length > 5) {
          console.log(`    ... and ${entry.changedFiles.length - 5} more`);
        }
      }
      const impacts = cascadeImpacts || { staleProcesses: [], staleTools: [], staleContexts: [] };
      const hasProcesses = impacts.staleProcesses && impacts.staleProcesses.length > 0;
      const hasTools = impacts.staleTools && impacts.staleTools.length > 0;
      const hasContexts = impacts.staleContexts && impacts.staleContexts.length > 0;
      if (hasProcesses || hasTools || hasContexts) {
        console.log('');
        logger.info('Cascade impacts (may need review):');
        if (hasProcesses) {
          console.log('  Processes:');
          for (const p of impacts.staleProcesses) {
            console.log(`    ${p.id} (${p.name})`);
          }
        }
        if (hasTools) {
          console.log('  Tools:');
          for (const t of impacts.staleTools) {
            console.log(`    ${t.id} (${t.name})`);
          }
        }
        if (hasContexts) {
          console.log('  Contexts:');
          for (const c of impacts.staleContexts) {
            console.log(`    ${c.id} (${c.name})`);
          }
        }
      }
    }
    return;
  }

  // Full sync output
  const { checked, synced, autoFixed, blockers, newCode, lastSyncCommit } = result;

  if (result.status === 'clean' && checked === 0) {
    logger.success('No refs to validate. Sync state updated.');
    return;
  }

  logger.info(`Checked: ${checked} | Synced: ${synced} | Fixed: ${autoFixed.length} | Blockers: ${blockers.length}`);

  if (autoFixed.length > 0) {
    for (const fix of autoFixed) {
      const detail = fix.newFile ? ` -> ${fix.newFile}` : '';
      const lines = fix.newLines ? ` (${fix.oldLines} -> ${fix.newLines})` : '';
      console.log(`  ${fix.type}: ${fix.nugget} -- ${fix.file}${detail}${lines}`);
    }
  }

  if (blockers.length > 0) {
    console.log('');
    logger.error('BLOCKERS:');
    for (const b of blockers) {
      console.log(`  MISSING: ${b.nugget} -- ${b.file}${b.name ? ' / ' + b.name : ''} (${b.reason})`);
    }
  }

  if (newCode && newCode.length > 0) {
    console.log('');
    logger.info(`New undocumented code (${newCode.length} files):`);
    for (const f of newCode.slice(0, 20)) {
      console.log(`  + ${f}`);
    }
    if (newCode.length > 20) {
      console.log(`  ... and ${newCode.length - 20} more`);
    }
  }

  if (result.status === 'clean' || result.status === 'fixed') {
    logger.success(result.status === 'fixed' ? 'All drift auto-fixed.' : 'All refs synced.');
  }
}

module.exports = { run, runFull };
