'use strict';

const fs = require('fs');
const path = require('path');

/** Relative paths under .lasso/ for the three shipped agent specs. */
const AGENT_SPEC_REL_PATHS = [
  'agents/lasso-documenter.md',
  'agents/lasso-context.md',
  'agents/lasso-find-usage.md',
];

/**
 * Check if a file at destPath exists and looks like a valid agent spec:
 * non-empty and contains a "name: lasso-*" frontmatter line.
 * @param {string} destPath - Full path to the file
 * @param {string} expectedName - Expected value for "name:" (e.g. "lasso-documenter")
 * @returns {boolean}
 */
function isAgentSpecValid(destPath, expectedName) {
  if (!fs.existsSync(destPath)) return false;
  try {
    const content = fs.readFileSync(destPath, 'utf8');
    if (!content || content.trim().length === 0) return false;
    // Expect frontmatter with name: <expectedName>
    const nameMatch = content.match(/^\s*name:\s*(\S+)/m);
    return nameMatch ? nameMatch[1] === expectedName : false;
  } catch {
    return false;
  }
}

/**
 * Get the expected "name" value for an agent spec rel path.
 * @param {string} relPath - e.g. "agents/lasso-documenter.md"
 * @returns {string} e.g. "lasso-documenter"
 */
function expectedNameForRelPath(relPath) {
  const base = path.basename(relPath, '.md');
  return base; // lasso-documenter.md -> lasso-documenter
}

/**
 * Verify agent spec integrity in .lasso/agents/ and restore from the package
 * if any are missing or corrupted. Does not overwrite valid existing files.
 *
 * @param {string} lassoDir - Full path to .lasso/
 * @returns {{ restored: string[] }} Paths restored (relative to .lasso/, e.g. "agents/lasso-documenter.md")
 */
function verifyAndRestoreAgentSpecs(lassoDir) {
  const restored = [];
  // Package template dir: lasso/
  const templateDir = path.join(__dirname, '..', '..', 'lasso');
  if (!fs.existsSync(templateDir)) return { restored };

  for (const relPath of AGENT_SPEC_REL_PATHS) {
    const destPath = path.join(lassoDir, relPath);
    const expectedName = expectedNameForRelPath(relPath);
    if (isAgentSpecValid(destPath, expectedName)) continue;

    const srcPath = path.join(templateDir, relPath);
    if (!fs.existsSync(srcPath)) continue;

    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.copyFileSync(srcPath, destPath);
    restored.push(relPath);
  }

  return { restored };
}

module.exports = {
  AGENT_SPEC_REL_PATHS,
  verifyAndRestoreAgentSpecs,
};
