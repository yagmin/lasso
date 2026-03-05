'use strict';

const path = require('path');
const fs = require('fs');
const logger = require('../util/logger');
const parseMarkdown = require('../sync/parse-markdown');
const refsJson = require('../sync/refs-json');
const gitOps = require('../sync/git-ops');
const cascade = require('../sync/cascade');
const { ensureManifest } = require('../sync/manifest-rebuild');
const { isNoSync } = require('../util/config');

/**
 * lasso check -- Pre-commit: which Lasso docs are affected by uncommitted source changes.
 *
 * Uses git diff (working tree + staged) to find edited files, then refs.json and
 * the doc graph to report affected nuggets, processes, tools, and contexts.
 * When changes are already committed, use "lasso sync" instead.
 */

function run(lassoDir, args) {
  if (!lassoDir) {
    logger.error('No .lasso/ directory found. Run "lasso init" first.');
    process.exit(2);
  }

  ensureManifest(lassoDir);

  if (isNoSync(lassoDir)) {
    logger.error('lasso check is not available in no sync mode.');
    logger.info('Use "lasso find <query>" to search docs.');
    process.exit(1);
  }

  const jsonOutput = args.includes('--json');
  const projectRoot = path.dirname(lassoDir);

  const manifest = parseMarkdown.parseManifest(lassoDir);
  if (!manifest) {
    logger.error('Cannot read MANIFEST.md');
    process.exit(2);
  }

  const refsData = refsJson.load(lassoDir);
  const gitContext = gitOps.detectGitContext(projectRoot, manifest.gitRepos);

  if (gitContext.mode === 'no-git') {
    logger.warn('Git not available. "lasso check" needs git to detect uncommitted changes.');
    if (jsonOutput) {
      console.log(JSON.stringify({ editedFiles: [], nuggets: [], processes: [], tools: [], contexts: [], error: 'no-git' }, null, 2));
    }
    process.exit(0);
  }

  const changedFiles = getUncommittedChangedFiles(gitContext);
  if (changedFiles.size === 0) {
    if (jsonOutput) {
      console.log(JSON.stringify({
        editedFiles: [],
        nuggets: [],
        processes: [],
        tools: [],
        contexts: [],
        message: 'No uncommitted source changes.',
      }, null, 2));
    } else {
      logger.success('No uncommitted source changes. No Lasso docs affected.');
      console.log('');
      console.log('  After committing, run "lasso sync" to update sync state and detect stale docs.');
      console.log('');
    }
    process.exit(0);
  }

  const affectedNuggets = new Map();
  for (const filePath of changedFiles) {
    const nuggetIds = refsJson.getNuggetsForFile(refsData, filePath);
    for (const nuggetId of nuggetIds) {
      if (!affectedNuggets.has(nuggetId)) {
        affectedNuggets.set(nuggetId, []);
      }
      affectedNuggets.get(nuggetId).push(filePath);
    }
  }

  const nuggetIds = [...affectedNuggets.keys()];
  if (nuggetIds.length === 0) {
    if (jsonOutput) {
      console.log(JSON.stringify({
        editedFiles: [...changedFiles],
        nuggets: [],
        processes: [],
        tools: [],
        contexts: [],
        message: 'No Lasso nuggets reference the edited files.',
      }, null, 2));
    } else {
      logger.info('Uncommitted changes in ' + changedFiles.size + ' file(s), but no Lasso nuggets reference them.');
      console.log('');
      for (const f of [...changedFiles].slice(0, 10)) {
        console.log('  - ' + f);
      }
      if (changedFiles.size > 10) {
        console.log('  ... and ' + (changedFiles.size - 10) + ' more');
      }
      console.log('');
    }
    process.exit(0);
  }

  const graph = cascade.buildDocGraph(lassoDir);
  const cascadeResults = cascade.findCascade(graph, nuggetIds, 5);

  const processes = cascade.filterByType(cascadeResults, 'process');
  const tools = cascade.filterByType(cascadeResults, 'tool');
  const contexts = cascade.filterByType(cascadeResults, 'context');

  const nuggetList = nuggetIds.map(id => ({
    id,
    name: (graph.get(id) && graph.get(id).name) || id,
    editedFiles: affectedNuggets.get(id) || [],
  }));

  if (jsonOutput) {
    console.log(JSON.stringify({
      editedFiles: [...changedFiles],
      nuggets: nuggetList.map(n => ({ id: n.id, name: n.name, editedFiles: n.editedFiles })),
      processes: processes.map(p => ({ id: p.id, name: p.name })),
      tools: tools.map(t => ({ id: t.id, name: t.name })),
      contexts: contexts.map(c => ({ id: c.id, name: c.name })),
    }, null, 2));
    return;
  }

  console.log('');
  logger.info(logger.bold('Affected Lasso documents (pre-commit)'));
  console.log('──────────────────────────────────────');
  console.log('');

  if (nuggetList.length > 0) {
    console.log('  Nuggets:   ' + nuggetList[0].id + '  (' + (nuggetList[0].editedFiles[0] || '') + (nuggetList[0].editedFiles.length > 1 ? ', +' + (nuggetList[0].editedFiles.length - 1) + ' more' : '') + ')');
    for (let i = 1; i < nuggetList.length; i++) {
      const n = nuggetList[i];
      console.log('             ' + n.id + '  (' + (n.editedFiles[0] || '') + (n.editedFiles.length > 1 ? ', +' + (n.editedFiles.length - 1) + ' more' : '') + ')');
    }
  }
  if (processes.length > 0) {
    console.log('  Processes: ' + processes[0].id + '  (references affected nugget(s))');
    for (let i = 1; i < processes.length; i++) {
      console.log('             ' + processes[i].id);
    }
  }
  if (tools.length > 0) {
    console.log('  Tools:     ' + tools[0].id + '  (references affected nugget(s) or process(es))');
    for (let i = 1; i < tools.length; i++) {
      console.log('             ' + tools[i].id);
    }
  }
  if (contexts.length > 0) {
    console.log('  Contexts:  ' + contexts[0].id + '  (references affected doc(s))');
    for (let i = 1; i < contexts.length; i++) {
      console.log('             ' + contexts[i].id);
    }
  }

  console.log('');
  const allIds = [...nuggetIds, ...processes.map(p => p.id), ...tools.map(t => t.id), ...contexts.map(c => c.id)];
  logger.info('Next steps:');
  console.log('  To revise these docs now: use /lasso-update with IDs: ' + allIds.join(', '));
  console.log('  To wait until after commit: run "lasso sync" — it will detect the same docs automatically.');
  console.log('');
  console.log('  File-level change detection cannot catch semantic drift. When in doubt, revise.');
  console.log('');
}

/**
 * Get workspace-relative paths of files changed in the working tree and index (uncommitted).
 * Uses lastSyncCommit = null so getChangeSummary only considers uncommitted + staged.
 */
function getUncommittedChangedFiles(gitContext) {
  const merged = new Set();

  for (const repo of gitContext.repos) {
    if (!repo.isGit) continue;
    const prefix = repo.prefix || '';
    const summary = gitOps.getChangeSummary(repo.repoPath, null, prefix);
    for (const f of summary.changedFiles) {
      merged.add(f);
    }
  }

  return merged;
}

module.exports = { run };
