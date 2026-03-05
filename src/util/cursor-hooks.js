'use strict';

const fs = require('fs');
const path = require('path');
const logger = require('./logger');

/**
 * Merge Lasso Cursor hooks from .lasso/cursor-hooks.json
 * into .cursor/hooks.json. Additive only — never removes existing entries.
 * Deduplicates by command string.
 *
 * Returns true if any changes were made, false if already up to date or skipped.
 */
function mergeCursorHooks(projectRoot, lassoDir) {
  const hooksFile = path.join(lassoDir, 'cursor-hooks.json');
  if (!fs.existsSync(hooksFile)) return false;

  let lassoHooks;
  try {
    lassoHooks = JSON.parse(fs.readFileSync(hooksFile, 'utf8'));
  } catch (e) {
    return false;
  }

  const newHooksConfig = lassoHooks.hooks;
  if (!newHooksConfig || typeof newHooksConfig !== 'object') return false;

  const settingsDir = path.join(projectRoot, '.cursor');
  const settingsPath = path.join(settingsDir, 'hooks.json');
  let existing = {};

  if (fs.existsSync(settingsPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    } catch (e) {
      logger.warn('Could not parse .cursor/hooks.json — skipping Cursor hooks merge');
      logger.info('  Add hooks manually from: .lasso/cursor-hooks.json');
      return false;
    }
  }

  // Ensure version field exists
  if (!existing.version) {
    existing.version = lassoHooks.version || 1;
  }

  let changed = false;

  for (const [event, newEntries] of Object.entries(newHooksConfig)) {
    if (!Array.isArray(newEntries)) continue;

    existing.hooks = existing.hooks || {};
    existing.hooks[event] = existing.hooks[event] || [];

    for (const newEntry of newEntries) {
      const alreadyPresent = existing.hooks[event].some(
        e => e.command === newEntry.command
      );
      if (!alreadyPresent) {
        existing.hooks[event].push(newEntry);
        changed = true;
      }
    }
  }

  if (!changed) return false;

  fs.mkdirSync(settingsDir, { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify(existing, null, 2) + '\n', 'utf8');

  return true;
}

/**
 * Remove Lasso hook entries from .cursor/hooks.json.
 * Removes any entry whose command contains 'hooks/lasso/'.
 *
 * Returns true if any changes were made, false otherwise.
 */
function removeCursorHookEntries(projectRoot) {
  const settingsPath = path.join(projectRoot, '.cursor', 'hooks.json');
  if (!fs.existsSync(settingsPath)) return false;

  let existing;
  try {
    existing = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  } catch (e) {
    return false;
  }

  if (!existing.hooks || typeof existing.hooks !== 'object') return false;

  let changed = false;

  for (const [event, entries] of Object.entries(existing.hooks)) {
    if (!Array.isArray(entries)) continue;

    const filtered = entries.filter(e => {
      if (typeof e.command === 'string' && e.command.includes('hooks/lasso/')) {
        changed = true;
        return false;
      }
      return true;
    });

    existing.hooks[event] = filtered;
  }

  if (!changed) return false;

  fs.writeFileSync(settingsPath, JSON.stringify(existing, null, 2) + '\n', 'utf8');
  return true;
}

module.exports = { mergeCursorHooks, removeCursorHookEntries };
