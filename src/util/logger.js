'use strict';

/**
 * Colored terminal output utilities.
 */

const supportsColor = process.stdout.isTTY && !process.env.NO_COLOR;

const colors = {
  reset: supportsColor ? '\x1b[0m' : '',
  bold: supportsColor ? '\x1b[1m' : '',
  dim: supportsColor ? '\x1b[2m' : '',
  red: supportsColor ? '\x1b[31m' : '',
  green: supportsColor ? '\x1b[32m' : '',
  yellow: supportsColor ? '\x1b[33m' : '',
  blue: supportsColor ? '\x1b[34m' : '',
  cyan: supportsColor ? '\x1b[36m' : '',
  gray: supportsColor ? '\x1b[90m' : '',
};

function info(msg) {
  console.log(`${colors.blue}[lasso]${colors.reset} ${msg}`);
}

function success(msg) {
  console.log(`${colors.green}[lasso]${colors.reset} ${msg}`);
}

function warn(msg) {
  console.log(`${colors.yellow}[lasso]${colors.reset} ${msg}`);
}

function error(msg) {
  console.error(`${colors.red}[lasso]${colors.reset} ${msg}`);
}

function dim(msg) {
  return `${colors.dim}${msg}${colors.reset}`;
}

function bold(msg) {
  return `${colors.bold}${msg}${colors.reset}`;
}

function label(key, value) {
  console.log(`  ${colors.dim}${key}:${colors.reset} ${value}`);
}

module.exports = {
  colors,
  info,
  success,
  warn,
  error,
  dim,
  bold,
  label,
};
