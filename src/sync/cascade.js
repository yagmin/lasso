'use strict';

const fs = require('fs');
const path = require('path');
const parseMarkdown = require('./parse-markdown');

/**
 * Cascade detection: when a nugget changes, find related processes/contexts
 * that may also need updating.
 *
 * Builds a cross-reference graph from MANIFEST tables and document content,
 * then uses BFS to find affected documents.
 */

/**
 * Build a document cross-reference graph from MANIFEST and document content.
 *
 * Returns: Map<docId, { type, name, references: Set<docId>, referencedBy: Set<docId> }>
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 */
function buildDocGraph(lassoDir) {
  const graph = new Map();
  const manifest = parseMarkdown.parseManifest(lassoDir);
  if (!manifest) return graph;

  // 1. Add all documents from MANIFEST tables
  addManifestEntries(graph, manifest.raw, '## Nuggets', 'nugget');
  addManifestEntries(graph, manifest.raw, '## Processes', 'process');
  addManifestEntries(graph, manifest.raw, '## Tools', 'tool');
  addManifestEntries(graph, manifest.raw, '## Contexts', 'context');

  // 2. Parse process documents for component references
  const processDir = path.join(lassoDir, 'processes');
  if (fs.existsSync(processDir)) {
    for (const file of fs.readdirSync(processDir).filter(f => f.endsWith('.md'))) {
      const content = fs.readFileSync(path.join(processDir, file), 'utf8');
      const processId = extractDocId(content, 'p-');
      if (!processId) continue;

      const refs = parseProcessComponents(content);
      for (const refId of refs) {
        addEdge(graph, processId, refId);
      }
    }
  }

  // 3. Parse context documents for cross-references
  const contextDir = path.join(lassoDir, 'contexts');
  if (fs.existsSync(contextDir)) {
    for (const file of fs.readdirSync(contextDir).filter(f => f.endsWith('.md'))) {
      const content = fs.readFileSync(path.join(contextDir, file), 'utf8');
      const contextId = extractDocId(content, 'c-');
      if (!contextId) continue;

      const refs = parseContextCrossRefs(content);
      for (const refId of refs) {
        addEdge(graph, contextId, refId);
      }
    }
  }

  // 4. Scan all doc content for ID references (catch cross-refs in any doc)
  for (const subdir of ['nuggets', 'processes', 'tools', 'contexts']) {
    const dir = path.join(lassoDir, subdir);
    if (!fs.existsSync(dir)) continue;

    for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.md'))) {
      const content = fs.readFileSync(path.join(dir, file), 'utf8');
      const docId = extractAnyDocId(content);
      if (!docId) continue;

      const mentionedIds = scanForDocIds(content, docId);
      for (const refId of mentionedIds) {
        addEdge(graph, docId, refId);
      }
    }
  }

  return graph;
}

/**
 * Find cascade impacts: BFS from changed document IDs through the graph.
 *
 * @param {Map} graph - Document graph from buildDocGraph
 * @param {Array<string>} changedIds - Document IDs that changed
 * @param {number} maxDepth - Maximum BFS depth (default 3)
 * @returns {Array<{id, type, name, path: string[], depth: number}>} - Affected documents
 */
function findCascade(graph, changedIds, maxDepth = 3) {
  const visited = new Set(changedIds);
  const results = [];
  const queue = changedIds.map(id => ({ id, path: [id], depth: 0 }));

  while (queue.length > 0) {
    const current = queue.shift();
    if (current.depth >= maxDepth) continue;

    const node = graph.get(current.id);
    if (!node) continue;

    // Check documents that reference this one (referencedBy = things that depend on it)
    for (const refId of node.referencedBy) {
      if (visited.has(refId)) continue;
      visited.add(refId);

      const refNode = graph.get(refId);
      const cascadePath = [...current.path, refId];

      results.push({
        id: refId,
        type: refNode ? refNode.type : 'unknown',
        name: refNode ? refNode.name : refId,
        path: cascadePath,
        depth: current.depth + 1,
      });

      queue.push({ id: refId, path: cascadePath, depth: current.depth + 1 });
    }
  }

  return results;
}

// ── Parsing helpers ─────────────────────────────────────────────────────

/**
 * Extract nugget/tool/sub-process IDs from a process document.
 * Looks in Components table and mermaid diagram references.
 */
function parseProcessComponents(content) {
  const ids = new Set();

  // Match document IDs in the content: n-XXXXXX, p-XXXXXX, t-XXXXXX, c-XXXXXX
  const regex = /\b([nptc]-[a-z0-9]{6})\b/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    ids.add(match[1]);
  }

  return ids;
}

/**
 * Extract referenced IDs from a context document.
 * Looks in Cross-References table.
 */
function parseContextCrossRefs(content) {
  const ids = new Set();

  const regex = /\b([nptc]-[a-z0-9]{6})\b/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    ids.add(match[1]);
  }

  return ids;
}

/**
 * Scan any document content for references to other document IDs.
 * Excludes the document's own ID.
 */
function scanForDocIds(content, ownId) {
  const ids = new Set();
  const regex = /\b([nptc]-[a-z0-9]{6})\b/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    if (match[1] !== ownId) {
      ids.add(match[1]);
    }
  }
  return ids;
}

/**
 * Extract a document ID with a specific prefix from content.
 */
function extractDocId(content, prefix) {
  const regex = new RegExp(`\\b(${prefix.replace('-', '\\-')}[a-z0-9]{6})\\b`);
  const match = content.match(regex);
  return match ? match[1] : null;
}

/**
 * Extract any document ID from content (first one found in the header block).
 * Tries **ID:** format first, then falls back to generic regex scoped to first 500 chars.
 */
function extractAnyDocId(content) {
  // Try standard **ID:** header format first
  const match = content.match(/\*\*ID:\*\*\s*([nptc]-[a-z0-9]{6})/);
  if (match) return match[1];

  // Fallback: find first doc ID in the first 500 chars (header area)
  const header = content.slice(0, 500);
  const fallback = header.match(/\b([nptc]-[a-z0-9]{6})\b/);
  return fallback ? fallback[1] : null;
}

// ── Graph helpers ───────────────────────────────────────────────────────

function addManifestEntries(graph, rawContent, sectionHeader, type) {
  const rows = parseMarkdown.parseTableRows(rawContent, sectionHeader);
  for (const cells of rows) {
    if (cells.length < 2 || cells[0] === '-') continue;
    const id = cells[0].trim();
    if (!id.match(/^[nptc]-[a-z0-9]{6}$/)) continue;

    if (!graph.has(id)) {
      graph.set(id, {
        type,
        name: cells[1].trim(),
        references: new Set(),
        referencedBy: new Set(),
      });
    }
  }
}

function addEdge(graph, fromId, toId) {
  // Ensure both nodes exist
  if (!graph.has(fromId)) {
    graph.set(fromId, { type: 'unknown', name: fromId, references: new Set(), referencedBy: new Set() });
  }
  if (!graph.has(toId)) {
    graph.set(toId, { type: 'unknown', name: toId, references: new Set(), referencedBy: new Set() });
  }

  graph.get(fromId).references.add(toId);
  graph.get(toId).referencedBy.add(fromId);
}

/**
 * Filter cascade results by document type.
 *
 * @param {Array} cascadeResults - Results from findCascade
 * @param {string} docType - Document type to filter by (e.g. 'process', 'nugget', 'context', 'tool')
 * @returns {Array} - Filtered results
 */
function filterByType(cascadeResults, docType) {
  return cascadeResults.filter(r => r.type === docType);
}

/**
 * Load cached document graph or build and cache a fresh one.
 * Cache lives at .lasso/.state/doc-graph.json and is invalidated
 * when MANIFEST.md mtime changes.
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 * @returns {Map} - Same structure as buildDocGraph()
 */
function loadOrBuildDocGraph(lassoDir) {
  const cachePath = path.join(lassoDir, '.state', 'doc-graph.json');
  const manifestPath = path.join(lassoDir, 'MANIFEST.md');

  // Get current MANIFEST mtime
  let manifestMtime = null;
  try {
    manifestMtime = fs.statSync(manifestPath).mtimeMs;
  } catch (_) {
    // No MANIFEST — fall through to build
  }

  // Try loading cache
  if (manifestMtime !== null) {
    try {
      const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      if (cached.manifestMtime === manifestMtime && cached.graph) {
        // Deserialize: convert arrays back to Sets
        const graph = new Map();
        for (const [id, node] of Object.entries(cached.graph)) {
          graph.set(id, {
            type: node.type,
            name: node.name,
            references: new Set(node.references || []),
            referencedBy: new Set(node.referencedBy || []),
          });
        }
        return graph;
      }
    } catch (_) {
      // Cache miss or corrupt — rebuild
    }
  }

  // Build fresh graph
  const graph = buildDocGraph(lassoDir);

  // Serialize and write cache
  if (manifestMtime !== null && graph.size > 0) {
    try {
      const serialized = {};
      for (const [id, node] of graph) {
        serialized[id] = {
          type: node.type,
          name: node.name,
          references: [...node.references],
          referencedBy: [...node.referencedBy],
        };
      }
      const stateDir = path.join(lassoDir, '.state');
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(cachePath, JSON.stringify({
        manifestMtime,
        graph: serialized,
        cachedAt: new Date().toISOString(),
      }, null, 2) + '\n', 'utf8');
    } catch (_) {
      // Non-fatal — graph still works in memory
    }
  }

  return graph;
}

/**
 * Assess whether a cascade impact actually requires updating.
 *
 * Reads the downstream doc and classifies references to changed nuggets:
 * - "none": no actual references to changed nuggets in content
 * - "trivial": references only in metadata sections (tables, cross-ref lists)
 * - "substantive": references in prose/behavioral description sections
 *
 * @param {string} lassoDir
 * @param {{ id: string, type: string }} impact - Cascade impact entry
 * @param {Map<string, object>} staleNuggets - Map of stale nugget IDs
 * @returns {{ severity: 'none'|'trivial'|'substantive' }}
 */
function assessCascadeImpact(lassoDir, impact, staleNuggets) {
  const typeDir = { process: 'processes', tool: 'tools', context: 'contexts', nugget: 'nuggets' }[impact.type];
  if (!typeDir) return { severity: 'none' };

  const docPath = path.join(lassoDir, typeDir, impact.id + '.md');
  let content;
  try {
    content = fs.readFileSync(docPath, 'utf8');
  } catch (_) {
    return { severity: 'none' };
  }

  const staleIds = [...staleNuggets.keys()];
  const referencedIds = staleIds.filter(id => content.includes(id));
  if (referencedIds.length === 0) return { severity: 'none' };

  // Split content into metadata vs prose sections
  // Metadata sections: tables (lines with |), frontmatter (lines starting with **Key:**),
  // and known structural sections
  const lines = content.split('\n');
  let inTable = false;
  let inMetadataSection = false;
  let hasProseReference = false;
  const metadataSectionHeaders = /^##\s+(Cross-References|Components|Related Documents|Metadata|Document Info)/i;

  for (const line of lines) {
    const trimmed = line.trim();

    // Track section headers
    if (trimmed.startsWith('## ')) {
      inMetadataSection = metadataSectionHeaders.test(trimmed);
      inTable = false;
      continue;
    }

    // Track table boundaries
    if (trimmed.startsWith('|')) {
      inTable = true;
    } else if (inTable && !trimmed.startsWith('|') && trimmed.length > 0) {
      inTable = false;
    }

    // Check if this line references any stale nugget IDs
    const lineHasRef = referencedIds.some(id => line.includes(id));
    if (!lineHasRef) continue;

    // Metadata lines: tables, frontmatter-style (**Key:** value), or metadata sections
    const isMetadataLine = inTable || inMetadataSection ||
      /^\*\*[^*]+:\*\*/.test(trimmed) || trimmed.startsWith('> ');

    if (!isMetadataLine) {
      hasProseReference = true;
      break;
    }
  }

  return { severity: hasProseReference ? 'substantive' : 'trivial' };
}

module.exports = {
  buildDocGraph,
  loadOrBuildDocGraph,
  findCascade,
  filterByType,
  assessCascadeImpact,
};
