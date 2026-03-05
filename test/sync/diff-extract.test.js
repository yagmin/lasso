'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { resolveFileRepo } = require('../../src/sync/diff-extract');

describe('diff-extract', () => {
  describe('resolveFileRepo', () => {
    it('resolves single-repo paths', () => {
      const gitContext = {
        mode: 'single-repo',
        repos: [{ repoPath: '/project', isGit: true }],
      };
      const result = resolveFileRepo('src/foo.js', gitContext);
      assert.deepStrictEqual(result, { repoDir: '/project', relPath: 'src/foo.js' });
    });

    it('resolves multi-repo paths with prefix stripping', () => {
      const gitContext = {
        mode: 'multi-repo',
        repos: [
          { prefix: 'backend', repoPath: '/repos/backend', isGit: true },
          { prefix: 'frontend', repoPath: '/repos/frontend', isGit: true },
        ],
      };
      const result = resolveFileRepo('backend/src/foo.py', gitContext);
      assert.deepStrictEqual(result, { repoDir: '/repos/backend', relPath: 'src/foo.py' });
    });

    it('resolves multi-repo with trailing slash prefix', () => {
      const gitContext = {
        mode: 'multi-repo',
        repos: [
          { prefix: 'backend/', repoPath: '/repos/backend', isGit: true },
        ],
      };
      const result = resolveFileRepo('backend/src/foo.py', gitContext);
      assert.deepStrictEqual(result, { repoDir: '/repos/backend', relPath: 'src/foo.py' });
    });

    it('returns null for no-git mode', () => {
      const gitContext = { mode: 'no-git', repos: [] };
      const result = resolveFileRepo('src/foo.js', gitContext);
      assert.strictEqual(result, null);
    });

    it('returns null for multi-repo when no prefix matches', () => {
      const gitContext = {
        mode: 'multi-repo',
        repos: [
          { prefix: 'backend', repoPath: '/repos/backend', isGit: true },
        ],
      };
      const result = resolveFileRepo('frontend/src/foo.js', gitContext);
      assert.strictEqual(result, null);
    });

    it('skips non-git repos in multi-repo mode', () => {
      const gitContext = {
        mode: 'multi-repo',
        repos: [
          { prefix: 'backend', repoPath: '/repos/backend', isGit: false },
        ],
      };
      const result = resolveFileRepo('backend/src/foo.py', gitContext);
      assert.strictEqual(result, null);
    });
  });
});
