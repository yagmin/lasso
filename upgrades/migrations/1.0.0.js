'use strict';

/**
 * Placeholder migration for 1.0.0. No-op; used to validate the upgrade pipeline.
 * Replace or extend with real logic when a 1.0.0 release needs structural changes.
 */

function run(lassoDir, projectRoot, fromVersion, toVersion) {
  // No-op: no file renames or schema changes for this boundary yet.
}

module.exports = {
  run,
  tier: 'minor',
};
