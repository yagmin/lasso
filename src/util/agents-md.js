'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Manage the Lasso context block in a project's AGENTS.md file (Cursor).
 *
 * The block is delimited by HTML comment markers so it can be
 * idempotently injected, replaced, or removed without disturbing
 * user-authored content in the same file.
 */

const START_MARKER = '<!-- LASSO:START managed by lasso, do not edit -->';
const END_MARKER = '<!-- LASSO:END -->';

/** Unified block: Cursor + Claude Code auto-context (use when CLAUDE.md references AGENTS.md). */
const LASSO_BLOCK = `${START_MARKER}
## User-authored Documentation

This project has structured codebase docs in \`.lasso/\`.

**Auto-context:** Doc summaries and keyword index inject at session start with Cursor and inject summaries when you read tracked files in Claude Code.
**Follow** \`.lasso/agents/lasso-find-usage.md\` for when and how to search.
**Search:** Run \`lasso find <query>\` to search docs by keyword, \`lasso find --file <path>\` for file coverage, \`lasso find --related <id>\` for cross-references.
${END_MARKER}`;

/** Cursor-only block (use when CLAUDE.md gets its own block or Cursor is the only IDE). */
const LASSO_BLOCK_CURSOR_ONLY = `${START_MARKER}
## User-authored Documentation

This project has structured codebase docs in \`.lasso/\`.

**Auto-context:** Doc summaries and keyword index inject at session start with Cursor.
**Follow** \`.lasso/agents/lasso-find-usage.md\` for when and how to search.
**Search:** Run \`lasso find <query>\` to search docs by keyword, \`lasso find --file <path>\` for file coverage, \`lasso find --related <id>\` for cross-references.
${END_MARKER}`;

/**
 * Inject or replace the Lasso block in AGENTS.md.
 * Creates the file if it does not exist.
 *
 * @param {string} projectRoot - Path to the project root directory
 * @param {{ variant?: 'unified' | 'cursor-only' }} [options] - variant: 'unified' (default) or 'cursor-only'
 * @returns {boolean} true if the file was written
 */
function injectAgentsMd(projectRoot, options = {}) {
  const variant = options.variant === 'cursor-only' ? 'cursor-only' : 'unified';
  const block = variant === 'cursor-only' ? LASSO_BLOCK_CURSOR_ONLY : LASSO_BLOCK;
  const agentsMdPath = path.join(projectRoot, 'AGENTS.md');

  let content = '';
  if (fs.existsSync(agentsMdPath)) {
    content = fs.readFileSync(agentsMdPath, 'utf8');
  }

  // Replace existing block if present
  const startIdx = content.indexOf(START_MARKER);
  const endIdx = content.indexOf(END_MARKER);

  if (startIdx !== -1 && endIdx !== -1) {
    const before = content.slice(0, startIdx);
    const after = content.slice(endIdx + END_MARKER.length);
    content = before + block + after;
  } else {
    // Append block (with blank line separator if file has content)
    if (content.length > 0 && !content.endsWith('\n\n')) {
      content = content.trimEnd() + '\n\n';
    }
    content += block + '\n';
  }

  fs.writeFileSync(agentsMdPath, content, 'utf8');
  return true;
}

/**
 * Remove the Lasso block from AGENTS.md.
 * Cleans up extra blank lines left behind.
 *
 * @param {string} projectRoot - Path to the project root directory
 * @returns {boolean} true if the block was found and removed
 */
function removeAgentsMdBlock(projectRoot) {
  const agentsMdPath = path.join(projectRoot, 'AGENTS.md');

  if (!fs.existsSync(agentsMdPath)) {
    return false;
  }

  let content = fs.readFileSync(agentsMdPath, 'utf8');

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

  fs.writeFileSync(agentsMdPath, content, 'utf8');
  return true;
}

/**
 * Check whether the Lasso block exists in AGENTS.md.
 *
 * @param {string} projectRoot - Path to the project root directory
 * @returns {boolean} true if the block is present
 */
function hasLassoBlock(projectRoot) {
  const agentsMdPath = path.join(projectRoot, 'AGENTS.md');

  if (!fs.existsSync(agentsMdPath)) {
    return false;
  }

  const content = fs.readFileSync(agentsMdPath, 'utf8');
  return content.includes(START_MARKER) && content.includes(END_MARKER);
}

module.exports = {
  injectAgentsMd,
  removeAgentsMdBlock,
  hasLassoBlock,
  LASSO_BLOCK,
  LASSO_BLOCK_CURSOR_ONLY,
  START_MARKER,
  END_MARKER,
};
