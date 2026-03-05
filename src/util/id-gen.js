'use strict';

/**
 * Generate a 6-character alphanumeric ID.
 * Uses lowercase letters and digits, excluding ambiguous characters (0, o, l, 1).
 *
 * 6 chars from 32-char alphabet = 32^6 ≈ 1 billion possible IDs.
 */

const CHARS = 'abcdefghijkmnpqrstuvwxyz23456789';
const ID_LENGTH = 6;

function generateId() {
  let id = '';
  for (let i = 0; i < ID_LENGTH; i++) {
    id += CHARS[Math.floor(Math.random() * CHARS.length)];
  }
  return id;
}

/**
 * Generate a prefixed ID (e.g., "n-a7k2m3", "p-m3f8x2").
 */
function generatePrefixedId(prefix) {
  return `${prefix}-${generateId()}`;
}

module.exports = {
  CHARS,
  ID_LENGTH,
  generateId,
  generatePrefixedId,
};
