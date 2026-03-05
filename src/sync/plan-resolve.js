'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const assertionsJson = require('./assertions-json');

/** Doc IDs must match this format (n/p/t/c + hyphen + 6 chars a-z0-9). */
const DOC_ID_REGEX = /^[nptc]-[a-z0-9]{6}$/;

// ── Plan Resolution ─────────────────────────────────────────────────────

/**
 * Scan .lasso/plans/ for pending plan files.
 * @param {string} lassoDir
 * @returns {Array<{ file, path, content, meta }>}
 */
function findPendingPlans(lassoDir) {
  const plansDir = path.join(lassoDir, 'plans');
  if (!fs.existsSync(plansDir)) return [];

  let entries;
  try {
    entries = fs.readdirSync(plansDir);
  } catch (_) {
    return [];
  }

  const results = [];
  for (const f of entries) {
    if (!f.endsWith('.md')) continue;
    const filePath = path.join(plansDir, f);
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      if (extractStatus(content) !== 'pending') continue;
      const meta = parsePlanMeta(content);
      results.push({ file: f, path: filePath, content, meta });
    } catch (_) {}
  }

  return results;
}

/**
 * Extract metadata from a plan markdown file.
 * @param {string} content
 * @returns {{ generated: string|null, sourceDocIds: string[], codeFiles: string[] }}
 */
function parsePlanMeta(content) {
  // Extract generated timestamp: > **Generated:** {timestamp}
  let generated = null;
  const genMatch = content.match(/^>\s+\*\*Generated:\*\*\s+(.+)$/m);
  if (genMatch) generated = genMatch[1].trim();

  // Extract source document IDs: > **Source Documents:** n-ab3f, n-cd4e
  const sourceDocIds = [];
  const srcMatch = content.match(/^>\s+\*\*Source Documents:\*\*\s+(.+)$/m);
  if (srcMatch) {
    const ids = srcMatch[1].split(',').map(s => s.trim()).filter(Boolean).filter(id => DOC_ID_REGEX.test(id));
    sourceDocIds.push(...ids);
  }

  // Extract code files from ### {file-path} under ## Code Changes Required
  const codeFiles = [];
  const codeSection = content.match(/## Code Changes Required\n([\s\S]*?)(?=\n## |\n$|$)/);
  if (codeSection) {
    const fileMatches = codeSection[1].matchAll(/^### (.+)$/gm);
    for (const m of fileMatches) {
      // Strip backticks and bold markers that LLMs commonly add
      const filePath = m[1].trim().replace(/^[`*]+|[`*]+$/g, '');
      if (filePath && !filePath.startsWith('#')) {
        codeFiles.push(filePath);
      }
    }
  }

  return { generated, sourceDocIds, codeFiles };
}

/**
 * Check if a plan's implementation is complete.
 * @param {{ meta: { generated, sourceDocIds, codeFiles }}} plan
 * @param {string} projectRoot
 * @param {Set<string>|null} staleDocIds - Authoritative stale IDs from sync, or null for lightweight check
 * @param {{ force?: boolean }} [opts]
 * @returns {{ resolved: boolean, reason: string }}
 */
function checkPlanResolved(plan, projectRoot, staleDocIds, opts) {
  const { generated, sourceDocIds, codeFiles } = plan.meta;
  const force = opts && opts.force;

  if (!generated) {
    return { resolved: false, reason: 'no generated timestamp' };
  }

  if (codeFiles.length === 0) {
    return { resolved: false, reason: 'no code files listed in plan' };
  }

  // Check that none of the source documents are stale (skip in force mode)
  if (staleDocIds && !force) {
    for (const docId of sourceDocIds) {
      if (staleDocIds.has(docId)) {
        return { resolved: false, reason: `source doc ${docId} is still stale` };
      }
    }
  }

  // Check that at least one code file has commits after the generated timestamp.
  // In force mode, accept any commits (no date filter) to handle reverts/rebases.
  let hasCommitAfter = false;
  for (const codeFile of codeFiles) {
    try {
      const args = ['log', '--oneline', '--', codeFile];
      if (!force) args.splice(1, 0, `--after=${normalizeTimestampForGit(generated)}`);
      const out = execFileSync(
        'git',
        args,
        { cwd: projectRoot, encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'] }
      ).trim();
      if (out.length > 0) {
        hasCommitAfter = true;
        break;
      }
    } catch (_) {}
  }

  if (!hasCommitAfter) {
    return { resolved: false, reason: force
      ? 'no code files have any commits'
      : 'no code files have commits after plan generation' };
  }

  return { resolved: true, reason: 'code committed and source docs not stale' };
}

/**
 * Normalize a generated timestamp for use with git log --after.
 * git --after is exclusive (strictly after), so:
 * - Date-only "2026-02-25" → "2026-02-24" (back up one day to capture same-day commits)
 * - ISO datetime is used as-is (already precise)
 */
function normalizeTimestampForGit(timestamp) {
  // Date-only format: YYYY-MM-DD (no T, no time component)
  if (/^\d{4}-\d{2}-\d{2}$/.test(timestamp)) {
    const d = new Date(timestamp + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  }
  return timestamp;
}

/**
 * Mark a plan as done and clean up update-queue.json.
 * @param {string} planPath
 * @param {string} lassoDir
 * @param {string} source - e.g. 'sync', 'hook', 'background'
 */
function resolvePlan(planPath, lassoDir, source) {
  let content = fs.readFileSync(planPath, 'utf8');

  // Update Status: pending → done
  content = content.replace(
    /^(>\s+\*\*Status:\*\*)\s+pending/m,
    '$1 done'
  );

  // Add resolved metadata after the Status line
  const resolvedTs = new Date().toISOString();
  content = content.replace(
    /^(>\s+\*\*Status:\*\*\s+done)/m,
    `$1\n> **Resolved:** ${resolvedTs}\n> **Resolved By:** ${source}`
  );

  fs.writeFileSync(planPath, content, 'utf8');

  const meta = parsePlanMeta(content);
  cleanUpdateQueue(lassoDir, meta.sourceDocIds);
  resolvePlanAssertions(lassoDir, path.basename(planPath));
}

/**
 * Transition plan-sourced assertions from invalid to stale when their plan resolves.
 * Sets stale (not valid) because plan resolution can't verify the assertion text
 * matches the implemented code — the next update cycle re-validates through code-leads.
 *
 * @param {string} lassoDir - Path to .lasso/ directory
 * @param {string} planFilename - Basename of the resolved plan file
 */
function resolvePlanAssertions(lassoDir, planFilename) {
  const assertionsData = assertionsJson.load(lassoDir);
  if (!assertionsData || !assertionsData.assertions) return;

  let changed = false;
  for (const [id, assertion] of Object.entries(assertionsData.assertions)) {
    if (assertion.planSource === planFilename && assertion.status === 'invalid') {
      assertion.status = 'stale';
      delete assertion.planSource;
      assertion.updated = new Date().toISOString().slice(0, 10);
      changed = true;
    }
  }
  if (changed) {
    assertionsJson.rebuildIndexes(assertionsData);
    assertionsJson.save(lassoDir, assertionsData);
  }
}

// ── Revision Resolution ─────────────────────────────────────────────────

/**
 * Scan .lasso/revisions/ for pending revision files.
 * @param {string} lassoDir
 * @returns {Array<{ file, path, content, meta }>}
 */
function findPendingRevisions(lassoDir) {
  const revisionsDir = path.join(lassoDir, 'revisions');
  if (!fs.existsSync(revisionsDir)) return [];

  let entries;
  try {
    entries = fs.readdirSync(revisionsDir);
  } catch (_) {
    return [];
  }

  const results = [];
  for (const f of entries) {
    if (!f.endsWith('.md')) continue;
    const filePath = path.join(revisionsDir, f);
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      if (extractStatus(content) !== 'pending') continue;
      const meta = parseRevisionMeta(content);
      results.push({ file: f, path: filePath, content, meta });
    } catch (_) {}
  }

  return results;
}

/**
 * Extract metadata from a revision plan markdown file.
 * @param {string} content
 * @returns {{ generated: string|null, staleDocIds: string[] }}
 */
function parseRevisionMeta(content) {
  let generated = null;
  const genMatch = content.match(/^>\s+Generated:\s+(.+)$/m);
  if (genMatch) generated = genMatch[1].trim();

  const staleDocIds = [];
  const staleMatch = content.match(/^>\s+\*\*Stale Documents:\*\*\s+(.+)$/m);
  if (staleMatch) {
    const ids = staleMatch[1].split(',').map(s => s.trim()).filter(Boolean).filter(id => DOC_ID_REGEX.test(id));
    staleDocIds.push(...ids);
  }

  return { generated, staleDocIds };
}

/**
 * Check if a revision plan's documents have all been revised.
 * @param {{ meta: { generated, staleDocIds }}} revision
 * @param {string} lassoDir
 * @returns {{ resolved: boolean, reason: string }}
 */
function checkRevisionResolved(revision, lassoDir) {
  const { generated, staleDocIds } = revision.meta;

  if (!generated) {
    return { resolved: false, reason: 'no generated timestamp' };
  }

  if (staleDocIds.length === 0) {
    return { resolved: false, reason: 'no stale documents listed' };
  }

  // Load doc-history.json
  const historyPath = path.join(lassoDir, 'doc-history.json');
  let historyData;
  try {
    historyData = JSON.parse(fs.readFileSync(historyPath, 'utf8'));
  } catch (_) {
    return { resolved: false, reason: 'cannot load doc-history.json' };
  }

  const generatedTime = new Date(generated).getTime();
  if (isNaN(generatedTime)) {
    return { resolved: false, reason: 'invalid generated timestamp' };
  }

  // Check that every stale doc has a revision after the generated timestamp
  for (const docId of staleDocIds) {
    const doc = historyData.documents && historyData.documents[docId];
    if (!doc || !doc.revisions || doc.revisions.length === 0) {
      return { resolved: false, reason: `${docId} has no revision history` };
    }

    // Find the latest revision
    const latestRevision = doc.revisions[doc.revisions.length - 1];
    const revisionTime = new Date(latestRevision.date).getTime();

    if (isNaN(revisionTime) || revisionTime <= generatedTime) {
      return { resolved: false, reason: `${docId} has not been revised since plan generation` };
    }
  }

  return { resolved: true, reason: 'all stale documents revised' };
}

/**
 * Mark a revision plan as done and clean up update-queue.json.
 * @param {string} revisionPath
 * @param {string} lassoDir
 * @param {string} source - e.g. 'sync', 'hook', 'background'
 */
function resolveRevision(revisionPath, lassoDir, source) {
  let content = fs.readFileSync(revisionPath, 'utf8');

  // Update Status: pending → done
  content = content.replace(
    /^(>\s+\*\*Status:\*\*)\s+pending/m,
    '$1 done'
  );

  // Add resolved metadata after the Status line
  const resolvedTs = new Date().toISOString();
  content = content.replace(
    /^(>\s+\*\*Status:\*\*\s+done)/m,
    `$1\n> **Resolved:** ${resolvedTs}\n> **Resolved By:** ${source}`
  );

  fs.writeFileSync(revisionPath, content, 'utf8');

  const meta = parseRevisionMeta(content);
  cleanUpdateQueue(lassoDir, meta.staleDocIds);
}

// ── Orchestrator ────────────────────────────────────────────────────────

/**
 * Find and resolve all completed plans and revisions.
 * @param {string} lassoDir
 * @param {string} projectRoot
 * @param {Set<string>|null} staleDocIds - From sync, or null for lightweight
 * @param {string} source - e.g. 'sync', 'hook', 'background'
 * @param {{ force?: boolean }} [opts]
 * @returns {{ resolvedPlans: Array<{ file }>, skippedPlans: Array<{ file, reason }>, resolvedRevisions: Array<{ file }>, skippedRevisions: Array<{ file, reason }> }}
 */
function resolveAll(lassoDir, projectRoot, staleDocIds, source, opts) {
  const resolvedPlans = [];
  const skippedPlans = [];
  const resolvedRevisions = [];
  const skippedRevisions = [];

  // Resolve plans
  const pendingPlans = findPendingPlans(lassoDir);
  for (const plan of pendingPlans) {
    const result = checkPlanResolved(plan, projectRoot, staleDocIds, opts);
    if (result.resolved) {
      try {
        resolvePlan(plan.path, lassoDir, source);
        resolvedPlans.push({ file: plan.file, sourceDocIds: plan.meta.sourceDocIds || [] });
      } catch (_) {}
    } else {
      skippedPlans.push({ file: plan.file, reason: result.reason });
    }
  }

  // Resolve revisions
  const pendingRevisions = findPendingRevisions(lassoDir);
  for (const revision of pendingRevisions) {
    const result = checkRevisionResolved(revision, lassoDir);
    if (result.resolved) {
      try {
        resolveRevision(revision.path, lassoDir, source);
        resolvedRevisions.push({ file: revision.file, staleDocIds: revision.meta.staleDocIds || [] });
      } catch (_) {}
    } else {
      skippedRevisions.push({ file: revision.file, reason: result.reason });
    }
  }

  return { resolvedPlans, skippedPlans, resolvedRevisions, skippedRevisions };
}

// ── Deduplication ────────────────────────────────────────────────────────

/**
 * Check if a pending plan already exists for the given source document IDs.
 * Used to prevent duplicate plan generation in multi-team environments.
 *
 * @param {string} lassoDir
 * @param {string[]} sourceDocIds - Document IDs the new plan would cover
 * @returns {{ duplicate: boolean, existingFile: string|null }}
 */
function findDuplicatePlan(lassoDir, sourceDocIds) {
  if (!sourceDocIds || sourceDocIds.length === 0) return { duplicate: false, existingFile: null };
  const pending = findPendingPlans(lassoDir);
  const sourceSet = new Set(sourceDocIds);

  for (const plan of pending) {
    const planSourceIds = plan.meta.sourceDocIds || [];
    // Duplicate if the existing plan covers a superset of the new plan's sources
    if (planSourceIds.length > 0 && sourceDocIds.every(id => planSourceIds.includes(id))) {
      return { duplicate: true, existingFile: plan.file };
    }
    // Also duplicate if there's significant overlap (>50% of IDs match)
    const overlap = planSourceIds.filter(id => sourceSet.has(id));
    if (overlap.length > 0 && overlap.length >= sourceDocIds.length * 0.5) {
      return { duplicate: true, existingFile: plan.file };
    }
  }

  return { duplicate: false, existingFile: null };
}

/**
 * Check if a pending revision already exists for the given stale document IDs.
 *
 * @param {string} lassoDir
 * @param {string[]} staleDocIds - Document IDs the new revision would cover
 * @returns {{ duplicate: boolean, existingFile: string|null }}
 */
function findDuplicateRevision(lassoDir, staleDocIds) {
  if (!staleDocIds || staleDocIds.length === 0) return { duplicate: false, existingFile: null };
  const pending = findPendingRevisions(lassoDir);
  const staleSet = new Set(staleDocIds);

  for (const revision of pending) {
    const revisionStaleIds = revision.meta.staleDocIds || [];
    // Duplicate if the existing revision covers a superset of the new one's stale docs
    if (revisionStaleIds.length > 0 && staleDocIds.every(id => revisionStaleIds.includes(id))) {
      return { duplicate: true, existingFile: revision.file };
    }
    // Also duplicate if there's significant overlap
    const overlap = revisionStaleIds.filter(id => staleSet.has(id));
    if (overlap.length > 0 && overlap.length >= staleDocIds.length * 0.5) {
      return { duplicate: true, existingFile: revision.file };
    }
  }

  return { duplicate: false, existingFile: null };
}

// ── Helpers ─────────────────────────────────────────────────────────────

function extractStatus(content) {
  const match = content.match(/^>\s+\*\*Status:\*\*\s+([\w-]+)/m);
  return match ? match[1] : null;
}

/**
 * Resolve items in update-queue.json whose docId is in docIds.
 */
function cleanUpdateQueue(lassoDir, docIds) {
  if (!docIds || docIds.length === 0) return;
  const stateFile = path.join(lassoDir, '.state', 'update-queue.json');
  try {
    const data = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (!data || !Array.isArray(data.items)) return;
    const idSet = new Set(docIds);
    let changed = false;
    for (const item of data.items) {
      if (idSet.has(item.docId) && item.status !== 'resolved') {
        item.status = 'resolved';
        item.resolvedAt = new Date().toISOString();
        item.resolution = 'auto-resolved';
        changed = true;
      }
    }
    if (changed) {
      fs.writeFileSync(stateFile, JSON.stringify(data, null, 2) + '\n', 'utf8');
    }
  } catch (_) {}
}

module.exports = {
  findPendingPlans,
  parsePlanMeta,
  checkPlanResolved,
  normalizeTimestampForGit,
  resolvePlan,
  findPendingRevisions,
  parseRevisionMeta,
  checkRevisionResolved,
  resolveRevision,
  resolveAll,
  findDuplicatePlan,
  findDuplicateRevision,
  resolvePlanAssertions,
};
