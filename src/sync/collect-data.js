'use strict';

const fs = require('fs');
const path = require('path');
const diffExtract = require('./diff-extract');
const parseMarkdown = require('./parse-markdown');
const assertionsJson = require('./assertions-json');
const cascade = require('./cascade');

/** Minimum text similarity (Jaccard) to treat as same-rule or similar description. */
const SIMILARITY_THRESHOLD = 0.35;
/** Minimum number of shared significant tokens (avoids single-word matches). */
const MIN_SHARED_TOKENS = 2;
/** Minimum phrase length (chars) when extracting from process/tool/context docs. */
const MIN_PHRASE_LENGTH = 10;
/** Max phrases per doc for full-doc check (performance cap). */
const MAX_PHRASES_PER_DOC = 200;

const STOPWORDS = new Set(['the', 'and', 'for', 'with', 'are', 'is', 'to', 'from', 'that', 'this']);

/**
 * Normalize and tokenize text for similarity: lowercase, alphanumeric tokens length >= 3, no stopwords.
 * @param {string} text
 * @returns {Set<string>}
 */
function tokenizeForSimilarity(text) {
  if (!text || typeof text !== 'string') return new Set();
  const normalized = text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const tokens = normalized.split(/\s+/).filter(t => t.length >= 3 && !STOPWORDS.has(t));
  return new Set(tokens);
}

/**
 * Jaccard similarity and minimum shared-token check. Returns a number in [0, 1].
 * Requires at least MIN_SHARED_TOKENS shared tokens to return non-zero.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function textSimilarity(a, b) {
  const setA = tokenizeForSimilarity(a);
  const setB = tokenizeForSimilarity(b);
  if (setA.size === 0 && setB.size === 0) return 0;
  const intersection = [...setA].filter(t => setB.has(t));
  if (intersection.length < MIN_SHARED_TOKENS) return 0;
  const union = new Set([...setA, ...setB]);
  return union.size === 0 ? 0 : intersection.length / union.size;
}

/**
 * Extract list-item and numbered-line phrases from markdown content for full-doc similarity check.
 * @param {string} content
 * @param {string} docId
 * @param {string} docName
 * @param {string} type
 * @returns {Array<{ docId, docName, type, phrase, section }>}
 */
function extractPhrasesFromDoc(content, docId, docName, type) {
  const phrases = [];
  const lines = content.split('\n');
  let currentSection = '';
  let count = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^#{1,6}\s+/.test(trimmed)) {
      currentSection = trimmed.replace(/^#+\s*/, '').trim();
      continue;
    }
    let phrase = null;
    if (/^\s*[-*]\s+/.test(line)) {
      phrase = line.replace(/^\s*[-*]\s+/, '').trim();
    } else if (/^\s*\d+\.\s+/.test(line)) {
      phrase = line.replace(/^\s*\d+\.\s+/, '').trim();
    }
    if (phrase && phrase.length >= MIN_PHRASE_LENGTH && count < MAX_PHRASES_PER_DOC) {
      phrases.push({ docId, docName, type, phrase, section: currentSection || undefined });
      count++;
    }
  }
  return phrases;
}

/**
 * Deterministic data collection for sync --collect mode.
 * No LLM dependency — used by Claude Code native analysis.
 */

/**
 * Collect nugget data (content + diffs) for a stale nugget without making LLM calls.
 * Used by `lasso sync --collect` to prepare data for Claude Code native analysis.
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 * @param {Object} stale - { nuggetId, nuggetName, changedFiles }
 * @param {Object} gitContext - From git-ops.detectGitContext
 * @param {Object} refsData - The refs.json data
 * @param {Object} opts - { preSyncCommit }
 * @returns {Object} - { nuggetId, nuggetName, nuggetContent, changedFiles, diffs }
 */
function collectNuggetData(lassoDir, stale, gitContext, refsData, opts = {}) {
  const projectRoot = path.dirname(lassoDir);

  // Find and read nugget file
  const nuggetFiles = parseMarkdown.discoverNuggetFiles(lassoDir);
  const nuggetFile = nuggetFiles.find(f => {
    const parsed = parseMarkdown.parseNugget(f);
    return parsed && parsed.id === stale.nuggetId;
  });

  if (!nuggetFile) {
    return {
      nuggetId: stale.nuggetId,
      nuggetName: stale.nuggetName,
      nuggetContent: null,
      changedFiles: stale.changedFiles,
      diffs: {},
    };
  }

  const nuggetContent = fs.readFileSync(nuggetFile, 'utf8');

  // Collect diffs for each changed file
  const lastSyncCommit = opts.preSyncCommit || refsData.lastSyncCommit;
  const diffs = {};
  const maxDiffLength = 6000;

  for (const changedFile of stale.changedFiles) {
    const resolved = diffExtract.resolveFileRepo(changedFile, gitContext);
    if (resolved) {
      const diff = diffExtract.getFileDiff(resolved.repoDir, lastSyncCommit, resolved.relPath);
      if (diff) {
        diffs[changedFile] = diff.length > maxDiffLength
          ? diff.slice(0, maxDiffLength) + '\n... (truncated)'
          : diff;
      }
    }
  }

  return {
    nuggetId: stale.nuggetId,
    nuggetName: stale.nuggetName,
    nuggetContent,
    changedFiles: stale.changedFiles,
    diffs,
  };
}

/**
 * Collect process data (content + metadata) for a cascade process impact.
 * Used by `lasso sync --collect` to prepare data for Claude Code native analysis.
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 * @param {Object} processImpact - Cascade impact entry: { id, name, path, ... }
 * @param {Array<string>} staleNuggetIds - IDs of nuggets that are stale
 * @returns {Object} - { processId, processName, processContent, triggeringNuggets, cascadePath }
 */
function collectProcessData(lassoDir, processImpact, staleNuggetIds) {
  const processFiles = parseMarkdown.discoverProcessFiles(lassoDir);
  const processFile = processFiles.find(f => {
    const parsed = parseMarkdown.parseProcess(f);
    return parsed && parsed.id === processImpact.id;
  });

  if (!processFile) {
    return {
      processId: processImpact.id,
      processName: processImpact.name,
      processContent: null,
      triggeringNuggets: staleNuggetIds,
      cascadePath: processImpact.path,
    };
  }

  const processContent = fs.readFileSync(processFile, 'utf8');

  // Triggering nuggets = those in the cascade path + stale nuggets referenced in process content
  const pathNuggetIds = processImpact.path.filter(id => id.startsWith('n-'));
  const contentRefs = staleNuggetIds.filter(id => processContent.includes(id));
  const triggeringNuggets = [...new Set([...pathNuggetIds, ...contentRefs])];

  return {
    processId: processImpact.id,
    processName: processImpact.name,
    processContent,
    triggeringNuggets,
    cascadePath: processImpact.path,
  };
}

/**
 * Collect tool data (content + metadata) for a cascade tool impact.
 * Used by `lasso sync --collect` to prepare data for Claude Code native analysis.
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 * @param {Object} toolImpact - Cascade impact entry: { id, name, path, ... }
 * @param {Array<string>} staleNuggetIds - IDs of nuggets that are stale
 * @returns {Object} - { toolId, toolName, toolContent, triggeringNuggets, cascadePath }
 */
function collectToolData(lassoDir, toolImpact, staleNuggetIds) {
  const allFiles = parseMarkdown.discoverAllDocFiles(lassoDir);
  const toolFiles = allFiles.tools || [];
  const toolFile = toolFiles.find(f => {
    const parsed = parseMarkdown.parseDocument(f, 'tool');
    return parsed && parsed.id === toolImpact.id;
  });

  if (!toolFile) {
    return {
      toolId: toolImpact.id,
      toolName: toolImpact.name,
      toolContent: null,
      triggeringNuggets: staleNuggetIds,
      cascadePath: toolImpact.path,
    };
  }

  const toolContent = fs.readFileSync(toolFile, 'utf8');

  const pathNuggetIds = toolImpact.path.filter(id => id.startsWith('n-'));
  const contentRefs = staleNuggetIds.filter(id => toolContent.includes(id));
  const triggeringNuggets = [...new Set([...pathNuggetIds, ...contentRefs])];

  return {
    toolId: toolImpact.id,
    toolName: toolImpact.name,
    toolContent,
    triggeringNuggets,
    cascadePath: toolImpact.path,
  };
}

/**
 * Collect context data (content + metadata) for a cascade context impact.
 * Used by `lasso sync --collect` to prepare data for Claude Code native analysis.
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 * @param {Object} contextImpact - Cascade impact entry: { id, name, path, ... }
 * @param {Array<string>} staleNuggetIds - IDs of nuggets that are stale
 * @returns {Object} - { contextId, contextName, contextContent, triggeringNuggets, cascadePath }
 */
function collectContextData(lassoDir, contextImpact, staleNuggetIds) {
  const allFiles = parseMarkdown.discoverAllDocFiles(lassoDir);
  const contextFiles = allFiles.contexts || [];
  const contextFile = contextFiles.find(f => {
    const parsed = parseMarkdown.parseDocument(f, 'context');
    return parsed && parsed.id === contextImpact.id;
  });

  if (!contextFile) {
    return {
      contextId: contextImpact.id,
      contextName: contextImpact.name,
      contextContent: null,
      triggeringNuggets: staleNuggetIds,
      cascadePath: contextImpact.path,
    };
  }

  const contextContent = fs.readFileSync(contextFile, 'utf8');

  const pathNuggetIds = contextImpact.path.filter(id => id.startsWith('n-'));
  const contentRefs = staleNuggetIds.filter(id => contextContent.includes(id));
  const triggeringNuggets = [...new Set([...pathNuggetIds, ...contentRefs])];

  return {
    contextId: contextImpact.id,
    contextName: contextImpact.name,
    contextContent,
    triggeringNuggets,
    cascadePath: contextImpact.path,
  };
}

/**
 * Find assertions in other nuggets that document the same code (same codeRef.file),
 * same-rule (text-similar assertions across all nuggets), docs that reference the edited doc,
 * and similar descriptions in process/tool/context prose. Used for cross-doc consistency.
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 * @param {string} docId - Edited document ID
 * @param {Object} assertionsData - Loaded assertions.json data
 * @param {Array<{ id, codeRef, text }>} docAssertions - Assertions for this doc
 * @param {Array<string>|null} affectedAssertionIds - IDs of assertions touched by the diff, or null = treat all as affected
 * @returns {{ relatedAssertions: Array<{ docId, assertionId, text, codeRef, matchType? }>, referencingDocs: Array<...>, similarDescriptions: Array<{ docId, docName, type, excerpt, section? }> }}
 */
function findRelatedAssertionsAndDocs(lassoDir, docId, assertionsData, docAssertions, affectedAssertionIds) {
  const relatedAssertions = [];
  const seenAssertionIds = new Set();

  const idsToConsider = (docAssertions && docAssertions.length > 0) && (affectedAssertionIds === null || (affectedAssertionIds && affectedAssertionIds.length > 0))
    ? (affectedAssertionIds && affectedAssertionIds.length > 0 ? affectedAssertionIds : docAssertions.map(a => a.id))
    : [];

  const affectedTexts = [];
  if (docId.startsWith('n-') && docAssertions && docAssertions.length > 0) {
    for (const aId of idsToConsider) {
      const assertion = docAssertions.find(a => a.id === aId) || assertionsData.assertions[aId];
      if (assertion && assertion.text) {
        affectedTexts.push(assertion.text);
      }
    }
  }

  if (docId.startsWith('n-') && docAssertions && docAssertions.length > 0) {
    const filesUsed = new Set();
    for (const aId of idsToConsider) {
      const assertion = docAssertions.find(a => a.id === aId) || assertionsData.assertions[aId];
      if (assertion && assertion.codeRef && assertion.codeRef.file) {
        filesUsed.add(assertion.codeRef.file);
      }
    }
    for (const filePath of filesUsed) {
      const others = assertionsJson.getAssertionsForFileExcludingDoc(assertionsData, filePath, docId);
      for (const a of others) {
        if (seenAssertionIds.has(a.id)) continue;
        seenAssertionIds.add(a.id);
        relatedAssertions.push({
          docId: a.docId,
          assertionId: a.id,
          text: a.text,
          codeRef: a.codeRef,
          matchType: 'same-file',
        });
      }
    }
  }

  // Same-rule: compare affected assertion texts to all other assertions (any nugget)
  if (affectedTexts.length > 0 && assertionsData.assertions) {
    for (const [aId, assertion] of Object.entries(assertionsData.assertions)) {
      if (assertion.docId === docId || !assertion.text) continue;
      if (seenAssertionIds.has(aId)) continue;
      for (const affectedText of affectedTexts) {
        if (textSimilarity(affectedText, assertion.text) >= SIMILARITY_THRESHOLD) {
          seenAssertionIds.add(aId);
          relatedAssertions.push({
            docId: assertion.docId,
            assertionId: aId,
            text: assertion.text,
            codeRef: assertion.codeRef,
            matchType: 'same-rule',
          });
          break;
        }
      }
    }
  }

  const referencingDocs = [];
  try {
    const graph = cascade.loadOrBuildDocGraph(lassoDir);
    const node = graph.get(docId);
    if (node && node.referencedBy && node.referencedBy.size > 0) {
      for (const refId of node.referencedBy) {
        const refNode = graph.get(refId);
        referencingDocs.push({
          docId: refId,
          docName: refNode ? refNode.name : refId,
          type: refNode ? refNode.type : 'unknown',
        });
      }
    }
  } catch (_) {}

  // Full document checking: extract phrases from process/tool/context docs and compare to affected texts
  const similarDescriptions = [];
  const seenDescriptionKey = new Set();

  if (affectedTexts.length > 0) {
    const allDocs = parseMarkdown.discoverAllDocFiles(lassoDir);
    const processFiles = parseMarkdown.discoverProcessFiles(lassoDir);
    const docFiles = [
      ...processFiles.map(f => ({ filePath: f, type: 'process' })),
      ...(allDocs.tools || []).map(f => ({ filePath: f, type: 'tool' })),
      ...(allDocs.contexts || []).map(f => ({ filePath: f, type: 'context' })),
    ];

    for (const { filePath, type } of docFiles) {
      try {
        const content = fs.readFileSync(filePath, 'utf8');
        const parsed = type === 'process' ? parseMarkdown.parseProcess(filePath) : parseMarkdown.parseDocument(filePath, type);
        const docIdOther = parsed && parsed.id ? parsed.id : null;
        const docNameOther = parsed && parsed.name ? parsed.name : path.basename(filePath, '.md');
        if (!docIdOther || docIdOther === docId) continue;

        const phrases = extractPhrasesFromDoc(content, docIdOther, docNameOther, type);
        for (const { phrase, section } of phrases) {
          for (const affectedText of affectedTexts) {
            if (textSimilarity(affectedText, phrase) < SIMILARITY_THRESHOLD) continue;
            const key = `${docIdOther}:${phrase.slice(0, 80)}`;
            if (seenDescriptionKey.has(key)) continue;
            seenDescriptionKey.add(key);
            similarDescriptions.push({
              docId: docIdOther,
              docName: docNameOther,
              type,
              excerpt: phrase,
              section,
            });
            break;
          }
        }
      } catch (_) {}
    }
  }

  return { relatedAssertions, referencingDocs, similarDescriptions };
}

/**
 * Collect doc-leads data for a manually edited document.
 * Used by `lasso update --json` to prepare data for slash command consumption.
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 * @param {Object} item - { docId, docName, docDiff, changedFiles }
 * @param {Object} refsData - The refs.json data
 * @returns {Object} - { docId, docName, docContent, docDiff, referencedFiles, referencedCode, relatedAssertions, referencingDocs }
 */
function collectDocLeadsData(lassoDir, item, refsData) {
  const projectRoot = path.dirname(lassoDir);

  // Find and read the document file
  const docId = item.docId;
  const prefix = docId.split('-')[0];
  const typeDir = { n: 'nuggets', p: 'processes', t: 'tools', c: 'contexts' }[prefix];

  let docContent = null;
  if (typeDir) {
    const dir = path.join(lassoDir, typeDir);
    if (fs.existsSync(dir)) {
      const files = fs.readdirSync(dir).filter(f => f.endsWith('.md'));
      for (const f of files) {
        const filePath = path.join(dir, f);
        const content = fs.readFileSync(filePath, 'utf8');
        // Check if this file contains the target doc ID
        if (content.includes(docId)) {
          docContent = content;
          break;
        }
      }
    }
  }

  // Get referenced code files from refs.json
  const referencedFiles = [];
  const referencedCode = {};

  if (refsData && refsData.refs && refsData.refs[docId]) {
    const refs = refsData.refs[docId];
    const files = refs.files || [];
    for (const fileRef of files) {
      const filePath = typeof fileRef === 'string' ? fileRef : fileRef.path;
      if (filePath) {
        referencedFiles.push(filePath);
        try {
          const fullPath = path.join(projectRoot, filePath);
          if (fs.existsSync(fullPath)) {
            const code = fs.readFileSync(fullPath, 'utf8');
            referencedCode[filePath] = code.length > 10000
              ? code.slice(0, 10000) + '\n... (truncated)'
              : code;
          }
        } catch (_) {}
      }
    }
  }

  // Get assertions for this doc and scope by diff
  const assertionsData = assertionsJson.load(lassoDir);
  const docAssertions = assertionsJson.getAssertionsForDoc(assertionsData, docId);

  let affectedAssertions = null;
  let unchangedAssertions = null;
  let scopedReferencedCode = null;
  let unmatchedDiffContent = null;

  if (docAssertions.length > 0) {
    const docDiff = item.docDiff || null;

    if (docDiff) {
      // Extract changed lines from diff (additions and removals)
      const diffLines = docDiff.split('\n');
      const changedText = diffLines
        .filter(l => (l.startsWith('+') && !l.startsWith('+++')) ||
                     (l.startsWith('-') && !l.startsWith('---')))
        .map(l => l.slice(1))
        .join('\n')
        .toLowerCase();

      const affected = [];
      const unchanged = [];

      for (const assertion of docAssertions) {
        const text = (assertion.text || '').toLowerCase();
        // Check if a significant substring of the assertion text appears in changed lines
        // Use words from the assertion (3+ chars) to match
        const words = text.match(/[a-z_]\w{2,}/g) || [];
        const matchCount = words.filter(w => changedText.includes(w)).length;
        const matchRatio = words.length > 0 ? matchCount / words.length : 0;

        if (matchRatio >= 0.3 || changedText.includes(text.slice(0, Math.min(40, text.length)))) {
          affected.push(assertion.id);
        } else {
          unchanged.push(assertion.id);
        }
      }

      affectedAssertions = affected;
      unchangedAssertions = unchanged;

      // Identify addition lines not contributing to any affected assertion match
      if (affected.length > 0) {
        const additionLines = diffLines
          .filter(l => l.startsWith('+') && !l.startsWith('+++'))
          .map(l => l.slice(1));

        // Build keyword sets for affected assertions
        const affectedKeywordSets = affected.map(aId => {
          const assertion = docAssertions.find(a => a.id === aId);
          const text = (assertion && assertion.text || '').toLowerCase();
          return new Set(text.match(/[a-z_]\w{2,}/g) || []);
        });

        const unmatchedLines = additionLines.filter(line => {
          const lineLower = line.toLowerCase();
          // A line "contributed" if it contains 2+ words from any affected assertion's keywords
          for (const kwSet of affectedKeywordSets) {
            let hits = 0;
            for (const kw of kwSet) {
              if (lineLower.includes(kw)) {
                hits++;
                if (hits >= 2) break;
              }
            }
            if (hits >= 2) return false;
          }
          return true;
        });

        // Only include non-empty lines with actual content
        const meaningful = unmatchedLines.filter(l => l.trim().length > 0);
        unmatchedDiffContent = meaningful.length > 0 ? meaningful.join('\n') : null;
      }

      // Build scoped referenced code — only files for affected assertions
      if (affected.length > 0 && affected.length < docAssertions.length) {
        scopedReferencedCode = {};
        const affectedFiles = new Set();
        for (const aId of affected) {
          const assertion = docAssertions.find(a => a.id === aId);
          if (assertion && assertion.codeRef && assertion.codeRef.file) {
            affectedFiles.add(assertion.codeRef.file);
          }
        }
        for (const filePath of affectedFiles) {
          try {
            const fullPath = path.join(projectRoot, filePath);
            if (fs.existsSync(fullPath)) {
              const code = fs.readFileSync(fullPath, 'utf8');
              scopedReferencedCode[filePath] = code.length > 10000
                ? code.slice(0, 10000) + '\n... (truncated)'
                : code;
            }
          } catch (_) {}
        }
      }
    } else {
      // No diff available — all assertions are potentially affected
      affectedAssertions = docAssertions.map(a => a.id);
    }
  }

  const { relatedAssertions, referencingDocs, similarDescriptions } = findRelatedAssertionsAndDocs(
    lassoDir,
    docId,
    assertionsData,
    docAssertions,
    affectedAssertions
  );

  return {
    docId: item.docId,
    docName: item.docName,
    docContent,
    docDiff: item.docDiff || null,
    referencedFiles,
    referencedCode,
    assertions: docAssertions.length > 0 ? docAssertions : null,
    affectedAssertions,
    unchangedAssertions,
    scopedReferencedCode,
    unmatchedDiffContent,
    relatedAssertions,
    referencingDocs,
    similarDescriptions,
  };
}

/**
 * Collect code-leads data for an update-docs queue item.
 * Provides doc content, code diffs, and all referenced code for slash command consumption.
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 * @param {Object} item - Queue item: { docId, docName, changedFiles }
 * @param {Object} refsData - The refs.json data
 * @param {Object} refsResult - { gitContext, lastSyncCommit }
 * @returns {Object} - { docId, docName, docContent, changedFiles, codeDiffs, referencedCode }
 */
function collectCodeLeadsData(lassoDir, item, refsData, refsResult) {
  const projectRoot = path.dirname(lassoDir);

  // Find and read the document file (same pattern as collectDocLeadsData)
  const docId = item.docId;
  const prefix = docId.split('-')[0];
  const typeDir = { n: 'nuggets', p: 'processes', t: 'tools', c: 'contexts' }[prefix];

  let docContent = null;
  if (typeDir) {
    const dir = path.join(lassoDir, typeDir);
    if (fs.existsSync(dir)) {
      const files = fs.readdirSync(dir).filter(f => f.endsWith('.md'));
      for (const f of files) {
        const filePath = path.join(dir, f);
        const content = fs.readFileSync(filePath, 'utf8');
        if (content.includes(docId)) {
          docContent = content;
          break;
        }
      }
    }
  }

  // Collect code diffs for each changed file
  const codeDiffs = {};
  const changedFiles = item.changedFiles || [];
  const maxDiffLength = 6000;
  const gitContext = refsResult && refsResult.gitContext;
  const lastSyncCommit = (refsResult && refsResult.preSyncCommit) || (refsResult && refsResult.lastSyncCommit);

  if (gitContext && lastSyncCommit) {
    for (const changedFile of changedFiles) {
      const resolved = diffExtract.resolveFileRepo(changedFile, gitContext);
      if (resolved) {
        const diff = diffExtract.getFileDiff(resolved.repoDir, lastSyncCommit, resolved.relPath);
        if (diff) {
          codeDiffs[changedFile] = diff.length > maxDiffLength
            ? diff.slice(0, maxDiffLength) + '\n... (truncated)'
            : diff;
        }
      }
    }
  }

  // Get ALL referenced code files from refs.json (not just changed ones)
  const referencedCode = {};
  const maxCodeLength = 10000;

  if (refsData && refsData.refs && refsData.refs[docId]) {
    const refs = refsData.refs[docId];
    const files = refs.files || [];
    for (const fileRef of files) {
      const filePath = typeof fileRef === 'string' ? fileRef : fileRef.path;
      if (filePath) {
        try {
          const fullPath = path.join(projectRoot, filePath);
          if (fs.existsSync(fullPath)) {
            const code = fs.readFileSync(fullPath, 'utf8');
            referencedCode[filePath] = code.length > maxCodeLength
              ? code.slice(0, maxCodeLength) + '\n... (truncated)'
              : code;
          }
        } catch (_) {}
      }
    }
  }

  // Get assertions for changed files
  const assertionsData = assertionsJson.load(lassoDir);
  const fileAssertions = {};
  for (const changedFile of changedFiles) {
    const assertions = assertionsJson.getAssertionsForFile(assertionsData, changedFile);
    if (assertions.length > 0) {
      fileAssertions[changedFile] = assertions;
    }
  }

  return {
    docId: item.docId,
    docName: item.docName,
    docContent,
    changedFiles,
    codeDiffs,
    referencedCode,
    fileAssertions,
  };
}

module.exports = {
  collectNuggetData,
  collectProcessData,
  collectToolData,
  collectContextData,
  collectDocLeadsData,
  collectCodeLeadsData,
};
