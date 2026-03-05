'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

describe('merge-check command', () => {
  let tmpDir;
  let lassoDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-merge-check-'));
    lassoDir = path.join(tmpDir, '.lasso');
    fs.mkdirSync(lassoDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function writeMiniManifest() {
    fs.writeFileSync(path.join(lassoDir, 'MANIFEST.md'), [
      '# Lasso Manifest',
      '',
      '## Quick Stats',
      '',
      '| Type | Count | Last Updated |',
      '|------|-------|--------------|',
      '| Nuggets | 0 | - |',
      '',
    ].join('\n'));
  }

  function writeValidRefs(refs) {
    fs.writeFileSync(path.join(lassoDir, 'refs.json'), JSON.stringify({
      version: '1.0.0',
      refs: refs || {},
      byFile: {},
    }, null, 2));
  }

  function writeDocHistory(data) {
    fs.writeFileSync(path.join(lassoDir, 'doc-history.json'), JSON.stringify(data, null, 2) + '\n');
  }

  function writeNugget(id, name) {
    const dir = path.join(lassoDir, 'nuggets');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.md`), [
      `# Nugget: ${name}`,
      '',
      `> **ID:** ${id}`,
      `> **Version:** 1.0.0`,
      `> **Status:** draft`,
      `> **Keywords:** test`,
      `> **Updated:** 2025-01-01`,
      '',
      '## Purpose',
      '',
      'Test nugget.',
    ].join('\n'));
  }

  function runMergeCheck(args) {
    const binPath = path.resolve(__dirname, '../../bin/lasso.js');
    try {
      const cmdArgs = [binPath, 'merge-check', '--dir', lassoDir];
      if (args) cmdArgs.push(...args.trim().split(/\s+/));
      const output = execFileSync(
        process.execPath,
        cmdArgs,
        { encoding: 'utf8', timeout: 10000, cwd: tmpDir }
      );
      return { exitCode: 0, output };
    } catch (err) {
      return { exitCode: err.status, output: err.stdout || '', stderr: err.stderr || '' };
    }
  }

  it('exits 0 when all files are valid', () => {
    writeMiniManifest();
    writeValidRefs();
    const { exitCode, output } = runMergeCheck();
    assert.strictEqual(exitCode, 0);
    assert.ok(output.includes('valid'), 'Output should indicate validity');
  });

  it('--check-only exits 1 when MANIFEST.md is missing (no regeneration)', () => {
    writeValidRefs();
    // No writeMiniManifest()
    const { exitCode, output } = runMergeCheck('--check-only');
    assert.strictEqual(exitCode, 1);
    assert.ok(output.includes('MANIFEST.md') && (output.includes('missing') || output.includes('Missing')), 'Should report MANIFEST missing');
    assert.ok(!fs.existsSync(path.join(lassoDir, 'MANIFEST.md')), 'MANIFEST.md should not be created');
  });

  it('--check-only exits 0 when MANIFEST.md exists and is valid', () => {
    writeMiniManifest();
    writeValidRefs();
    const { exitCode } = runMergeCheck('--check-only');
    assert.strictEqual(exitCode, 0);
  });

  it('exits 1 when refs.json is invalid JSON', () => {
    writeMiniManifest();
    fs.writeFileSync(path.join(lassoDir, 'refs.json'), '{ broken json');
    const { exitCode } = runMergeCheck();
    assert.strictEqual(exitCode, 1);
  });

  it('detects duplicate document IDs', () => {
    writeMiniManifest();
    writeValidRefs({ 'n-abc123': { files: [], functions: [] }, 'n-def456': { files: [], functions: [] } });
    writeNugget('n-abc123', 'First');

    // Create a second nugget file with the same ID in the same directory
    writeNugget('n-abc123', 'Second');
    // The above overwrites the first file, so we need two files with the same ID
    // Write the duplicate manually with a different filename
    const nuggetsDir = path.join(lassoDir, 'nuggets');
    fs.writeFileSync(path.join(nuggetsDir, 'n-abc123-dup.md'), [
      '# Nugget: Duplicate',
      '',
      '> **ID:** n-abc123',
      '> **Version:** 1.0.0',
      '> **Status:** draft',
      '> **Keywords:** test',
      '> **Updated:** 2025-01-01',
      '',
      '## Purpose',
      '',
      'Duplicate ID.',
    ].join('\n'));

    const { exitCode, output } = runMergeCheck('--json');
    assert.strictEqual(exitCode, 1);
    const result = JSON.parse(output);
    assert.strictEqual(result.valid, false);
    assert.ok(result.errors.some(e => e.message.includes('Duplicate')));
  });

  it('warns about orphaned refs.json entries', () => {
    writeMiniManifest();
    writeValidRefs({ 'n-ghost1': { files: [], functions: [] } });
    // No actual nugget file for n-ghost1
    const { output } = runMergeCheck('--json');
    const result = JSON.parse(output);
    assert.ok(result.warnings.some(w => w.message.includes('n-ghost1')));
  });

  it('json output has expected shape', () => {
    writeMiniManifest();
    writeValidRefs();
    const { output } = runMergeCheck('--json');
    const result = JSON.parse(output);
    assert.ok('valid' in result);
    assert.ok('stats' in result);
    assert.ok('errors' in result);
    assert.ok('warnings' in result);
  });

  it('--fix deduplicates doc-history.json revision entries and recomputes currentVersion', () => {
    writeMiniManifest();
    writeValidRefs();
    writeDocHistory({
      version: 1,
      documents: {
        'n-fix1': {
          currentVersion: '1.0.0',
          revisions: [
            { version: '1.0.0', date: '2025-01-01T10:00:00.000Z', author: 'machine' },
            { version: '1.0.0', date: '2025-01-01T12:00:00.000Z', author: 'human' },
            { version: '1.1.0', date: '2025-01-02T00:00:00.000Z', author: 'machine' },
          ],
        },
      },
    });

    const { exitCode, output } = runMergeCheck('--fix');
    assert.strictEqual(exitCode, 0);
    assert.ok(output.includes('repaired (deduplicated revisions)'));

    const raw = fs.readFileSync(path.join(lassoDir, 'doc-history.json'), 'utf8');
    const data = JSON.parse(raw);
    const revs = data.documents['n-fix1'].revisions;
    assert.strictEqual(revs.length, 2);
    assert.strictEqual(data.documents['n-fix1'].currentVersion, '1.1.0');
    const v100 = revs.find(r => r.version === '1.0.0');
    assert.ok(v100);
    assert.strictEqual(v100.date, '2025-01-01T12:00:00.000Z', 'later date kept');
  });

  it('--fix resolves duplicate IDs by renaming duplicate file and updating refs/history', () => {
    writeMiniManifest();
    writeValidRefs({ 'n-abc123': { files: [], functions: [] } });
    const nuggetsDir = path.join(lassoDir, 'nuggets');
    fs.mkdirSync(nuggetsDir, { recursive: true });
    fs.writeFileSync(path.join(nuggetsDir, 'n-abc123.md'), [
      '# Nugget: First',
      '',
      '> **ID:** n-abc123',
      '> **Version:** 1.0.0',
      '> **Status:** draft',
      '> **Keywords:** test',
      '> **Updated:** 2025-01-01',
      '',
      '## Purpose',
      '',
      'Canonical nugget.',
    ].join('\n'));
    fs.writeFileSync(path.join(nuggetsDir, 'n-abc123-dup.md'), [
      '# Nugget: Duplicate',
      '',
      '> **ID:** n-abc123',
      '> **Version:** 1.0.0',
      '> **Status:** draft',
      '> **Keywords:** test',
      '> **Updated:** 2025-01-01',
      '',
      '## Purpose',
      '',
      'Duplicate ID.',
    ].join('\n'));

    const { exitCode, output } = runMergeCheck('--fix');
    assert.strictEqual(exitCode, 0, output);
    assert.ok(output.includes('Fixed 1 duplicate'), 'Output should report one fix');
    assert.ok(output.includes('n-abc123'), 'Output should mention old ID');
    assert.ok(output.includes('nuggets/'), 'Output should mention nuggets path');

    const nuggetFiles = fs.readdirSync(nuggetsDir).filter(f => f.endsWith('.md'));
    assert.strictEqual(nuggetFiles.length, 2, 'Should have 2 nugget files (canonical + renamed)');
    const canonicalStays = nuggetFiles.includes('n-abc123.md') ? 'n-abc123.md' : nuggetFiles.includes('n-abc123-dup.md') ? 'n-abc123-dup.md' : null;
    assert.ok(canonicalStays, 'One of n-abc123.md or n-abc123-dup.md should remain as canonical');
    const renamedFile = nuggetFiles.find(f => f !== canonicalStays);
    assert.ok(renamedFile, 'One file should be the renamed duplicate');
    assert.ok(/^n-[a-z0-9]{6}\.md$/.test(renamedFile), 'Renamed file should match n-xxxxxx.md');
    const renamedContent = fs.readFileSync(path.join(nuggetsDir, renamedFile), 'utf8');
    const newId = renamedFile.replace('.md', '');
    assert.ok(renamedContent.includes(`**ID:** ${newId}`), 'Renamed file content should have new ID');

    const { exitCode: code2 } = runMergeCheck();
    assert.strictEqual(code2, 0, 'merge-check without --fix should pass after fix');

    const refsRaw = fs.readFileSync(path.join(lassoDir, 'refs.json'), 'utf8');
    const refs = JSON.parse(refsRaw);
    assert.ok(refs.refs[newId], 'refs.json should have entry for new ID');
    assert.deepEqual(refs.refs[newId], { files: [], functions: [] });
  });

  it('--fix with no duplicates exits 0 and does nothing', () => {
    writeMiniManifest();
    writeValidRefs();
    writeNugget('n-uniq1', 'Only');
    const { exitCode, output } = runMergeCheck('--fix');
    assert.strictEqual(exitCode, 0);
    assert.ok(!output.includes('Fixed 1 duplicate'), 'Should not report duplicate fixes when none');
    assert.ok(fs.existsSync(path.join(lassoDir, 'nuggets', 'n-uniq1.md')), 'Document should be unchanged');
  });
});
