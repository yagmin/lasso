'use strict';

/**
 * Lightweight regex-based Mermaid diagram validator.
 *
 * Catches the most common LLM-generated errors — specifically multi-word
 * bare node IDs in edges (e.g. `N1 --> Save draft`).  A full parser would
 * be needed to catch everything, but this covers the class of errors seen
 * in practice.
 */

// Matches ```mermaid … ``` blocks in markdown content.
const MERMAID_BLOCK_RE = /```mermaid\s*\n([\s\S]*?)```/g;

// Arrow patterns used in Mermaid flowcharts (covers -->, --->, -.->  etc.)
const ARROW_RE = /--|->|-->/;

/**
 * Check whether a token looks like a valid single-token node ID.
 * Valid IDs are alphanumeric (may include underscores/hyphens) with no spaces,
 * OR a node with a shape delimiter already attached (e.g. `A[label]`).
 */
function isSingleTokenId(token) {
  return /^[A-Za-z0-9_-]+(?:\[.*\]|\(.*\)|\{.*\})?$/.test(token);
}

/**
 * Validate a single mermaid code block (without the fence markers).
 * Returns an array of { line, message } warnings.
 */
function validateMermaidBlock(code) {
  const warnings = [];
  const lines = code.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();

    // Skip blank lines, comments, directives, and graph/subgraph declarations
    if (
      !trimmed ||
      trimmed.startsWith('%%') ||
      trimmed.startsWith('graph ') ||
      trimmed.startsWith('flowchart ') ||
      trimmed.startsWith('subgraph ') ||
      trimmed === 'end' ||
      trimmed.startsWith('style ') ||
      trimmed.startsWith('classDef ') ||
      trimmed.startsWith('class ') ||
      trimmed.startsWith('click ')
    ) {
      continue;
    }

    // Detect edge lines by looking for arrow patterns
    if (!ARROW_RE.test(trimmed)) continue;

    const hasLabel = /\|[^|]*\|/.test(trimmed);
    const arrowTokens = trimmed.match(/-+->|--+|-.->|={2,}>?|~~~/g) || [];

    // Strip edge labels (e.g. |Yes| or |"Some label"|) so they don't
    // interfere with node-reference detection.
    const stripped = trimmed.replace(/\|[^|]*\|/g, '');

    // Split on arrow tokens to get node references.
    const parts = stripped.split(/\s*(?:-+->|--+|-.->|={2,}>?|~~~)\s*/);

    // Multiple edges on a single line combined with an edge label is a
    // common source of Mermaid parse errors (e.g. SYNC -->|"X"| A --> B).
    // Require these to be split into separate lines.
    if (hasLabel && arrowTokens.length > 1) {
      warnings.push({
        line: i + 1,
        message: 'Multiple edges with a label on one line. Split labeled edges into separate lines (one edge per line).',
      });
    }

    for (const part of parts) {
      const p = part.trim();
      if (!p) continue;

      // If the part contains a space and isn't wrapped in shape delimiters,
      // it's likely a bare multi-word node reference.
      if (/\s/.test(p) && !/[\[\(\{]/.test(p)) {
        warnings.push({
          line: i + 1,
          message: `Bare multi-word node reference in edge: "${p}". Declare it as a node first (e.g. N1["${p}"]) and reference by ID.`,
        });
        continue;
      }

      // Guard against using reserved keywords as node IDs in edges.
      const lower = p.toLowerCase();
      if (lower === 'end' || lower === 'graph' || lower === 'flowchart' || lower === 'subgraph') {
        warnings.push({
          line: i + 1,
          message: `Reserved keyword "${p}" used as a node ID in an edge. Choose a different ID (e.g. endNode, processEnd).`,
        });
      }
    }
  }

  return warnings;
}

/**
 * Extract and validate all ```mermaid blocks in a markdown string.
 * Returns an array of { block, warnings } where warnings is { line, message }[].
 * Only entries with warnings are included.
 */
function validateMermaidBlocks(content) {
  const results = [];
  let match;

  MERMAID_BLOCK_RE.lastIndex = 0;
  while ((match = MERMAID_BLOCK_RE.exec(content)) !== null) {
    const code = match[1];
    const warnings = validateMermaidBlock(code);
    if (warnings.length > 0) {
      results.push({ block: code.trim(), warnings });
    }
  }

  return results;
}

module.exports = { validateMermaidBlock, validateMermaidBlocks };
