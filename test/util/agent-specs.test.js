'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const {
  AGENT_SPEC_REL_PATHS,
  verifyAndRestoreAgentSpecs,
} = require('../../src/util/agent-specs');

describe('agent-specs', () => {
  const pkgLasso = path.join(__dirname, '..', '..', 'lasso');

  describe('AGENT_SPEC_REL_PATHS', () => {
    it('includes the three shipped agent specs', () => {
      assert.deepStrictEqual(AGENT_SPEC_REL_PATHS, [
        'agents/lasso-documenter.md',
        'agents/lasso-context.md',
        'agents/lasso-find-usage.md',
      ]);
    });
  });

  describe('verifyAndRestoreAgentSpecs', () => {
    it('restores all agent specs when .lasso/agents is missing', () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-agent-specs-'));
      try {
        const { restored } = verifyAndRestoreAgentSpecs(tmp);
        assert.strictEqual(restored.length, 3);
        assert.ok(restored.includes('agents/lasso-documenter.md'));
        assert.ok(restored.includes('agents/lasso-context.md'));
        assert.ok(restored.includes('agents/lasso-find-usage.md'));
        for (const rel of AGENT_SPEC_REL_PATHS) {
          const full = path.join(tmp, rel);
          assert.ok(fs.existsSync(full), `${rel} should exist`);
          const content = fs.readFileSync(full, 'utf8');
          const name = path.basename(rel, '.md');
          assert.ok(content.includes(`name: ${name}`), `${rel} should contain name: ${name}`);
        }
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('restores only missing or invalid agent specs', () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-agent-specs-'));
      try {
        const agentsDir = path.join(tmp, 'agents');
        fs.mkdirSync(agentsDir, { recursive: true });
        const validPath = path.join(agentsDir, 'lasso-context.md');
        const validContent = `---
name: lasso-context
description: test
---

# Lasso Context
`;
        fs.writeFileSync(validPath, validContent, 'utf8');

        const { restored } = verifyAndRestoreAgentSpecs(tmp);
        assert.strictEqual(restored.length, 2);
        assert.ok(restored.includes('agents/lasso-documenter.md'));
        assert.ok(restored.includes('agents/lasso-find-usage.md'));
        assert.ok(!restored.includes('agents/lasso-context.md'));
        assert.strictEqual(fs.readFileSync(validPath, 'utf8'), validContent);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('restores corrupted file (wrong name in frontmatter)', () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-agent-specs-'));
      try {
        const agentsDir = path.join(tmp, 'agents');
        fs.mkdirSync(agentsDir, { recursive: true });
        const badPath = path.join(agentsDir, 'lasso-documenter.md');
        fs.writeFileSync(badPath, '---\nname: wrong-name\n---\n\n# Bad\n', 'utf8');

        const { restored } = verifyAndRestoreAgentSpecs(tmp);
        assert.ok(restored.includes('agents/lasso-documenter.md'));
        const content = fs.readFileSync(badPath, 'utf8');
        assert.ok(content.includes('name: lasso-documenter'));
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('restores nothing when all agent specs are valid', () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-agent-specs-'));
      try {
        const { restored: first } = verifyAndRestoreAgentSpecs(tmp);
        assert.strictEqual(first.length, 3);
        const { restored: second } = verifyAndRestoreAgentSpecs(tmp);
        assert.strictEqual(second.length, 0);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });
  });
});
