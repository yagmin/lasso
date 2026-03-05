'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  validateMermaidBlock,
  validateMermaidBlocks,
} = require('../../src/sync/validate-mermaid');

describe('validate-mermaid', () => {
  describe('validateMermaidBlock', () => {
    it('returns no warnings for a valid diagram', () => {
      const code = [
        'graph TD',
        '  N1[Start process]',
        '  N2[Validate input]',
        '  N3{Is valid?}',
        '  N4[Save draft]',
        '  N1 --> N2',
        '  N2 --> N3',
        '  N3 -->|Yes| N4',
      ].join('\n');
      const warnings = validateMermaidBlock(code);
      assert.deepStrictEqual(warnings, []);
    });

    it('flags bare multi-word node references in edges', () => {
      const code = [
        'graph TD',
        '  N1[Start]',
        '  N1 --> Save draft',
      ].join('\n');
      const warnings = validateMermaidBlock(code);
      assert.ok(warnings.length > 0, 'expected at least one warning');
      assert.ok(warnings[0].message.includes('Save draft'));
    });

    it('flags multi-word references on the left side of an edge', () => {
      const code = [
        'graph TD',
        '  Set final status --> N2',
      ].join('\n');
      const warnings = validateMermaidBlock(code);
      assert.ok(warnings.length > 0, 'expected at least one warning');
      assert.ok(warnings[0].message.includes('Set final status'));
    });

    it('allows properly declared nodes with multi-word labels', () => {
      const code = [
        'graph TD',
        '  N1[Save draft]',
        '  N2[Set final status]',
        '  N1 --> N2',
      ].join('\n');
      const warnings = validateMermaidBlock(code);
      assert.deepStrictEqual(warnings, []);
    });

    it('allows edge labels with spaces', () => {
      const code = [
        'graph TD',
        '  N1 -->|"Yes (approved)"| N2',
        '  N2 -->|No| N3',
      ].join('\n');
      const warnings = validateMermaidBlock(code);
      assert.deepStrictEqual(warnings, []);
    });

    it('skips comments, directives, and subgraph declarations', () => {
      const code = [
        'graph TD',
        '  %% this is a comment',
        '  subgraph Approval',
        '    N1[Review] --> N2[Approve]',
        '  end',
      ].join('\n');
      const warnings = validateMermaidBlock(code);
      assert.deepStrictEqual(warnings, []);
    });

    it('flags multiple edges with a label on a single line', () => {
      const code = [
        'graph TD',
        '  SYNC -->|"Deal COMPLETED"| SOLD --> END',
      ].join('\n');
      const warnings = validateMermaidBlock(code);
      assert.ok(warnings.length > 0, 'expected at least one warning');
      assert.ok(
        warnings.some(w => w.message.includes('Multiple edges with a label')),
        'expected a warning about multiple labeled edges on one line'
      );
    });
  });

  describe('validateMermaidBlocks', () => {
    it('extracts and validates mermaid blocks from markdown', () => {
      const md = [
        '# Process',
        '',
        'Some text.',
        '',
        '```mermaid',
        'graph TD',
        '  N1[Start] --> Save draft',
        '```',
        '',
        'More text.',
      ].join('\n');
      const results = validateMermaidBlocks(md);
      assert.strictEqual(results.length, 1);
      assert.ok(results[0].warnings.length > 0);
    });

    it('returns empty array for markdown with no mermaid blocks', () => {
      const md = '# Just a heading\n\nSome text.';
      const results = validateMermaidBlocks(md);
      assert.deepStrictEqual(results, []);
    });

    it('returns empty array for valid mermaid blocks', () => {
      const md = [
        '```mermaid',
        'graph TD',
        '  A[Start] --> B[End]',
        '```',
      ].join('\n');
      const results = validateMermaidBlocks(md);
      assert.deepStrictEqual(results, []);
    });
  });
});
