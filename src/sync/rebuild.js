'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Update refs.json with sync metadata (lastSync, lastSyncCommit, repoCommits).
 * The refs themselves are maintained by lasso-extract and auto-fix;
 * this function only updates the sync state fields and saves.
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 * @param {Object} refsData - The refs.json data object (mutated in place)
 * @param {string|null} commitHash - Current HEAD commit hash (or null for no-git)
 * @param {Object|null} repoCommits - For multi-repo: { prefix: hash, ... }
 */
function updateRefsSync(lassoDir, refsData, commitHash, repoCommits) {
  const refsJson = require('./refs-json');
  const syncState = require('./sync-state');

  // Save semantic refs (git-tracked)
  refsJson.rebuildByFile(refsData);
  refsJson.save(lassoDir, refsData);

  // Save sync position (local-only, gitignored)
  const state = syncState.load(lassoDir);
  syncState.updateSyncState(state, commitHash, repoCommits);
  syncState.save(lassoDir, state);

  return {
    nuggetsIndexed: Object.keys(refsData.refs).length,
    filesIndexed: Object.keys(refsData.byFile).length,
  };
}

/**
 * Update MANIFEST.md Session table: Last Sync timestamp and Last Sync Commit.
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 * @param {string|null} commitHash - Current HEAD commit hash
 * @param {Object|null} repoCommits - For multi-repo: { prefix: hash, ... }
 */
function updateManifestSync(lassoDir, commitHash, repoCommits) {
  const manifestPath = path.join(lassoDir, 'MANIFEST.md');
  if (!fs.existsSync(manifestPath)) return false;

  let content = fs.readFileSync(manifestPath, 'utf8');
  const timestamp = new Date().toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC');

  // Update Last Sync
  content = content.replace(
    /(\|\s*Last Sync\s*\|)\s*[^|]+\|/,
    `$1 ${timestamp} |`
  );

  // Update Last Sync Commit in Session table
  if (commitHash) {
    content = content.replace(
      /(\|\s*Last Sync Commit\s*\|)\s*[^|]+\|/,
      `$1 ${commitHash} |`
    );
  }

  // Update per-repo Last Sync Commits in Git Repositories table
  if (repoCommits) {
    for (const [prefix, hash] of Object.entries(repoCommits)) {
      // Find the row with this prefix and update its Last Sync Commit
      const lines = content.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.startsWith('|') && line.includes(prefix)) {
          const cells = line.split('|').map(c => c.trim()).filter(c => c);
          if (cells.length >= 3 && cells[0] === prefix) {
            // Replace the last sync commit cell
            const oldCommit = cells[2];
            lines[i] = line.replace(
              new RegExp(`\\|\\s*${escapeRegex(oldCommit)}\\s*\\|\\s*$`),
              `| ${hash} |`
            );
          }
        }
      }
      content = lines.join('\n');
    }
  }

  fs.writeFileSync(manifestPath, content, 'utf8');
  return true;
}

/**
 * Escape special regex characters in a string.
 */
function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Rebuild MANIFEST.md document tables, Quick Stats, Keyword Index, and Topic Map
 * by scanning all document files. Call after any operation that changes documents.
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 */
function rebuildManifestTables(lassoDir) {
  const manifestRebuild = require('./manifest-rebuild');
  manifestRebuild.rebuildManifest(lassoDir);
  updateManifestWorkflowMode(lassoDir);
}

/**
 * Update the ## Workflow Mode section in MANIFEST.md based on git presence.
 * This gives LLMs a reliable signal about the trustworthiness of code references.
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 */
function updateManifestWorkflowMode(lassoDir) {
  const manifestPath = path.join(lassoDir, 'MANIFEST.md');
  if (!fs.existsSync(manifestPath)) return;

  const parseMarkdown = require('./parse-markdown');
  const gitOps = require('./git-ops');
  const projectRoot = path.dirname(lassoDir);
  const manifest = parseMarkdown.parseManifest(lassoDir);
  const gitRepos = manifest && manifest.gitRepos ? manifest.gitRepos : null;
  const gitContext = gitOps.detectGitContext(projectRoot, gitRepos);

  let modeContent;

  if (gitContext.mode === 'no-git') {
    modeContent = [
      '**Mode:** No git — Code references exist but are not automatically synchronized.',
      'Document content (purpose, rules, constraints) is reliable. Specific file paths,',
      'line numbers, and function signatures may be outdated. Do not cite refs as',
      'authoritative without verifying against current source.',
    ].join('\n');
  } else {
    const syncState = require('./sync-state');
    const state = syncState.load(lassoDir);
    const lastSync = state.lastSync || 'never';
    const lastSyncCommit = state.lastSyncCommit || 'none';

    modeContent = [
      '**Mode:** Git present — Code references are synchronized when the user runs `/lasso-update`.',
      `References were last validated at: ${lastSync} (commit ${lastSyncCommit}).`,
    ].join('\n');
  }

  let content = fs.readFileSync(manifestPath, 'utf8');

  // Replace the content of the ## Workflow Mode section (between header and next ---)
  const sectionRegex = /(## Workflow Mode\n)([\s\S]*?)(\n---)/;
  if (sectionRegex.test(content)) {
    content = content.replace(sectionRegex, `$1\n${modeContent}\n$3`);
    fs.writeFileSync(manifestPath, content, 'utf8');
  }
}

module.exports = {
  updateRefsSync,
  updateManifestSync,
  rebuildManifestTables,
  updateManifestWorkflowMode,
};
