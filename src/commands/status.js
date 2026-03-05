'use strict';

const fs = require('fs');
const path = require('path');
const logger = require('../util/logger');
const parseMarkdown = require('../sync/parse-markdown');
const refsJson = require('../sync/refs-json');
const syncState = require('../sync/sync-state');
const updateQueue = require('../sync/update-queue');
const { ensureManifest } = require('../sync/manifest-rebuild');
const { isNoSync } = require('../util/config');

/**
 * lasso status -- Report document counts, sync state, and blockers.
 */

function run(lassoDir, args) {
  if (!lassoDir) {
    logger.error('No .lasso/ directory found. Run "lasso init" first.');
    process.exit(2);
  }

  ensureManifest(lassoDir);

  const jsonOutput = args.includes('--json');

  if (isNoSync(lassoDir)) {
    const counts = {
      nuggets: countDocs(lassoDir, 'nuggets'),
      processes: countDocs(lassoDir, 'processes'),
      tools: countDocs(lassoDir, 'tools'),
      contexts: countDocs(lassoDir, 'contexts'),
    };
    const totalDocs = counts.nuggets + counts.processes + counts.tools + counts.contexts;
    const status = { lassoDir, counts, totalDocs, mode: 'no-sync' };
    if (jsonOutput) {
      console.log(JSON.stringify(status, null, 2));
      return;
    }
    console.log('');
    logger.info(logger.bold('Lasso Status'));
    console.log('');
    logger.label('Directory', lassoDir);
    logger.label('Mode', 'no-sync (code references and staleness not tracked)');
    logger.label('Total docs', String(totalDocs));
    console.log('');
    console.log('  Documents:');
    console.log(`    Nuggets:    ${counts.nuggets}`);
    console.log(`    Processes:  ${counts.processes}`);
    console.log(`    Tools:      ${counts.tools}`);
    console.log(`    Contexts:   ${counts.contexts}`);
    console.log('');
    return;
  }

  const manifest = parseMarkdown.parseManifest(lassoDir);
  if (!manifest) {
    logger.error('Cannot read MANIFEST.md');
    process.exit(2);
  }

  const refsData = refsJson.load(lassoDir);
  const localState = syncState.load(lassoDir);

  // Count documents by scanning directories
  const counts = {
    nuggets: countDocs(lassoDir, 'nuggets'),
    processes: countDocs(lassoDir, 'processes'),
    tools: countDocs(lassoDir, 'tools'),
    contexts: countDocs(lassoDir, 'contexts'),
  };

  // Sync state from local sync-state.json (gitignored)
  const syncInfo = {
    lastSync: localState.lastSync || null,
    lastSyncCommit: localState.lastSyncCommit || null,
    nuggetsIndexed: Object.keys(refsData.refs).length,
    filesIndexed: Object.keys(refsData.byFile || {}).length,
  };

  // Git repos from manifest
  const gitRepos = manifest.gitRepos || [];

  // Pending items from update queue
  const queueData = updateQueue.load(lassoDir);
  const pendingItems = updateQueue.getPending(queueData);
  const pendingEdits = pendingItems.map(item => ({
    docId: item.docId,
    editedAt: item.docDate || item.detectedAt,
    source: 'queue',
  }));

  const status = {
    lassoDir,
    counts,
    syncState: syncInfo,
    gitRepos,
    totalDocs: counts.nuggets + counts.processes + counts.tools + counts.contexts,
    pendingEdits,
  };

  if (jsonOutput) {
    console.log(JSON.stringify(status, null, 2));
    return;
  }

  // Human-readable output
  console.log('');
  logger.info(logger.bold('Lasso Status'));
  console.log('');

  logger.label('Directory', lassoDir);
  logger.label('Total docs', String(status.totalDocs));
  console.log('');

  // Document counts
  console.log('  Documents:');
  console.log(`    Nuggets:    ${counts.nuggets}`);
  console.log(`    Processes:  ${counts.processes}`);
  console.log(`    Tools:      ${counts.tools}`);
  console.log(`    Contexts:   ${counts.contexts}`);
  console.log('');

  // Sync state
  console.log('  Sync:');
  console.log(`    Last sync:       ${syncInfo.lastSync || 'never'}`);
  console.log(`    Last commit:     ${syncInfo.lastSyncCommit || 'none'}`);
  console.log(`    Nuggets indexed: ${syncInfo.nuggetsIndexed}`);
  console.log(`    Files indexed:   ${syncInfo.filesIndexed}`);
  console.log('');

  // Git repos
  if (gitRepos.length > 0 && gitRepos[0].prefix !== '-') {
    console.log('  Git Repositories:');
    for (const repo of gitRepos) {
      console.log(`    ${repo.prefix || '(root)'}: ${repo.repoPath}`);
    }
    console.log('');
  }

  // Pending updates
  if (pendingEdits.length > 0) {
    console.log('  Pending Updates:');
    for (const edit of pendingEdits) {
      const ts = edit.editedAt ? new Date(edit.editedAt).toLocaleString() : 'unknown';
      console.log(`    ${edit.docId}  ${ts}`);
    }
    console.log('');
    logger.info('Run /lasso-update to generate implementation plans from edited docs.');
    console.log('');
  }
}

function countDocs(lassoDir, subdir) {
  const dir = path.join(lassoDir, subdir);
  if (!fs.existsSync(dir)) return 0;
  return fs.readdirSync(dir).filter(f => f.endsWith('.md') && f !== '.gitkeep').length;
}

module.exports = { run };
