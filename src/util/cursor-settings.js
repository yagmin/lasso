'use strict';

const fs = require('fs');
const path = require('path');
const logger = require('./logger');

const CURSOR_KEY = 'cursor.chat.unprotectedFiles';

/**
 * Merge Lasso Cursor settings from .lasso/cursor-settings.json
 * into .vscode/settings.json. Adds Lasso's unprotectedFiles entries
 * so the AI can edit .lasso/ docs without asking. Additive only —
 * never removes existing entries.
 *
 * Returns true if any changes were made, false if already up to date or skipped.
 */
function mergeCursorSettings(projectRoot, lassoDir) {
  const cursorSettingsFile = path.join(lassoDir, 'cursor-settings.json');
  if (!fs.existsSync(cursorSettingsFile)) return false;

  let lassoSettings;
  try {
    lassoSettings = JSON.parse(fs.readFileSync(cursorSettingsFile, 'utf8'));
  } catch (e) {
    return false;
  }

  const newEntries = lassoSettings[CURSOR_KEY];
  if (!Array.isArray(newEntries) || newEntries.length === 0) return false;

  const settingsDir = path.join(projectRoot, '.vscode');
  const settingsPath = path.join(settingsDir, 'settings.json');
  let existing = {};

  if (fs.existsSync(settingsPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    } catch (e) {
      logger.warn('Could not parse .vscode/settings.json — skipping Cursor settings merge');
      logger.info('  Add cursor.chat.unprotectedFiles manually from: .lasso/cursor-settings.json');
      return false;
    }
  }

  const existingEntries = existing[CURSOR_KEY] ?? [];
  const toAdd = newEntries.filter(entry => !existingEntries.includes(entry));
  if (toAdd.length === 0) return false;

  existing[CURSOR_KEY] = [...existingEntries, ...toAdd];
  fs.mkdirSync(settingsDir, { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify(existing, null, 2) + '\n', 'utf8');

  return true;
}

/**
 * Remove Lasso's cursor.chat.unprotectedFiles entries from .vscode/settings.json.
 * Reads .lasso/cursor-settings.json to get the list of entries to remove.
 *
 * Returns true if any changes were made, false otherwise.
 * Does not throw; missing or invalid files return false.
 */
function removeCursorSettings(projectRoot, lassoDir) {
  const cursorSettingsFile = path.join(lassoDir, 'cursor-settings.json');
  if (!fs.existsSync(cursorSettingsFile)) return false;

  let lassoSettings;
  try {
    lassoSettings = JSON.parse(fs.readFileSync(cursorSettingsFile, 'utf8'));
  } catch (e) {
    return false;
  }

  const toRemove = lassoSettings[CURSOR_KEY];
  if (!Array.isArray(toRemove) || toRemove.length === 0) return false;

  const settingsPath = path.join(projectRoot, '.vscode', 'settings.json');
  if (!fs.existsSync(settingsPath)) return false;

  let existing;
  try {
    existing = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  } catch (e) {
    return false;
  }

  const existingEntries = existing[CURSOR_KEY];
  if (!Array.isArray(existingEntries)) return false;

  const filtered = existingEntries.filter(entry => !toRemove.includes(entry));
  if (filtered.length === existingEntries.length) return false;

  if (filtered.length === 0) {
    delete existing[CURSOR_KEY];
  } else {
    existing[CURSOR_KEY] = filtered;
  }

  fs.writeFileSync(settingsPath, JSON.stringify(existing, null, 2) + '\n', 'utf8');
  return true;
}

module.exports = { mergeCursorSettings, removeCursorSettings };
