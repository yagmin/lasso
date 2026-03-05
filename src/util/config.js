'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Raw load/save for .lasso/config.json (no default merging).
 * Used by init, upgrade, and uninstall.
 */

/**
 * Load raw config from .lasso/config.json without merging defaults.
 * Returns the parsed config or {} if no file exists.
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 * @returns {Object}
 */
function loadConfigRaw(lassoDir) {
  const configPath = path.join(lassoDir, 'config.json');
  if (!fs.existsSync(configPath)) {
    return {};
  }
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    return JSON.parse(raw);
  } catch (e) {
    return {};
  }
}

/**
 * Save config to .lasso/config.json.
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 * @param {Object} config - Full config object to write
 */
function saveConfig(lassoDir, config) {
  const configPath = path.join(lassoDir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', 'utf8');
}

/**
 * Check if Lasso is in no sync mode (no code reference or staleness tracking).
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 * @returns {boolean}
 */
function isNoSync(lassoDir) {
  const config = loadConfigRaw(lassoDir);
  return config && config.mode === 'no-sync';
}

module.exports = {
  loadConfigRaw,
  saveConfig,
  isNoSync,
};
