#!/usr/bin/env node
'use strict';

/**
 * Lasso StatusLine hook — pending update indicators.
 *
 * Reads .lasso/.state/update-queue.json.
 * Shows: "📋 12 pending — /lasso-update"
 *
 * Input (stdin): Claude Code hook payload JSON (expects payload.cwd)
 * Output (stdout): Status line text, or empty
 * Exit 0 always — never blocks.
 */

const fs = require('fs');
const path = require('path');

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  try {
    main(JSON.parse(input));
  } catch (_) {
    process.exit(0);
  }
});

function main(payload) {
  let cwd;
  try {
    cwd = payload.cwd || process.cwd();
  } catch (_) {
    cwd = process.cwd();
  }

  const lassoDir = findLassoDir(cwd);
  if (!lassoDir) process.exit(0);

  if (isNoSync(lassoDir)) process.exit(0);

  let pendingCount = 0;
  const queueFile = path.join(lassoDir, '.state', 'update-queue.json');
  try {
    const raw = fs.readFileSync(queueFile, 'utf8');
    const data = JSON.parse(raw);
    if (data && Array.isArray(data.items)) {
      pendingCount = data.items.filter(
        i => i.status === 'pending' || i.status === 'grouped' || i.status === 'in-progress'
      ).length;
    }
  } catch (_) {}

  if (pendingCount === 0) process.exit(0);

  process.stdout.write(`📋 ${pendingCount} pending — /lasso-update`);
  process.exit(0);
}

function isNoSync(lassoDir) {
  try {
    const configPath = path.join(lassoDir, 'config.json');
    if (!fs.existsSync(configPath)) return false;
    const data = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    return data && data.mode === 'no-sync';
  } catch (_) {
    return false;
  }
}

function findLassoDir(startDir) {
  let dir = startDir;
  const root = path.parse(dir).root;
  while (dir !== root) {
    const candidate = path.join(dir, '.lasso');
    try {
      if (fs.statSync(candidate).isDirectory()) return candidate;
    } catch (_) {}
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
