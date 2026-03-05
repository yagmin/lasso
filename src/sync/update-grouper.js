'use strict';

/**
 * Grouping algorithm for update-queue items.
 *
 * Pure function: takes pending items + cascade graph → returns groups.
 *
 * Group types:
 * - remove-docs:     All code files deleted, refs MISSING
 * - update-docs:     code-leads or both (code newer) → update docs to match code
 * - plan-code:       doc-leads → generate implementation plan
 * - update-cascade:  Process/tool/context affected by changed nuggets
 *
 * Both-direction items are auto-resolved by recency (newer wins).
 */

/**
 * Group pending items into decision groups.
 *
 * @param {Array} pendingItems - Items with status 'pending'
 * @param {Object} opts - { missingRefDocIds?: Set<string>, cascadeGraph?: Map }
 * @returns {Array<Object>} - Array of group descriptors:
 *   { label, action, itemIds, blockedBy }
 */
function groupItems(pendingItems, opts = {}) {
  const { missingRefDocIds, cascadeGraph } = opts;
  const missingSet = missingRefDocIds || new Set();
  const groups = [];

  // Resolve 'both' direction by recency
  const resolved = pendingItems.map(item => {
    if (item.direction === 'both') {
      const codeTime = item.codeDate ? new Date(item.codeDate).getTime() : 0;
      const docTime = item.docDate ? new Date(item.docDate).getTime() : 0;
      return {
        ...item,
        effectiveDirection: codeTime >= docTime ? 'code-leads' : 'doc-leads',
        autoResolved: true,
      };
    }
    return { ...item, effectiveDirection: item.direction, autoResolved: false };
  });

  // Partition by effective direction
  const removals = [];     // code-leads with all refs MISSING
  const codeLeads = [];    // code-leads (update docs)
  const docLeads = [];     // doc-leads (plan code)
  const cascadeItems = []; // non-nugget items (p-, t-, c-)

  for (const item of resolved) {
    const isNugget = item.docId.startsWith('n-');

    if (!isNugget) {
      cascadeItems.push(item);
      continue;
    }

    if (item.effectiveDirection === 'code-leads' && missingSet.has(item.docId)) {
      removals.push(item);
    } else if (item.effectiveDirection === 'code-leads') {
      codeLeads.push(item);
    } else {
      docLeads.push(item);
    }
  }

  // 1. Removal group(s)
  if (removals.length > 0) {
    groups.push({
      label: `${removals.length} doc${removals.length === 1 ? '' : 's'} reference deleted code`,
      action: 'remove-docs',
      itemIds: removals.map(i => i.id),
      blockedBy: [],
    });
  }

  // 2. Code-leads groups (update-docs), sub-grouped by shared changedFiles
  const codeLeadGroups = subGroupBySharedFiles(codeLeads);
  for (const subGroup of codeLeadGroups) {
    const label = subGroup.length === 1
      ? `Update ${subGroup[0].docName}`
      : `${subGroup.length} docs stale from code changes`;
    groups.push({
      label,
      action: 'update-docs',
      itemIds: subGroup.map(i => i.id),
      blockedBy: [],
    });
  }

  // 3. Doc-leads groups (plan-code)
  if (docLeads.length > 0) {
    // Group connected doc-leads items by cascade connectivity
    const docLeadGroups = cascadeGraph
      ? subGroupByCascade(docLeads, cascadeGraph)
      : [docLeads];

    for (const subGroup of docLeadGroups) {
      const label = subGroup.length === 1
        ? `Plan code for ${subGroup[0].docName}`
        : `${subGroup.length} docs edited — generate implementation plan`;
      groups.push({
        label,
        action: 'plan-code',
        itemIds: subGroup.map(i => i.id),
        blockedBy: [],
      });
    }
  }

  // 4. Cascade items (processes, tools, contexts)
  if (cascadeItems.length > 0) {
    // Find which nugget groups trigger these cascade items
    const nuggetGroupIds = groups
      .filter(g => g.action === 'update-docs' || g.action === 'plan-code')
      .map((_, idx) => idx); // placeholder — actual group IDs set at addGroup time

    groups.push({
      label: `${cascadeItems.length} downstream doc${cascadeItems.length === 1 ? '' : 's'} need${cascadeItems.length === 1 ? 's' : ''} updating`,
      action: 'update-cascade',
      itemIds: cascadeItems.map(i => i.id),
      blockedBy: [], // Will be populated with actual group IDs when added to queue
    });
  }

  return groups;
}

/**
 * Sub-group items by shared changedFiles.
 * Items sharing at least one changedFile go into the same sub-group.
 */
function subGroupBySharedFiles(items) {
  if (items.length <= 1) return items.length === 0 ? [] : [items];

  // Union-find approach
  const parent = new Map();
  for (const item of items) parent.set(item.id, item.id);

  function find(x) {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  }

  function union(a, b) {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  }

  // Build file → item index
  const fileToItems = new Map();
  for (const item of items) {
    for (const file of (item.changedFiles || [])) {
      if (!fileToItems.has(file)) fileToItems.set(file, []);
      fileToItems.get(file).push(item.id);
    }
  }

  // Union items that share files
  for (const [, itemIds] of fileToItems) {
    for (let i = 1; i < itemIds.length; i++) {
      union(itemIds[0], itemIds[i]);
    }
  }

  // Collect groups
  const groupMap = new Map();
  for (const item of items) {
    const root = find(item.id);
    if (!groupMap.has(root)) groupMap.set(root, []);
    groupMap.get(root).push(item);
  }

  return [...groupMap.values()];
}

/**
 * Sub-group items by cascade connectivity.
 * Items that reference each other (via cascade graph) go into the same sub-group.
 */
function subGroupByCascade(items, cascadeGraph) {
  if (items.length <= 1) return items.length === 0 ? [] : [items];

  const itemIds = new Set(items.map(i => i.docId));

  // Union-find
  const parent = new Map();
  for (const item of items) parent.set(item.docId, item.docId);

  function find(x) {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  }

  function union(a, b) {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  }

  // Check cascade connections between items
  for (const item of items) {
    const node = cascadeGraph.get(item.docId);
    if (!node) continue;

    for (const refId of node.references) {
      if (itemIds.has(refId)) union(item.docId, refId);
    }
    for (const refId of node.referencedBy) {
      if (itemIds.has(refId)) union(item.docId, refId);
    }
  }

  // Collect groups
  const groupMap = new Map();
  for (const item of items) {
    const root = find(item.docId);
    if (!groupMap.has(root)) groupMap.set(root, []);
    groupMap.get(root).push(item);
  }

  return [...groupMap.values()];
}

module.exports = {
  groupItems,
};
