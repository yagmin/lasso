'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const {
  extractDocId,
  isPlanPath,
  isRevisionPath,
  stripPlaceholderContent,
  processSection,
  generateDocId,
  replaceDeletedRefInContent,
} = require('../../src/commands/browse');

// ── extractDocId ────────────────────────────────────────────────────────

describe('extractDocId', () => {
  const lassoDir = '/project/.lasso';

  it('extracts nugget ID from nuggets path', () => {
    assert.strictEqual(extractDocId('/project/.lasso/nuggets/n-ab3f2k.md', lassoDir), 'n-ab3f2k');
  });

  it('extracts process ID from processes path', () => {
    assert.strictEqual(extractDocId('/project/.lasso/processes/p-xy9z1m.md', lassoDir), 'p-xy9z1m');
  });

  it('extracts tool ID from tools path', () => {
    assert.strictEqual(extractDocId('/project/.lasso/tools/t-mn4k2p.md', lassoDir), 't-mn4k2p');
  });

  it('extracts context ID from contexts path', () => {
    assert.strictEqual(extractDocId('/project/.lasso/contexts/c-qr5s9d.md', lassoDir), 'c-qr5s9d');
  });

  it('returns null for MANIFEST.md', () => {
    assert.strictEqual(extractDocId('/project/.lasso/MANIFEST.md', lassoDir), null);
  });

  it('returns null for GUIDE.md', () => {
    assert.strictEqual(extractDocId('/project/.lasso/GUIDE.md', lassoDir), null);
  });

  it('returns null for files in wrong subdirectory', () => {
    assert.strictEqual(extractDocId('/project/.lasso/plans/n-ab3f.md', lassoDir), null);
  });

  it('returns null for files without proper prefix', () => {
    assert.strictEqual(extractDocId('/project/.lasso/nuggets/x-ab3f.md', lassoDir), null);
  });

  it('returns null for non-.md files', () => {
    assert.strictEqual(extractDocId('/project/.lasso/nuggets/n-ab3f.json', lassoDir), null);
  });

  it('returns null for IDs with wrong length', () => {
    assert.strictEqual(extractDocId('/project/.lasso/nuggets/n-ab.md', lassoDir), null);
    assert.strictEqual(extractDocId('/project/.lasso/nuggets/n-ab3fghx.md', lassoDir), null);
  });

  it('extracts doc ID when path uses native separators (e.g. Windows backslash)', () => {
    const filePath = path.join(lassoDir, 'nuggets', 'n-ab3f2k.md');
    assert.strictEqual(extractDocId(filePath, lassoDir), 'n-ab3f2k');
  });
});

// ── isPlanPath ──────────────────────────────────────────────────────────

describe('isPlanPath', () => {
  const lassoDir = '/project/.lasso';

  it('returns true for a plan file', () => {
    assert.strictEqual(isPlanPath('/project/.lasso/plans/my-plan.md', lassoDir), true);
  });

  it('returns false for a plan in a subdirectory', () => {
    assert.strictEqual(isPlanPath('/project/.lasso/plans/sub/my-plan.md', lassoDir), false);
  });

  it('returns false for non-.md files in plans', () => {
    assert.strictEqual(isPlanPath('/project/.lasso/plans/my-plan.json', lassoDir), false);
  });

  it('returns false for non-plan paths', () => {
    assert.strictEqual(isPlanPath('/project/.lasso/nuggets/n-ab3f.md', lassoDir), false);
  });

  it('returns false for the plans directory itself', () => {
    assert.strictEqual(isPlanPath('/project/.lasso/plans', lassoDir), false);
  });
});

// ── isRevisionPath ──────────────────────────────────────────────────────

describe('isRevisionPath', () => {
  const lassoDir = '/project/.lasso';

  it('returns true for a revision file', () => {
    assert.strictEqual(isRevisionPath('/project/.lasso/revisions/rev-001.md', lassoDir), true);
  });

  it('returns false for files in subdirectories', () => {
    assert.strictEqual(isRevisionPath('/project/.lasso/revisions/backup/rev-001.md', lassoDir), false);
  });

  it('returns false for non-.md files', () => {
    assert.strictEqual(isRevisionPath('/project/.lasso/revisions/rev-001.json', lassoDir), false);
  });

  it('returns false for non-revision paths', () => {
    assert.strictEqual(isRevisionPath('/project/.lasso/nuggets/n-ab3f.md', lassoDir), false);
  });
});

// ── generateDocId ───────────────────────────────────────────────────────

describe('generateDocId', () => {
  it('generates ID with correct prefix format', () => {
    assert.match(generateDocId('n'), /^n-[a-z2-9]{6}$/);
    assert.match(generateDocId('p'), /^p-[a-z2-9]{6}$/);
    assert.match(generateDocId('t'), /^t-[a-z2-9]{6}$/);
    assert.match(generateDocId('c'), /^c-[a-z2-9]{6}$/);
  });

  it('does not contain ambiguous characters (0, o, l, 1)', () => {
    const ambiguous = new Set('0ol1');
    for (let i = 0; i < 100; i++) {
      const id = generateDocId('n');
      const suffix = id.slice(2);
      for (const ch of suffix) {
        assert.ok(!ambiguous.has(ch), `Ambiguous character '${ch}' found in ID ${id}`);
      }
    }
  });

  it('produces deterministic output with mocked Math.random', () => {
    const origRandom = Math.random;
    let callCount = 0;
    Math.random = () => {
      const values = [0, 0.1, 0.5, 0.99];
      return values[callCount++ % values.length];
    };
    try {
      const id = generateDocId('n');
      assert.match(id, /^n-[a-z2-9]{6}$/);
    } finally {
      Math.random = origRandom;
    }
  });

  it('generates unique IDs (statistical)', () => {
    const ids = new Set();
    for (let i = 0; i < 50; i++) {
      ids.add(generateDocId('n'));
    }
    assert.ok(ids.size >= 40, `Expected at least 40 unique IDs but got ${ids.size}`);
  });
});

// ── stripPlaceholderContent ─────────────────────────────────────────────

describe('stripPlaceholderContent', () => {
  it('clears keyword placeholders in metadata', () => {
    const input = '> **Keywords:** {keyword1, keyword2}';
    const result = stripPlaceholderContent(input);
    assert.strictEqual(result, '> **Keywords:** ');
  });

  it('clears category placeholders in metadata', () => {
    const input = '> **Category:** {some category}';
    const result = stripPlaceholderContent(input);
    assert.strictEqual(result, '> **Category:** ');
  });

  it('strips placeholder rows from tables but keeps headers', () => {
    const input = [
      '# Nugget: Test',
      '> **Keywords:** {kw}',
      '',
      '## References',
      '| File | Function | Lines |',
      '|------|----------|-------|',
      '| {file} | {function} | {lines} |',
    ].join('\n');
    const result = stripPlaceholderContent(input);
    assert.ok(result.includes('| File | Function | Lines |'), 'Header row should remain');
    assert.ok(result.includes('|------|----------|-------|'), 'Separator row should remain');
    assert.ok(!result.includes('{file}'), 'Placeholder row should be removed');
  });

  it('strips placeholder lines from prose sections', () => {
    const input = [
      '# Doc: Test',
      '',
      '## Summary',
      '{text}',
      '',
      '## Details',
      'Real content here.',
      '- {placeholder item}',
    ].join('\n');
    const result = stripPlaceholderContent(input);
    assert.ok(!result.includes('{text}'), 'Placeholder text should be removed');
    assert.ok(!result.includes('{placeholder item}'), 'Placeholder list item should be removed');
    assert.ok(result.includes('Real content here.'), 'Real content should remain');
  });

  it('returns content unchanged when there are no sections', () => {
    const input = '# Just a title\n> Metadata here\n';
    assert.strictEqual(stripPlaceholderContent(input), input);
  });

  it('handles multiple sections correctly', () => {
    const input = [
      '# Doc: Test',
      '',
      '## Section A',
      '{placeholder}',
      '## Section B',
      'Keep this line.',
      '## Section C',
      '| Col1 | Col2 |',
      '|------|------|',
      '| {val} | {val} |',
      '| real | data |',
    ].join('\n');
    const result = stripPlaceholderContent(input);
    assert.ok(result.includes('Keep this line.'));
    assert.ok(result.includes('| real | data |'));
    assert.ok(!result.includes('{val}'));
  });

  it('handles subsections (### headings)', () => {
    const input = [
      '# Doc: Test',
      '',
      '## Main Section',
      '### Decisions',
      '| Decision | Rationale | Date | Status |',
      '|----------|-----------|------|--------|',
      '| {decision} | {why chosen} | {DATE or "N/A"} | {status} |',
      '### Constraints',
      '- {constraint}',
    ].join('\n');
    const result = stripPlaceholderContent(input);
    assert.ok(result.includes('### Decisions'));
    assert.ok(result.includes('### Constraints'));
    assert.ok(!result.includes('{decision}'));
    assert.ok(!result.includes('{constraint}'));
  });
});

// ── processSection ──────────────────────────────────────────────────────

describe('processSection', () => {
  it('keeps table header and separator, strips placeholder rows', () => {
    const lines = [
      '| Col1 | Col2 |',
      '|------|------|',
      '| {val} | {val} |',
      '| real | data |',
    ];
    const result = processSection(lines);
    assert.ok(result.includes('| Col1 | Col2 |'));
    assert.ok(result.includes('|------|------|'));
    assert.ok(result.includes('| real | data |'));
    assert.ok(!result.some(l => l.includes('{val}')));
  });

  it('strips placeholder lines from prose', () => {
    const lines = ['', '{placeholder text}', 'Real content.', '- {item}', ''];
    const result = processSection(lines);
    assert.ok(result.includes('Real content.'));
    const nonEmpty = result.filter(l => l.trim() !== '');
    assert.ok(!nonEmpty.some(l => l.includes('{placeholder')));
  });

  it('preserves empty lines in prose', () => {
    const lines = ['', 'content', ''];
    const result = processSection(lines);
    assert.deepStrictEqual(result, ['', 'content', '']);
  });

  it('handles mixed non-placeholder rows in table', () => {
    const lines = [
      '| A | B |',
      '|---|---|',
      '| 1 | 2 |',
      '| 3 | 4 |',
    ];
    const result = processSection(lines);
    assert.strictEqual(result.length, 4);
  });
});

// ── replaceDeletedRefInContent ──────────────────────────────────────────

describe('replaceDeletedRefInContent', () => {
  it('replaces doc ID in prose with deleted placeholder', () => {
    const content = 'This references n-ab3f in text.';
    const result = replaceDeletedRefInContent(content, 'n-ab3f', 'Auth Module');
    assert.strictEqual(result, 'This references [deleted: Auth Module (n-ab3f)] in text.');
  });

  it('replaces doc ID in mermaid blocks with mermaid-safe text', () => {
    const content = [
      '```mermaid',
      'graph TD',
      '  A[n-ab3f] --> B[n-xy4z]',
      '```',
    ].join('\n');
    const result = replaceDeletedRefInContent(content, 'n-ab3f', 'Auth Module');
    assert.ok(result.includes('Deleted: Auth Module'));
    assert.ok(!result.includes('[deleted:'));
  });

  it('handles multiple occurrences', () => {
    const content = 'First n-ab3f then n-ab3f again.';
    const result = replaceDeletedRefInContent(content, 'n-ab3f', 'Test');
    assert.strictEqual(
      result,
      'First [deleted: Test (n-ab3f)] then [deleted: Test (n-ab3f)] again.'
    );
  });

  it('does not match partial IDs', () => {
    const content = 'The ID n-ab3fX should not match.';
    const result = replaceDeletedRefInContent(content, 'n-ab3f', 'Test');
    assert.strictEqual(result, 'The ID n-ab3fX should not match.');
  });

  it('handles content with both mermaid and prose references', () => {
    const content = [
      'See n-ab3f for details.',
      '',
      '```mermaid',
      'graph TD',
      '  n-ab3f --> n-xy4z',
      '```',
      '',
      'Also see n-ab3f.',
    ].join('\n');
    const result = replaceDeletedRefInContent(content, 'n-ab3f', 'Auth');
    // Mermaid should use plain text
    assert.ok(result.includes('Deleted: Auth'));
    // Prose should use bracketed format
    assert.ok(result.includes('[deleted: Auth (n-ab3f)]'));
  });

  it('handles content with no matches', () => {
    const content = 'No references here.';
    const result = replaceDeletedRefInContent(content, 'n-ab3f', 'Test');
    assert.strictEqual(result, content);
  });

  it('handles process, tool, and context IDs', () => {
    assert.ok(replaceDeletedRefInContent('ref p-mn4k end', 'p-mn4k', 'P').includes('[deleted: P (p-mn4k)]'));
    assert.ok(replaceDeletedRefInContent('ref t-mn4k end', 't-mn4k', 'T').includes('[deleted: T (t-mn4k)]'));
    assert.ok(replaceDeletedRefInContent('ref c-mn4k end', 'c-mn4k', 'C').includes('[deleted: C (c-mn4k)]'));
  });
});
