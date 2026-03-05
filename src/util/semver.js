'use strict';

/**
 * Parse a semver-like string into { major, minor, patch }.
 * Treats null, empty string, or invalid input as 0.0.0.
 *
 * @param {string | null | undefined} versionString
 * @returns {{ major: number, minor: number, patch: number }}
 */
function parse(versionString) {
  if (versionString == null || typeof versionString !== 'string') {
    return { major: 0, minor: 0, patch: 0 };
  }
  const trimmed = versionString.trim();
  if (trimmed === '') {
    return { major: 0, minor: 0, patch: 0 };
  }
  const parts = trimmed.split('.').map((n) => parseInt(n, 10));
  const num = (i) => {
    const n = parts[i];
    return (n === undefined || Number.isNaN(n)) ? 0 : Math.max(0, n);
  };
  return {
    major: num(0),
    minor: num(1),
    patch: num(2),
  };
}

/**
 * Compare two version objects or strings.
 *
 * @param {{ major: number, minor: number, patch: number }} a
 * @param {{ major: number, minor: number, patch: number }} b
 * @returns {number} -1 if a < b, 0 if a === b, 1 if a > b
 */
function compare(a, b) {
  const va = typeof a === 'string' ? parse(a) : a;
  const vb = typeof b === 'string' ? parse(b) : b;
  if (va.major !== vb.major) return va.major < vb.major ? -1 : 1;
  if (va.minor !== vb.minor) return va.minor < vb.minor ? -1 : 1;
  if (va.patch !== vb.patch) return va.patch < vb.patch ? -1 : 1;
  return 0;
}

/**
 * Format a version object as "major.minor.patch".
 *
 * @param {{ major: number, minor: number, patch: number }} v
 * @returns {string}
 */
function format(v) {
  return `${v.major}.${v.minor}.${v.patch}`;
}

/**
 * Return true if v is a boundary version (patch === 0), i.e. x.y.0.
 *
 * @param {{ major: number, minor: number, patch: number }} v
 * @returns {boolean}
 */
function isBoundary(v) {
  return v.patch === 0;
}

/**
 * List boundary versions (x.y.0) that lie in the range (fromVersion, toVersion],
 * in ascending order. Only versions with patch === 0 are included.
 * fromVersion and toVersion can be strings; null/undefined from = 0.0.0.
 *
 * @param {string | null | undefined} fromVersion
 * @param {string} toVersion
 * @returns {string[]} Array of version strings like ['1.2.0', '1.3.0']
 */
function boundaryVersionsInRange(fromVersion, toVersion) {
  const from = parse(fromVersion);
  const to = parse(toVersion);

  if (compare(from, to) >= 0) {
    return [];
  }

  const result = [];
  let major = from.major;
  let minor = from.minor + 1;

  while (minor > 999) {
    major += 1;
    minor = 0;
  }

  while (major < to.major || (major === to.major && minor <= to.minor)) {
    result.push(`${major}.${minor}.0`);
    minor += 1;
    if (minor > 999) {
      major += 1;
      minor = 0;
    }
  }

  return result;
}

module.exports = {
  parse,
  compare,
  format,
  isBoundary,
  boundaryVersionsInRange,
};
