'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Manage the Lasso context block in a project's CLAUDE.md file.
 *
 * The block is delimited by HTML comment markers so it can be
 * idempotently injected, replaced, or removed without disturbing
 * user-authored content in the same file.
 */

const START_MARKER = '<!-- LASSO:START managed by lasso, do not edit -->';
const END_MARKER = '<!-- LASSO:END -->';

const LASSO_BLOCK = `${START_MARKER}
## User-authored Documentation

This project has structured codebase docs in \`.lasso/\`.

**Auto-context:** Doc summaries inject when you read tracked files.
**Follow** \`.lasso/agents/lasso-find-usage.md\` for when and how to search.
**Search:** Use \`lasso find <query>\` to search docs by keyword, \`lasso find --file <path>\` for file coverage, \`lasso find --related <id>\` for cross-references.
${END_MARKER}`;

/**
 * Inject or replace the Lasso block in CLAUDE.md.
 * Creates the file if it does not exist.
 *
 * @param {string} projectRoot - Path to the project root directory
 * @returns {boolean} true if the file was written
 */
function injectClaudeMd(projectRoot) {
  const claudeMdPath = path.join(projectRoot, 'CLAUDE.md');

  let content = '';
  if (fs.existsSync(claudeMdPath)) {
    content = fs.readFileSync(claudeMdPath, 'utf8');
  }

  // Replace existing block if present
  const startIdx = content.indexOf(START_MARKER);
  const endIdx = content.indexOf(END_MARKER);

  if (startIdx !== -1 && endIdx !== -1) {
    const before = content.slice(0, startIdx);
    const after = content.slice(endIdx + END_MARKER.length);
    content = before + LASSO_BLOCK + after;
  } else {
    // Append block (with blank line separator if file has content)
    if (content.length > 0 && !content.endsWith('\n\n')) {
      content = content.trimEnd() + '\n\n';
    }
    content += LASSO_BLOCK + '\n';
  }

  fs.writeFileSync(claudeMdPath, content, 'utf8');
  return true;
}

/**
 * Remove the Lasso block from CLAUDE.md.
 * Cleans up extra blank lines left behind.
 *
 * @param {string} projectRoot - Path to the project root directory
 * @returns {boolean} true if the block was found and removed
 */
function removeClaudeMdBlock(projectRoot) {
  const claudeMdPath = path.join(projectRoot, 'CLAUDE.md');

  if (!fs.existsSync(claudeMdPath)) {
    return false;
  }

  let content = fs.readFileSync(claudeMdPath, 'utf8');

  const startIdx = content.indexOf(START_MARKER);
  const endIdx = content.indexOf(END_MARKER);

  if (startIdx === -1 || endIdx === -1) {
    return false;
  }

  const before = content.slice(0, startIdx);
  const after = content.slice(endIdx + END_MARKER.length);

  // Clean up extra blank lines at the join point
  content = (before.trimEnd() + '\n\n' + after.trimStart()).trim() + '\n';

  // If only whitespace remains, remove the file content but keep it
  if (content.trim() === '') {
    content = '';
  }

  fs.writeFileSync(claudeMdPath, content, 'utf8');
  return true;
}

/**
 * Check whether the Lasso block exists in CLAUDE.md.
 *
 * @param {string} projectRoot - Path to the project root directory
 * @returns {boolean} true if the block is present
 */
function hasLassoBlock(projectRoot) {
  const claudeMdPath = path.join(projectRoot, 'CLAUDE.md');

  if (!fs.existsSync(claudeMdPath)) {
    return false;
  }

  const content = fs.readFileSync(claudeMdPath, 'utf8');
  return content.includes(START_MARKER) && content.includes(END_MARKER);
}

/**
 * Check whether CLAUDE.md exists and references AGENTS.md (e.g. for unified context).
 *
 * @param {string} projectRoot - Path to the project root directory
 * @returns {boolean} true if CLAUDE.md exists and its content references AGENTS.md
 */
function claudeMdReferencesAgents(projectRoot) {
  const claudeMdPath = path.join(projectRoot, 'CLAUDE.md');
  if (!fs.existsSync(claudeMdPath)) {
    return false;
  }
  const content = fs.readFileSync(claudeMdPath, 'utf8');
  return content.toLowerCase().includes('agents.md');
}

module.exports = {
  injectClaudeMd,
  removeClaudeMdBlock,
  hasLassoBlock,
  claudeMdReferencesAgents,
  LASSO_BLOCK,
  START_MARKER,
  END_MARKER,
};
