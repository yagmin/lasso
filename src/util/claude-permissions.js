'use strict';

const fs = require('fs');
const path = require('path');
const logger = require('./logger');

/**
 * Merge Lasso Claude Code settings from .lasso/claude-permissions.json
 * into .claude/settings.local.json. Handles both permissions.allow entries
 * and hooks configuration. Additive only — never removes existing entries.
 *
 * Returns true if any changes were made, false if already up to date or skipped.
 */
function mergeClaudePermissions(projectRoot, lassoDir) {
  const permsFile = path.join(lassoDir, 'claude-permissions.json');
  if (!fs.existsSync(permsFile)) return false;

  let lassoSettings;
  try {
    lassoSettings = JSON.parse(fs.readFileSync(permsFile, 'utf8'));
  } catch (e) {
    return false;
  }

  const settingsDir = path.join(projectRoot, '.claude');
  const settingsPath = path.join(settingsDir, 'settings.local.json');
  let existing = {};

  if (fs.existsSync(settingsPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    } catch (e) {
      logger.warn('Could not parse .claude/settings.local.json — skipping permission merge');
      logger.info('  Add permissions manually from: .lasso/claude-permissions.json');
      return false;
    }
  }

  let changed = false;

  // Merge permissions.allow
  const newAllow = lassoSettings.permissions?.allow ?? [];
  const existingAllow = existing?.permissions?.allow ?? [];
  const toAdd = newAllow.filter(entry => !existingAllow.includes(entry));
  if (toAdd.length > 0) {
    existing.permissions = existing.permissions ?? {};
    existing.permissions.allow = [...existingAllow, ...toAdd];
    changed = true;
  }

  // Merge statusLine (only if project has none — don't overwrite user's statusline)
  if (lassoSettings.statusLine && !existing.statusLine) {
    existing.statusLine = lassoSettings.statusLine;
    changed = true;
  }

  // Merge hooks
  const newHooks = lassoSettings.hooks ?? {};
  for (const [event, newEntries] of Object.entries(newHooks)) {
    existing.hooks = existing.hooks ?? {};
    existing.hooks[event] = existing.hooks[event] ?? [];

    for (const newEntry of newEntries) {
      const alreadyPresent = existing.hooks[event].some(
        e => e.matcher === newEntry.matcher &&
          JSON.stringify(e.hooks) === JSON.stringify(newEntry.hooks)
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
 * Remove Lasso-added permissions, hooks, and statusLine from .claude/settings.local.json.
 * Reads .lasso/claude-permissions.json to determine which entries to remove.
 *
 * Returns true if any changes were made, false otherwise.
 * Does not throw; missing or invalid files return false.
 */
function removeClaudePermissions(projectRoot, lassoDir) {
  const permsFile = path.join(lassoDir, 'claude-permissions.json');
  if (!fs.existsSync(permsFile)) return false;

  let lassoSettings;
  try {
    lassoSettings = JSON.parse(fs.readFileSync(permsFile, 'utf8'));
  } catch (e) {
    return false;
  }

  const settingsPath = path.join(projectRoot, '.claude', 'settings.local.json');
  if (!fs.existsSync(settingsPath)) return false;

  let existing;
  try {
    existing = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  } catch (e) {
    return false;
  }

  let changed = false;

  // Remove permissions.allow entries that Lasso added
  const toRemoveAllow = lassoSettings.permissions?.allow ?? [];
  if (toRemoveAllow.length > 0 && existing.permissions?.allow) {
    const filtered = existing.permissions.allow.filter(entry => !toRemoveAllow.includes(entry));
    if (filtered.length !== existing.permissions.allow.length) {
      existing.permissions.allow = filtered.length > 0 ? filtered : undefined;
      if (!existing.permissions.allow) delete existing.permissions.allow;
      if (Object.keys(existing.permissions).length === 0) delete existing.permissions;
      changed = true;
    }
  }

  // Remove statusLine if it matches Lasso's (command contains lasso-statusline)
  if (lassoSettings.statusLine && existing.statusLine) {
    const cmd = existing.statusLine.command || '';
    if (typeof cmd === 'string' && cmd.includes('lasso-statusline')) {
      delete existing.statusLine;
      changed = true;
    }
  }

  // Remove hook entries that reference Lasso hook scripts (command contains lasso-)
  if (existing.hooks && typeof existing.hooks === 'object') {
    for (const [event, entries] of Object.entries(existing.hooks)) {
      if (!Array.isArray(entries)) continue;
      const filtered = entries.filter(entry => {
        const hooks = entry?.hooks;
        if (!Array.isArray(hooks)) return true;
        const hasLasso = hooks.some(h => {
          const c = h?.command;
          return typeof c === 'string' && c.includes('lasso-');
        });
        return !hasLasso;
      });
      if (filtered.length !== entries.length) {
        existing.hooks[event] = filtered.length > 0 ? filtered : undefined;
        if (!existing.hooks[event]) delete existing.hooks[event];
        changed = true;
      }
    }
    if (existing.hooks && Object.keys(existing.hooks).length === 0) delete existing.hooks;
  }

  if (!changed) return false;

  fs.writeFileSync(settingsPath, JSON.stringify(existing, null, 2) + '\n', 'utf8');
  return true;
}

module.exports = { mergeClaudePermissions, removeClaudePermissions };
