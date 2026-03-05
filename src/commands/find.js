'use strict';

const fs = require('fs');
const path = require('path');
const logger = require('../util/logger');
const parseMarkdown = require('../sync/parse-markdown');
const refsJson = require('../sync/refs-json');
const cascade = require('../sync/cascade');
const { ensureManifest } = require('../sync/manifest-rebuild');
const { isNoSync } = require('../util/config');

// ── Staleness helpers ─────────────────────────────────────────────────────

/**
 * Load update-queue.json and return a Map<docId, { direction, changedFiles }>
 * for non-resolved items (pending, grouped, in-progress).
 * Returns empty map in no sync mode.
 */
function loadStalenessMap(lassoDir) {
  if (isNoSync(lassoDir)) return new Map();
  const queuePath = path.join(lassoDir, '.state', 'update-queue.json');
  try {
    const data = JSON.parse(fs.readFileSync(queuePath, 'utf8'));
    const map = new Map();
    for (const item of (data.items || [])) {
      if (item.status === 'resolved' || item.status === 'skipped') continue;
      map.set(item.docId, {
        direction: item.direction,
        changedFiles: item.changedFiles || [],
      });
    }
    return map;
  } catch (_) {
    return new Map();
  }
}

/**
 * Format a short staleness tag for CLI display.
 */
function formatStaleTag(staleInfo) {
  switch (staleInfo.direction) {
    case 'code-leads': return '[STALE: code changed]';
    case 'doc-leads': return '[STALE: doc edited]';
    case 'both': return '[STALE: both diverged]';
    default: return '[STALE]';
  }
}

/**
 * lasso find -- Search for relevant documents.
 *
 * Modes:
 *   lasso find <query>           Search by keyword or text
 *   lasso find --file <path>     Find docs covering a file
 *   lasso find --related <id>    Find related documents
 */

function run(lassoDir, args) {
  if (!lassoDir) {
    logger.error('No .lasso/ directory found. Run "lasso init" first.');
    process.exit(2);
  }

  const filePath = extractFlag(args, '--file');
  const relatedId = extractFlag(args, '--related');
  const docId = extractFlag(args, '--doc');
  const sectionName = extractFlag(args, '--section');
  const sectionsFlag = args.includes('--sections');
  const jsonFlag = args.includes('--json');

  if (docId) {
    if (sectionsFlag) {
      listSections(lassoDir, docId, jsonFlag);
    } else if (sectionName) {
      findDocSection(lassoDir, docId, sectionName, jsonFlag);
    } else {
      // --doc without --section or --sections: list sections
      listSections(lassoDir, docId, jsonFlag);
    }
  } else if (filePath) {
    if (isNoSync(lassoDir)) {
      if (jsonFlag) {
        console.log(JSON.stringify({ results: [], message: 'File coverage is not available in no sync mode. Use "lasso find <query>" to search by keyword.' }));
      } else {
        logger.info('File coverage is not available in no sync mode.');
        logger.info('Use "lasso find <query>" to search by keyword.');
      }
      return;
    }
    findByFile(lassoDir, filePath, jsonFlag);
  } else if (relatedId) {
    findRelated(lassoDir, relatedId, jsonFlag);
  } else {
    // Everything else is a text query
    const query = args.filter(a => !a.startsWith('--') || a === '--json').filter(a => a !== '--json').join(' ');
    if (!query) {
      logger.error('Usage: lasso find <query> | --file <path> | --related <id> | --doc <id> [--section <name>]');
      process.exit(1);
    }
    findByQuery(lassoDir, query, jsonFlag);
  }
}

// ── Search by keyword/text ──────────────────────────────────────────────

/**
 * Run keyword/text search. Returns JSON-serializable results (no I/O).
 * @returns {{ results: Array<{ id, type, name, keywords, summary, score }>, error?: string }}
 */
function findByQueryResults(lassoDir, query) {
  ensureManifest(lassoDir);
  const manifest = parseMarkdown.parseManifest(lassoDir);
  if (!manifest) {
    return { results: [], error: 'Cannot read MANIFEST.md' };
  }

  const queryLower = query.toLowerCase();
  const keywords = queryLower.split(/\s+/).filter(w => w.length > 1);
  const results = [];
  const seenIds = new Set();

  const docLists = [
    { docs: manifest.nuggets, type: 'nugget' },
    { docs: manifest.processes, type: 'process' },
    { docs: manifest.tools, type: 'tool' },
    { docs: manifest.contexts, type: 'context' },
  ];

  for (const { docs, type } of docLists) {
    for (const doc of docs) {
      if (!doc.id || !doc.id.match(/^[nptc]-[a-z0-9]{6}$/)) continue;

      const name = (doc.name || '').toLowerCase();
      const kws = (doc.keywords || '').toLowerCase();
      const summary = (doc.summary || '').toLowerCase();
      const text = `${name} ${kws} ${summary} ${doc.id}`;

      const score = keywords.reduce((s, k) => s + (text.includes(k) ? 1 : 0), 0);
      if (score > 0) {
        seenIds.add(doc.id);
        results.push({
          id: doc.id,
          type,
          name: doc.name || doc.id,
          keywords: doc.keywords || '',
          summary: doc.summary || '',
          score,
        });
      }
    }
  }

  if (manifest.topicMap) {
    for (const [topicName, docIds] of Object.entries(manifest.topicMap)) {
      const topicLower = topicName.toLowerCase();
      if (keywords.some(k => topicLower.includes(k))) {
        for (const id of docIds) {
          if (!seenIds.has(id)) {
            seenIds.add(id);
            results.push({ id, type: 'topic', name: id, keywords: topicName, summary: '', score: 1 });
          } else {
            const existing = results.find(r => r.id === id);
            if (existing) existing.score += 1;
          }
        }
      }
    }
  }

  if (manifest.keywordIndex) {
    for (const [kw, docIds] of Object.entries(manifest.keywordIndex)) {
      const kwLower = kw.toLowerCase();
      if (keywords.some(k => kwLower.includes(k))) {
        for (const id of docIds) {
          if (!seenIds.has(id)) {
            seenIds.add(id);
            results.push({ id, type: 'indexed', name: id, keywords: kw, summary: '', score: 1 });
          }
        }
      }
    }
  }

  if (manifest.categoryIndex) {
    for (const [cat, docIds] of Object.entries(manifest.categoryIndex)) {
      const catLower = cat.toLowerCase();
      if (keywords.some(k => catLower.includes(k))) {
        for (const id of docIds) {
          if (!seenIds.has(id)) {
            seenIds.add(id);
            results.push({ id, type: 'categorized', name: id, keywords: cat, summary: '', score: 1 });
          } else {
            const existing = results.find(r => r.id === id);
            if (existing) existing.score += 1;
          }
        }
      }
    }
  }

  results.sort((a, b) => b.score - a.score);
  return { results };
}

function findByQuery(lassoDir, query, json) {
  const data = findByQueryResults(lassoDir, query);
  if (data.error) {
    if (json) { console.log(JSON.stringify({ error: data.error }, null, 2)); return; }
    logger.error(data.error);
    process.exit(2);
  }
  const { results } = data;
  const stalenessMap = loadStalenessMap(lassoDir);

  if (json) {
    // Annotate results with staleness info
    const annotated = results.map(r => {
      const staleInfo = stalenessMap.get(r.id);
      return staleInfo ? { ...r, stale: { direction: staleInfo.direction, changedFiles: staleInfo.changedFiles } } : r;
    });
    console.log(JSON.stringify({ results: annotated }, null, 2));
    return;
  }

  if (results.length === 0) {
    logger.info(`No documents match "${query}".`);
    return;
  }

  logger.info(`Found ${results.length} document(s) matching "${query}":`);
  console.log('');
  for (const r of results) {
    const staleInfo = stalenessMap.get(r.id);
    const staleTag = staleInfo ? ` ${formatStaleTag(staleInfo)}` : '';
    console.log(`  ${r.id} [${r.type}] ${r.name}${staleTag}`);
    if (r.summary) console.log(`    ${r.summary}`);
    if (r.keywords) console.log(`    keywords: ${r.keywords}`);
  }
  console.log('');
}

// ── Search by file ──────────────────────────────────────────────────────

/**
 * Find docs covering a file. Returns JSON-serializable results.
 * @returns {{ results: Array<{ id, files: string[] }>, partialMatch?: boolean }}
 */
function findByFileResults(lassoDir, filePath) {
  const refsData = refsJson.load(lassoDir);
  const nuggetIds = refsJson.getNuggetsForFile(refsData, filePath);

  if (nuggetIds.length > 0) {
    return {
      results: nuggetIds.map(id => ({
        id,
        files: refsJson.getFilesForNugget(refsData, id),
      })),
    };
  }

  const allFiles = Object.keys(refsData.byFile || {});
  const matches = allFiles.filter(f => f.includes(filePath) || filePath.includes(f));

  if (matches.length === 0) {
    return { results: [] };
  }

  const allNuggets = new Set();
  for (const f of matches) {
    for (const id of refsJson.getNuggetsForFile(refsData, f)) {
      allNuggets.add(id);
    }
  }

  return {
    results: [...allNuggets].map(id => ({
      id,
      files: refsJson.getFilesForNugget(refsData, id),
    })),
    partialMatch: true,
  };
}

function findByFile(lassoDir, filePath, json) {
  const data = findByFileResults(lassoDir, filePath);
  const stalenessMap = loadStalenessMap(lassoDir);

  if (json) {
    // Annotate results with staleness info
    const annotated = {
      ...data,
      results: data.results.map(r => {
        const staleInfo = stalenessMap.get(r.id);
        return staleInfo ? { ...r, stale: { direction: staleInfo.direction, changedFiles: staleInfo.changedFiles } } : r;
      }),
    };
    console.log(JSON.stringify(annotated, null, 2));
    return;
  }

  const { results, partialMatch } = data;

  if (results.length === 0) {
    logger.info(`No documents cover file: ${filePath}`);
    return;
  }

  logger.info(partialMatch
    ? `Documents covering "${filePath}" (partial match):`
    : `Documents covering "${filePath}":`);
  console.log('');
  for (const r of results) {
    const staleInfo = stalenessMap.get(r.id);
    const staleTag = staleInfo ? ` ${formatStaleTag(staleInfo)}` : '';
    console.log(`  ${r.id}${staleTag}: ${r.files.join(', ')}`);
  }
  console.log('');
}

// ── Search by related ───────────────────────────────────────────────────

/**
 * Find related documents by cross-reference graph. Returns JSON-serializable results.
 * @returns {{ docId, name, type, references: Array<{ id, type, name }>, referencedBy: Array<...>, extended: Array<{ id, type, name, path: string[] }> } | { error: string }}
 */
function findRelatedResults(lassoDir, docId) {
  const docGraph = cascade.loadOrBuildDocGraph(lassoDir);
  const node = docGraph.get(docId);

  if (!node) {
    return { error: 'not found' };
  }

  const related = cascade.findCascade(docGraph, [docId], 2);

  const references = [...node.references].map(refId => {
    const refNode = docGraph.get(refId);
    return { id: refId, type: refNode ? refNode.type : 'unknown', name: refNode ? refNode.name : refId };
  });

  const referencedBy = [...node.referencedBy].map(refId => {
    const refNode = docGraph.get(refId);
    return { id: refId, type: refNode ? refNode.type : 'unknown', name: refNode ? refNode.name : refId };
  });

  const extended = related.map(r => ({
    id: r.id,
    type: r.type,
    name: r.name,
    path: r.path,
  }));

  return {
    docId,
    name: node.name,
    type: node.type,
    references,
    referencedBy,
    extended,
  };
}

function findRelated(lassoDir, docId, json) {
  const data = findRelatedResults(lassoDir, docId);

  if (json) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (data.error) {
    logger.info(`Document ${docId} not found in the document graph.`);
    return;
  }

  logger.info(`Related documents for ${data.docId} (${data.name}):`);
  console.log('');

  if (data.references.length > 0) {
    console.log('  References (this doc uses):');
    for (const r of data.references) {
      console.log(`    ${r.id} [${r.type}] ${r.name}`);
    }
  }

  if (data.referencedBy.length > 0) {
    console.log('  Referenced by (uses this doc):');
    for (const r of data.referencedBy) {
      console.log(`    ${r.id} [${r.type}] ${r.name}`);
    }
  }

  if (data.extended.length > 0) {
    console.log('  Extended graph (depth 2):');
    for (const r of data.extended) {
      console.log(`    ${r.id} [${r.type}] ${r.name} (${r.path.join(' -> ')})`);
    }
  }

  if (data.references.length === 0 && data.referencedBy.length === 0 && data.extended.length === 0) {
    console.log('  No related documents found.');
  }

  console.log('');
}

// ── Section-level reads ─────────────────────────────────────────────

/**
 * List available ## sections in a document.
 * @returns {{ docId: string, sections: string[] } | { error: string }}
 */
function listDocSectionsResults(lassoDir, docId) {
  const docPath = findDocPath(lassoDir, docId);
  if (!docPath) return { error: `Document ${docId} not found` };

  let content;
  try {
    content = fs.readFileSync(docPath, 'utf8');
  } catch (_) {
    return { error: `Cannot read ${docId}` };
  }

  const sections = [];
  const regex = /^## (.+)$/gm;
  let match;
  while ((match = regex.exec(content)) !== null) {
    sections.push(match[1].trim());
  }

  return { docId, sections };
}

function listSections(lassoDir, docId, json) {
  const data = listDocSectionsResults(lassoDir, docId);
  if (json) { console.log(JSON.stringify(data, null, 2)); return; }
  if (data.error) { logger.error(data.error); process.exit(2); }

  if (data.sections.length === 0) {
    logger.info(`No ## sections found in ${docId}.`);
    return;
  }

  logger.info(`Sections in ${docId}:`);
  console.log('');
  for (const s of data.sections) {
    console.log(`  ## ${s}`);
  }
  console.log('');
}

/**
 * Extract a specific ## section from a document.
 * @returns {{ docId: string, section: string, content: string } | { error: string }}
 */
function findDocSectionResults(lassoDir, docId, sectionName) {
  const docPath = findDocPath(lassoDir, docId);
  if (!docPath) return { error: `Document ${docId} not found` };

  let content;
  try {
    content = fs.readFileSync(docPath, 'utf8');
  } catch (_) {
    return { error: `Cannot read ${docId}` };
  }

  const sectionLower = sectionName.toLowerCase();
  const lines = content.split('\n');
  let capturing = false;
  let captured = [];
  let matchedHeader = null;

  for (const line of lines) {
    if (/^## /.test(line)) {
      if (capturing) break; // next section — stop
      if (line.replace(/^## /, '').trim().toLowerCase() === sectionLower) {
        capturing = true;
        matchedHeader = line.replace(/^## /, '').trim();
      }
    } else if (capturing) {
      captured.push(line);
    }
  }

  if (!matchedHeader) {
    return { error: `Section "${sectionName}" not found in ${docId}` };
  }

  // Trim leading/trailing blank lines
  while (captured.length > 0 && captured[0].trim() === '') captured.shift();
  while (captured.length > 0 && captured[captured.length - 1].trim() === '') captured.pop();

  return { docId, section: matchedHeader, content: captured.join('\n') };
}

function findDocSection(lassoDir, docId, sectionName, json) {
  const data = findDocSectionResults(lassoDir, docId, sectionName);
  if (json) { console.log(JSON.stringify(data, null, 2)); return; }
  if (data.error) { logger.error(data.error); process.exit(2); }

  logger.info(`${data.docId} ## ${data.section}:`);
  console.log('');
  console.log(data.content);
  console.log('');
}

/**
 * Find doc path by ID (checks all subdirectories).
 */
function findDocPath(lassoDir, docId) {
  for (const sub of ['nuggets', 'processes', 'tools', 'contexts']) {
    const p = path.join(lassoDir, sub, `${docId}.md`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

// ── Helpers ─────────────────────────────────────────────────────────────

function extractFlag(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx >= args.length - 1) return null;
  return args[idx + 1];
}

module.exports = {
  run,
  findByQueryResults,
  findByFileResults,
  findRelatedResults,
  findDocSectionResults,
  listDocSectionsResults,
};
