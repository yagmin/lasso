'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { findCascade, filterByType } = require('../../src/sync/cascade');

/**
 * Build a graph in-memory for testing (bypasses buildDocGraph which reads fs).
 */
function buildTestGraph(nodes, edges) {
  const graph = new Map();
  for (const [id, type, name] of nodes) {
    graph.set(id, { type, name, references: new Set(), referencedBy: new Set() });
  }
  for (const [from, to] of edges) {
    if (!graph.has(from)) graph.set(from, { type: 'unknown', name: from, references: new Set(), referencedBy: new Set() });
    if (!graph.has(to)) graph.set(to, { type: 'unknown', name: to, references: new Set(), referencedBy: new Set() });
    graph.get(from).references.add(to);
    graph.get(to).referencedBy.add(from);
  }
  return graph;
}

describe('cascade', () => {
  describe('findCascade', () => {
    it('returns empty array when no dependents', () => {
      const graph = buildTestGraph(
        [['n-ab12', 'nugget', 'Standalone']],
        []
      );
      const result = findCascade(graph, ['n-ab12']);
      assert.deepStrictEqual(result, []);
    });

    it('finds direct dependents (depth 1)', () => {
      const graph = buildTestGraph(
        [
          ['n-ab12', 'nugget', 'Auth'],
          ['p-cd34', 'process', 'Login Flow'],
        ],
        [['p-cd34', 'n-ab12']] // process references nugget → nugget change cascades to process
      );
      const result = findCascade(graph, ['n-ab12']);
      assert.strictEqual(result.length, 1);
      assert.strictEqual(result[0].id, 'p-cd34');
      assert.strictEqual(result[0].type, 'process');
      assert.strictEqual(result[0].depth, 1);
    });

    it('finds transitive dependents (depth 2)', () => {
      const graph = buildTestGraph(
        [
          ['n-ab12', 'nugget', 'Auth'],
          ['p-cd34', 'process', 'Login'],
          ['c-ef56', 'context', 'Security Overview'],
        ],
        [
          ['p-cd34', 'n-ab12'],   // process refs nugget
          ['c-ef56', 'p-cd34'],   // context refs process
        ]
      );
      const result = findCascade(graph, ['n-ab12']);
      assert.strictEqual(result.length, 2);
      const ids = result.map(r => r.id);
      assert.ok(ids.includes('p-cd34'));
      assert.ok(ids.includes('c-ef56'));
      const context = result.find(r => r.id === 'c-ef56');
      assert.strictEqual(context.depth, 2);
    });

    it('respects maxDepth', () => {
      const graph = buildTestGraph(
        [
          ['n-ab12', 'nugget', 'A'],
          ['p-cd34', 'process', 'B'],
          ['c-ef56', 'context', 'C'],
        ],
        [
          ['p-cd34', 'n-ab12'],
          ['c-ef56', 'p-cd34'],
        ]
      );
      const result = findCascade(graph, ['n-ab12'], 1);
      assert.strictEqual(result.length, 1);
      assert.strictEqual(result[0].id, 'p-cd34');
    });

    it('does not revisit nodes (cycle-safe)', () => {
      const graph = buildTestGraph(
        [
          ['n-ab12', 'nugget', 'A'],
          ['p-cd34', 'process', 'B'],
        ],
        [
          ['p-cd34', 'n-ab12'],
          ['n-ab12', 'p-cd34'], // mutual reference
        ]
      );
      const result = findCascade(graph, ['n-ab12']);
      // Should find p-cd34 but not revisit n-ab12
      assert.strictEqual(result.length, 1);
      assert.strictEqual(result[0].id, 'p-cd34');
    });

    it('includes path trace', () => {
      const graph = buildTestGraph(
        [
          ['n-ab12', 'nugget', 'A'],
          ['p-cd34', 'process', 'B'],
          ['c-ef56', 'context', 'C'],
        ],
        [
          ['p-cd34', 'n-ab12'],
          ['c-ef56', 'p-cd34'],
        ]
      );
      const result = findCascade(graph, ['n-ab12']);
      const context = result.find(r => r.id === 'c-ef56');
      assert.deepStrictEqual(context.path, ['n-ab12', 'p-cd34', 'c-ef56']);
    });

    it('handles unknown node gracefully', () => {
      const graph = new Map();
      const result = findCascade(graph, ['n-xxxx']);
      assert.deepStrictEqual(result, []);
    });
  });

  describe('filterByType', () => {
    it('filters by document type', () => {
      const cascadeResults = [
        { id: 'p-cd34', type: 'process', name: 'Login', path: ['n-ab12', 'p-cd34'], depth: 1 },
        { id: 'c-ef56', type: 'context', name: 'Overview', path: ['n-ab12', 'c-ef56'], depth: 1 },
        { id: 'n-gh78', type: 'nugget', name: 'Other', path: ['n-ab12', 'n-gh78'], depth: 1 },
      ];
      const processes = filterByType(cascadeResults, 'process');
      assert.strictEqual(processes.length, 1);
      assert.strictEqual(processes[0].id, 'p-cd34');
    });

    it('returns empty array for no matches', () => {
      const cascadeResults = [
        { id: 'p-cd34', type: 'process', name: 'Login', path: [], depth: 1 },
      ];
      const tools = filterByType(cascadeResults, 'tool');
      assert.deepStrictEqual(tools, []);
    });

    it('returns empty array for empty input', () => {
      assert.deepStrictEqual(filterByType([], 'process'), []);
    });
  });
});
