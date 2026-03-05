'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const logger = require('../util/logger');
const find = require('./find');
const updateQueue = require('../sync/update-queue');
const refsJson = require('../sync/refs-json');
const docHistory = require('../sync/doc-history');
const cascade = require('../sync/cascade');
const rebuild = require('../sync/rebuild');
const { ensureManifest } = require('../sync/manifest-rebuild');
const { isNoSync } = require('../util/config');
const { generateInProcessDiff } = require('../sync/diff-extract');
const fileLock = require('../util/file-lock');
const { validateMermaidBlocks } = require('../sync/validate-mermaid');
const statusMod = require('../sync/status');
const parseMarkdown = require('../sync/parse-markdown');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.md':   'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.svg':  'image/svg+xml',
  '.png':  'image/png',
  '.ico':  'image/x-icon',
};

const DEFAULT_PORT = 8383;

/** Max request body size for POST/PUT (1MB). */
const MAX_REQUEST_BODY_BYTES = 1024 * 1024;

/**
 * Extract a Lasso doc ID from a resolved file path.
 * Matches patterns like `.lasso/nuggets/n-ab3f2k.md` → `n-ab3f2k`.
 * Returns null for non-document files (MANIFEST.md, GUIDE.md, etc.).
 * Normalizes path separators so matching works on Windows (backslash) and Unix.
 */
function extractDocId(filePath, lassoDir) {
  const rel = path.relative(lassoDir, filePath);
  const relNorm = rel.split(path.sep).join('/');
  const match = relNorm.match(/^(?:nuggets|processes|tools|contexts)\/([nptc]-[a-z0-9]{6})\.md$/);
  return match ? match[1] : null;
}

/**
 * True if the resolved path is a plan file under .lasso/plans/*.md
 */
function isPlanPath(resolved, lassoDir) {
  const rel = path.relative(lassoDir, resolved);
  return /^plans\/[^/]+\.md$/.test(rel.split(path.sep).join('/'));
}

/**
 * True if the resolved path is a revision file under .lasso/revisions/*.md
 * (not revisions/backup/ or other subdirs).
 */
function isRevisionPath(resolved, lassoDir) {
  const rel = path.relative(lassoDir, resolved);
  return /^revisions\/[^/]+\.md$/.test(rel.split(path.sep).join('/'));
}

const BROWSE_DEBUG_ENV = 'LASSO_BROWSE_DEBUG';

/**
 * Read request body with a size limit. Rejects with 413 if Content-Length or
 * streamed length exceeds maxBytes. On success calls cb(body).
 * @param {import('http').IncomingMessage} req
 * @param {import('http').ServerResponse} res
 * @param {number} maxBytes
 * @param {(body: string) => void} cb
 */
function readBodyWithLimit(req, res, maxBytes, cb) {
  const contentLength = req.headers['content-length'];
  if (contentLength !== undefined) {
    const n = parseInt(contentLength, 10);
    if (Number.isNaN(n) || n < 0 || n > maxBytes) {
      res.writeHead(413, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Request entity too large', maxBytes }));
      req.destroy();
      return;
    }
  }
  let body = '';
  let total = 0;
  let responded = false;
  function send413() {
    if (responded) return;
    responded = true;
    res.writeHead(413, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Request entity too large', maxBytes }));
    req.destroy();
  }
  req.on('data', function (chunk) {
    if (responded) return;
    total += chunk.length;
    if (total > maxBytes) {
      send413();
      return;
    }
    body += chunk;
  });
  req.on('end', function () {
    if (responded) return;
    cb(body);
  });
  req.on('error', function () {
    if (!responded) {
      responded = true;
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Request error' }));
      }
    }
  });
}

/**
 * When extractDocId returned null, compute rel/relNorm and a reason for debugging.
 * Only used when LASSO_BROWSE_DEBUG is set. Logs to stderr and returns payload for optional JSON.
 */
function debugUntrackedSave(filePath, lassoDir) {
  const rel = path.relative(lassoDir, filePath);
  const relNorm = rel.split(path.sep).join('/');
  const inDocDir = /^(?:nuggets|processes|tools|contexts)\//.test(relNorm);
  const fullMatch = /^(?:nuggets|processes|tools|contexts)\/([nptc]-[a-z0-9]{6})\.md$/.test(relNorm);
  let reason;
  if (rel !== relNorm) {
    reason = 'path_separator';
  } else if (relNorm.includes('..') || !inDocDir) {
    reason = 'outside_doc_dirs';
  } else if (!fullMatch) {
    reason = 'id_format';
  } else {
    reason = 'unknown';
  }
  const payload = { rel, relNorm, reason };
  logger.info('[lasso browse] save tracked=false debug: lassoDir=' + lassoDir + ' filePath=' + filePath + ' ' + JSON.stringify(payload));
  return payload;
}

function run(lassoDir, args) {
  if (!lassoDir) {
    logger.error('.lasso/ directory not found. Run "lasso init" first.');
    process.exit(1);
  }

  lassoDir = path.resolve(lassoDir);

  if (!fs.existsSync(lassoDir)) {
    logger.error(`.lasso/ not found at ${lassoDir}`);
    process.exit(1);
  }

  ensureManifest(lassoDir);

  const portFlag = args.find((a, i, arr) => i > 0 && arr[i - 1] === '--port');
  const port = portFlag ? parseInt(portFlag, 10) : DEFAULT_PORT;

  const server = http.createServer(function (req, res) {
    // CORS headers for local dev
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const pathname = (req.url.split('?')[0] || '').replace(/^\/+/, '');

    if (req.method === 'POST' && pathname === 'api/create-document') {
      handleCreateDocument(req, res, lassoDir);
      return;
    }

    if (req.method === 'POST' && pathname === 'api/toggle-draft') {
      handleToggleDraft(req, res, lassoDir);
      return;
    }

    if (req.method === 'GET') {
      if (pathname === 'api/find') {
        handleFindApi(req, res, lassoDir);
        return;
      }
      if (pathname === 'api/pending-edits') {
        const queueData = updateQueue.load(lassoDir);
        const pending = updateQueue.getPending(queueData)
          .filter(i => i.direction === 'doc-leads' || i.direction === 'both')
          .map(i => ({ docId: i.docId, editedAt: i.docDate || i.detectedAt, source: 'queue' }));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ pending }));
        return;
      }
      if (pathname === 'api/stale-docs') {
        const queueData = updateQueue.load(lassoDir);
        const pending = updateQueue.getPending(queueData)
          .filter(i => i.direction === 'code-leads' || i.direction === 'both')
          .map(i => ({ docId: i.docId, changedFiles: i.changedFiles || [], detectedAt: i.detectedAt }));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ pending }));
        return;
      }
      if (pathname === 'api/cascade-preview') {
        handleCascadePreview(req, res, lassoDir);
        return;
      }
      if (pathname === 'api/plans') {
        handlePlansApi(res, lassoDir);
        return;
      }
      if (pathname === 'api/revisions') {
        handleRevisionsApi(res, lassoDir);
        return;
      }
      if (pathname === 'api/drafts') {
        handleDraftsApi(res, lassoDir);
        return;
      }
    }

    // URL path: decode, keep forward slashes (do not use path.normalize — it can break on Windows).
    // Strip leading slashes/backslashes so path.join(lassoDir, ...) stays under lassoDir.
    let urlPath;
    try {
      urlPath = decodeURIComponent(req.url.split('?')[0]);
    } catch (_) {
      urlPath = req.url.split('?')[0];
    }
    let safePath = urlPath.replace(/^[\/\\]+/, '').replace(/^(\.\.[\/\\])+/, '');
    const filePath = path.join(lassoDir, safePath);

    // Ensure the resolved path is within lassoDir
    const resolved = path.resolve(filePath);
    const resolvedBase = path.resolve(lassoDir);

    if (!resolved.startsWith(resolvedBase + path.sep) && resolved !== resolvedBase) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Forbidden');
      return;
    }

    if (req.method === 'PUT') {
      handlePut(req, res, resolved, resolvedBase, lassoDir);
      return;
    }

    if (req.method === 'DELETE') {
      handleDelete(req, res, resolved, resolvedBase, lassoDir);
      return;
    }

    if (req.method === 'GET') {
      handleGet(res, resolved);
      return;
    }

    res.writeHead(405, { 'Content-Type': 'text/plain' });
    res.end('Method Not Allowed');
  });

  server.listen(port, function () {
    const url = `http://localhost:${port}/browser.html`;
    logger.success(`Lasso browser running at ${url}`);
    logger.info('Press Ctrl+C to stop.\n');
    openBrowser(url);
  });

  server.on('error', function (err) {
    if (err.code === 'EADDRINUSE') {
      logger.warn(`Port ${port} is in use, trying a random port...`);
      server.listen(0, function () {
        const actualPort = server.address().port;
        const url = `http://localhost:${actualPort}/browser.html`;
        logger.success(`Lasso browser running at ${url}`);
        logger.info('Press Ctrl+C to stop.\n');
        openBrowser(url);
      });
    } else {
      logger.error('Server error: ' + err.message);
      process.exit(1);
    }
  });

  process.on('SIGINT', function () {
    logger.info('\nShutting down...');
    server.close();
    process.exit(0);
  });
}

function handleFindApi(req, res, lassoDir) {
  let q;
  let file;
  let related;
  try {
    const url = new URL(req.url || '', 'http://localhost');
    q = url.searchParams.get('q');
    file = url.searchParams.get('file');
    related = url.searchParams.get('related');
  } catch (_) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid request' }));
    return;
  }

  let data;
  try {
    if (q != null && q !== '') {
      data = find.findByQueryResults(lassoDir, q);
      if (data.error) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: data.error }));
        return;
      }
    } else if (file != null && file !== '') {
      data = find.findByFileResults(lassoDir, file);
    } else if (related != null && related !== '') {
      data = find.findRelatedResults(lassoDir, related);
      if (data.error) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: data.error }));
        return;
      }
    } else {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing q, file, or related' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}

function handleGet(res, filePath) {
  if (!fs.existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
    return;
  }

  const stat = fs.statSync(filePath);
  if (stat.isDirectory()) {
    const indexPath = path.join(filePath, 'index.html');
    if (fs.existsSync(indexPath)) {
      filePath = indexPath;
    } else {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Directory listing not supported');
      return;
    }
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  try {
    const content = fs.readFileSync(filePath);
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(content);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Internal Server Error');
  }
}

function handlePut(req, res, filePath, baseDir, lassoDir) {
  // Only allow writing .md files
  if (!filePath.endsWith('.md')) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Only .md files can be saved');
    return;
  }

  readBodyWithLimit(req, res, MAX_REQUEST_BODY_BYTES, function (body) {
    try {
      // Validate Mermaid diagrams for Lasso document files before writing.
      const docIdForValidation = extractDocId(filePath, lassoDir);
      if (docIdForValidation) {
        const mermaidResults = validateMermaidBlocks(body);
        if (mermaidResults.length > 0) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            ok: false,
            error: 'Invalid Mermaid diagram(s) in document. Fix diagrams before saving.',
            details: mermaidResults,
          }));
          return;
        }
      }

      // Capture before state and write under lock to prevent race with concurrent
      // edits (browser + IDE) from corrupting the file or desyncing the update queue
      let beforeContent = null;
      fileLock.withLock(filePath, () => {
        try {
          if (fs.existsSync(filePath)) {
            beforeContent = fs.readFileSync(filePath, 'utf8');
          }
        } catch (_) {}

        // Ensure parent directory exists
        const dir = path.dirname(filePath);
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
        fs.writeFileSync(filePath, body, 'utf8');
      });

      // Track as dirty if this is a Lasso document file
      const docId = extractDocId(filePath, lassoDir);
      let debugPayload;
      if (!docId && process.env[BROWSE_DEBUG_ENV]) {
        debugPayload = debugUntrackedSave(filePath, lassoDir);
      }
      if (docId) {
        // Check if the doc is a draft — if so, save to disk but skip pipeline side effects
        const docStatus = statusMod.readDocumentStatus(filePath);
        const isDocDraft = docStatus === 'draft';

        if (!isDocDraft) {
          // Compute diff if we had a before state
          let diff = null;
          if (beforeContent !== null && beforeContent !== body) {
            const projectRoot = path.dirname(lassoDir);
            try {
              const relPath = path.relative(projectRoot, filePath);
              diff = execFileSync(
                'git',
                ['diff', 'HEAD', '--', relPath],
                { cwd: projectRoot, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] }
              ).trim();
            } catch (_) {}
            // Truncate large diffs to keep state file manageable
            if (diff && diff.length > 8000) diff = diff.slice(0, 8000);
          }
          // (a) Extract doc name from content (e.g. "# Nugget: Auth Module" → "Auth Module")
          const titleMatch = body.match(/^#\s+(?:Nugget|Process|Tool|Context):\s*(.+)$/m);
          const docName = titleMatch ? titleMatch[1].trim() : docId;

          // (b) If git diff returned nothing, generate an in-process diff
          if (!diff && beforeContent !== null && beforeContent !== body) {
            const relPath = path.relative(path.dirname(lassoDir), filePath);
            diff = generateInProcessDiff(beforeContent, body, relPath);
            if (diff && diff.length > 8000) diff = diff.slice(0, 8000);
          }

          const queueData = updateQueue.load(lassoDir);
          updateQueue.addItem(queueData, {
            docId,
            docName,
            direction: 'doc-leads',
            docDate: new Date().toISOString(),
            docDiff: diff || null,
            changedFiles: [],
          });
          updateQueue.save(lassoDir, queueData);

          // Record human revision so lasso update does not auto-resolve this doc-leads item
          const historyData = docHistory.load(lassoDir);
          docHistory.recordRevision(historyData, docId, {
            author: 'human',
            source: 'browser',
            summary: 'Edited in Lasso Browse',
          });
          docHistory.save(lassoDir, historyData);
        }
      }

      const response = { ok: true, tracked: !!docId, docId: docId || undefined };
      if (!docId && debugPayload && process.env[BROWSE_DEBUG_ENV]) {
        response.debug = { rel: debugPayload.rel, reason: debugPayload.reason };
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(response));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
  });
}

function handleCascadePreview(req, res, lassoDir) {
  let docId;
  try {
    const url = new URL(req.url || '', 'http://localhost');
    docId = url.searchParams.get('docId');
  } catch (_) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid request' }));
    return;
  }

  if (!docId || !/^[nptc]-[a-z0-9]{6}$/.test(docId)) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid or missing docId' }));
    return;
  }

  try {
    const graph = cascade.buildDocGraph(lassoDir);
    const entry = graph.get(docId);
    if (!entry) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ docId, name: null, referencedBy: [] }));
      return;
    }

    const referencedBy = [];
    for (const refId of entry.referencedBy) {
      const refEntry = graph.get(refId);
      if (refEntry) {
        referencedBy.push({ id: refId, name: refEntry.name, type: refEntry.type });
      }
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ docId, name: entry.name, referencedBy }));
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}

function handlePlansApi(res, lassoDir) {
  const plansDir = path.join(lassoDir, 'plans');
  const plans = [];

  if (!fs.existsSync(plansDir)) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ plans }));
    return;
  }

  let entries;
  try {
    entries = fs.readdirSync(plansDir);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
    return;
  }

  const mdFiles = entries.filter(function (f) { return f.endsWith('.md'); });
  for (const file of mdFiles) {
    const filePath = path.join(plansDir, file);
    const relPath = 'plans/' + file;
    let name = file.replace(/\.md$/, '');
    let status = 'pending';

    try {
      const content = fs.readFileSync(filePath, { encoding: 'utf8', flag: 'r' }).slice(0, 1024);
      const firstLine = content.split('\n')[0] || '';
      const nameMatch = firstLine.match(/^#\s+Plan:\s*(.+)$/);
      if (nameMatch) name = nameMatch[1].trim();
      const statusMatch = content.match(/>\s*\*\*Status:\*\*\s*(pending|done)/);
      if (statusMatch) status = statusMatch[1];
    } catch (_) {}

    plans.push({ path: relPath, name: name, status: status });
  }

  plans.sort(function (a, b) { return b.path.localeCompare(a.path); });

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ plans }));
}

function handleRevisionsApi(res, lassoDir) {
  const revisionsDir = path.join(lassoDir, 'revisions');
  const revisions = [];

  if (!fs.existsSync(revisionsDir)) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ revisions }));
    return;
  }

  let entries;
  try {
    entries = fs.readdirSync(revisionsDir);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
    return;
  }

  // Only top-level .md files (not subdirs like backup/)
  const mdFiles = entries.filter(function (f) {
    return f.endsWith('.md') && !f.includes('/');
  });
  for (const file of mdFiles) {
    const filePath = path.join(revisionsDir, file);
    const relPath = 'revisions/' + file;
    let name = file.replace(/\.md$/, '');
    let status = 'pending';

    try {
      const content = fs.readFileSync(filePath, { encoding: 'utf8', flag: 'r' }).slice(0, 1024);
      const firstLine = content.split('\n')[0] || '';
      const nameMatch = firstLine.match(/^#\s+Revision Plan\s*$/);
      if (nameMatch) name = 'Revision Plan';
      const statusMatch = content.match(/>\s*\*\*Status:\*\*\s*(pending|done)/);
      if (statusMatch) status = statusMatch[1];
    } catch (_) {}

    revisions.push({ path: relPath, name: name, status: status });
  }

  revisions.sort(function (a, b) { return b.path.localeCompare(a.path); });

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ revisions }));
}

const DOC_DIR_TO_TYPE = {
  nuggets: { docType: 'nugget', prefix: 'n' },
  processes: { docType: 'process', prefix: 'p' },
  tools: { docType: 'tool', prefix: 't' },
  contexts: { docType: 'context', prefix: 'c' },
};

function handleDraftsApi(res, lassoDir) {
  const drafts = [];
  try {
    const docFiles = parseMarkdown.discoverAllDocFiles(lassoDir);
    for (const [dirName, filePaths] of Object.entries(docFiles)) {
      const meta = DOC_DIR_TO_TYPE[dirName];
      if (!meta) continue;
      for (const filePath of filePaths) {
        const status = statusMod.readDocumentStatus(filePath);
        if (status.toLowerCase() !== 'draft') continue;
        const parsed = parseMarkdown.parseDocument(filePath, meta.docType);
        const id = parsed && parsed.id ? parsed.id : (function () {
          const base = path.basename(filePath, '.md');
          return /^[nptc]-[a-z0-9]{6}$/.test(base) ? base : null;
        })();
        if (!id) continue;
        const relPath = path.relative(lassoDir, filePath).split(path.sep).join('/');
        drafts.push({
          path: relPath,
          name: (parsed && (parsed.name || parsed.id)) || id,
          id: id,
          type: meta.prefix,
        });
      }
    }
    drafts.sort(function (a, b) {
      const na = (a.name || a.id || '').toLowerCase();
      const nb = (b.name || b.id || '').toLowerCase();
      return na.localeCompare(nb, undefined, { sensitivity: 'base' }) || (a.path || '').localeCompare(b.path || '');
    });
  } catch (_) {
    // Return empty list on any error
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ drafts }));
}

const CREATE_DOC_TYPE_META = {
  nugget: { template: 'NUGGET_TEMPLATE.md', namePlaceholder: '{NUGGET_NAME}', prefix: 'n' },
  process: { template: 'PROCESS_TEMPLATE.md', namePlaceholder: '{PROCESS_NAME}', prefix: 'p' },
  tool: { template: 'TOOL_TEMPLATE.md', namePlaceholder: '{TOOL_NAME}', prefix: 't' },
  context: { template: 'CONTEXT_TEMPLATE.md', namePlaceholder: '{CONTEXT_NAME}', prefix: 'c' },
};

const ID_CHARS = 'abcdefghijkmnpqrstuvwxyz23456789';

/**
 * Strip template placeholder content so new documents start empty (or with table headers only).
 * - Keywords: clear {keyword1, keyword2} from metadata
 * - Body sections: for tables keep header + separator only; for text sections clear {...} placeholder lines
 */
function stripPlaceholderContent(content) {
  // Clear keywords and category placeholders in metadata block
  content = content.replace(/>\s*\*\*Keywords:\*\*\s*\{[^}]*\}/g, '> **Keywords:** ');
  content = content.replace(/>\s*\*\*Category:\*\*\s*\{[^}]*\}/g, '> **Category:** ');

  const lines = content.split('\n');
  let inBody = false;
  let bodyStart = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) {
      inBody = true;
      bodyStart = i;
      break;
    }
  }
  if (!inBody) return content;

  const head = lines.slice(0, bodyStart).join('\n');
  const body = lines.slice(bodyStart);

  const out = [];
  let i = 0;
  while (i < body.length) {
    const line = body[i];
    // Split on ## and ### so subsections (e.g. ### Decisions, ### Constraints) are stripped correctly
    if (/^#{2,3}\s/.test(line)) {
      out.push(line);
      i++;
      const sectionLines = [];
      while (i < body.length && !/^#{2,3}\s/.test(body[i])) {
        sectionLines.push(body[i]);
        i++;
      }
      const processed = processSection(sectionLines);
      if (processed.length) out.push(processed.join('\n'));
      continue;
    }
    i++;
  }

  return head + '\n' + out.join('\n');
}

function processSection(sectionLines) {
  const hasTableSep = sectionLines.some(function (l) { return /^\|[\s\-:]+\|/.test(l); });
  if (hasTableSep) {
    const result = [];
    for (const l of sectionLines) {
      if (/^\|[\s\-:]+\|/.test(l)) {
        result.push(l);
        continue;
      }
      if (!/^\|/.test(l)) {
        result.push(l);
        continue;
      }
      const cells = l.split('|').map(function (c) { return c.trim(); }).filter(Boolean);
      // Strip row if any cell is a placeholder (e.g. Decisions: {decision} | {why chosen} | date | {DATE or "N/A"})
      const anyPlaceholder = cells.some(function (c) { return /^\{[^}]*\}$/.test(c.trim()); });
      if (!anyPlaceholder) result.push(l);
    }
    return result;
  }
  return sectionLines.map(function (l) {
    if (/^\s*$/.test(l)) return l;
    if (/^\s*[\-\*]\s*\{[^}]*\}\s*$/.test(l)) return '';
    if (/^\s*\{[^}]*\}\s*$/.test(l)) return '';
    return l;
  });
}

function generateDocId(prefix) {
  let id = prefix + '-';
  for (let i = 0; i < 6; i++) {
    id += ID_CHARS.charAt(Math.floor(Math.random() * ID_CHARS.length));
  }
  return id;
}

function handleCreateDocument(req, res, lassoDir) {
  readBodyWithLimit(req, res, MAX_REQUEST_BODY_BYTES, function (body) {
    let payload;
    try {
      payload = JSON.parse(body || '{}');
    } catch (_) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Invalid JSON' }));
      return;
    }

    const title = typeof payload.title === 'string' ? payload.title.trim() : '';
    const type = payload.type;

    if (!title) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Title is required' }));
      return;
    }

    const meta = CREATE_DOC_TYPE_META[type];
    if (!meta) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Invalid type. Use nugget, process, tool, or context.' }));
      return;
    }

    const dirName = type + 's';
    const dirPath = path.join(lassoDir, dirName);
    let docId;
    let docPath;
    const maxAttempts = 10;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      docId = generateDocId(meta.prefix);
      docPath = path.join(dirPath, docId + '.md');
      if (!fs.existsSync(docPath)) break;
      if (attempt === maxAttempts - 1) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Could not generate unique ID; try again.' }));
        return;
      }
    }

    const templatePath = path.join(lassoDir, 'templates', meta.template);
    if (!fs.existsSync(templatePath)) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Template not found: ' + meta.template }));
      return;
    }

    let content;
    try {
      content = fs.readFileSync(templatePath, 'utf8');
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
      return;
    }

    const idPlaceholder = '{' + meta.prefix + '-XXXXXX}';
    const dateStr = new Date().toISOString().slice(0, 10);

    content = content
      .replace(meta.namePlaceholder, title)
      .replace(idPlaceholder, docId)
      .replace(/\{DATE\}/g, dateStr);
    content = stripPlaceholderContent(content);

    // Browser-created docs start as draft so they don't affect dynamic context until ready.
    content = content.replace(/\*\*Status:\*\*\s*active/, '**Status:** draft');

    try {
      if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
      }
      fs.writeFileSync(docPath, content, 'utf8');
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
      return;
    }

    try {
      rebuild.rebuildManifestTables(lassoDir);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Document created but manifest rebuild failed: ' + err.message }));
      return;
    }

    const relativePath = dirName + path.sep + docId + '.md';
    const pathForApi = relativePath.split(path.sep).join('/');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, path: pathForApi, id: docId }));
  });
}

/**
 * Replace references to a deleted document in markdown content.
 * Inside mermaid blocks: use plain text "Deleted: DocName" so the diagram still renders
 * (no doc id, no brackets that would break Mermaid syntax).
 * Elsewhere: use [deleted: DocName (id)].
 *
 * @param {string} content - Full document markdown
 * @param {string} docId - Deleted document ID (e.g. n-v7k3)
 * @param {string} docName - Deleted document display name
 * @returns {string} - Updated content
 */
function replaceDeletedRefInContent(content, docId, docName) {
  const idPattern = new RegExp('\\b' + docId.replace('-', '\\-') + '\\b', 'g');
  const replacementProse = '[deleted: ' + docName + ' (' + docId + ')]';
  const replacementMermaid = 'Deleted: ' + docName;

  // First replace inside mermaid blocks so diagram syntax stays valid
  const mermaidBlockRe = /```mermaid\s*\n([\s\S]*?)\n```/g;
  content = content.replace(mermaidBlockRe, function (full, inner) {
    return '```mermaid\n' + inner.replace(idPattern, replacementMermaid) + '\n```';
  });
  // Then replace any remaining docId (prose only)
  return content.replace(idPattern, replacementProse);
}

function handleDelete(req, res, filePath, baseDir, lassoDir) {
  const docId = extractDocId(filePath, lassoDir);
  const planPath = isPlanPath(filePath, lassoDir);
  const revisionPath = isRevisionPath(filePath, lassoDir);

  if (!docId && !planPath && !revisionPath) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'Only Lasso document files, plan files, or revision files can be deleted' }));
    return;
  }

  if (!fs.existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'File not found' }));
    return;
  }

  if (planPath) {
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      const firstLine = content.split('\n')[0] || '';
      const nameMatch = firstLine.match(/^#\s+Plan:\s*(.+)$/);
      const planName = nameMatch ? 'Plan: ' + nameMatch[1].trim() : firstLine || path.basename(filePath, '.md');
      fs.unlinkSync(filePath);
      const relPath = path.relative(lassoDir, filePath).split(path.sep).join('/');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, deleted: relPath, name: planName }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
    return;
  }

  if (revisionPath) {
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      const firstLine = content.split('\n')[0] || '';
      const revName = firstLine.replace(/^#\s+/, '').trim() || path.basename(filePath, '.md');
      fs.unlinkSync(filePath);
      const relPath = path.relative(lassoDir, filePath).split(path.sep).join('/');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, deleted: relPath, name: revName }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
    return;
  }

  try {
    // Read doc content to extract name for replacement text
    const content = fs.readFileSync(filePath, 'utf8');
    const titleMatch = content.match(/^#\s+(?:Nugget|Process|Tool|Context):\s*(.+)$/m);
    const docName = titleMatch ? titleMatch[1].trim() : docId;

    // Build cascade graph, find referencing docs
    const graph = cascade.buildDocGraph(lassoDir);
    const entry = graph.get(docId);
    const referencingIds = entry ? [...entry.referencedBy] : [];

    // Delete the .md file from disk
    fs.unlinkSync(filePath);

    // If nugget: clean up refs.json (skip in no sync mode)
    if (docId.startsWith('n-') && !isNoSync(lassoDir)) {
      const refs = refsJson.load(lassoDir);
      refsJson.removeNuggetRefs(refs, docId);
      refsJson.save(lassoDir, refs);
    }

    // Clean up doc-history.json
    const history = docHistory.load(lassoDir);
    docHistory.removeDocument(history, docId);
    docHistory.save(lassoDir, history);

    const queueData = updateQueue.load(lassoDir);
    updateQueue.resolveItem(queueData, docId, 'doc-removed');
    updateQueue.save(lassoDir, queueData);

    // Update referencing docs: replace ID with deleted placeholder (Mermaid-safe inside diagrams)
    const refsUpdated = [];

    for (const refId of referencingIds) {
      const refEntry = graph.get(refId);
      if (!refEntry) continue;

      const typeMeta = { n: 'nuggets', p: 'processes', t: 'tools', c: 'contexts' };
      const refDir = typeMeta[refId.charAt(0)];
      if (!refDir) continue;

      const refPath = path.join(lassoDir, refDir, refId + '.md');
      if (!fs.existsSync(refPath)) continue;

      const refContent = fs.readFileSync(refPath, 'utf8');
      const updatedContent = replaceDeletedRefInContent(refContent, docId, docName);

      if (updatedContent !== refContent) {
        fs.writeFileSync(refPath, updatedContent, 'utf8');
        const queueData = updateQueue.load(lassoDir);
        updateQueue.addItem(queueData, {
          docId: refId,
          docName: refEntry.name || refId,
          direction: 'doc-leads',
          docDate: new Date().toISOString(),
          docDiff: null,
          changedFiles: [],
        });
        updateQueue.save(lassoDir, queueData);
        refsUpdated.push({ id: refId, name: refEntry.name });
      }
    }

    // Rebuild MANIFEST.md
    rebuild.rebuildManifestTables(lassoDir);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, deleted: docId, name: docName, refsUpdated }));
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: err.message }));
  }
}

function handleToggleDraft(req, res, lassoDir) {
  readBodyWithLimit(req, res, MAX_REQUEST_BODY_BYTES, function (body) {
    let payload;
    try {
      payload = JSON.parse(body || '{}');
    } catch (_) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Invalid JSON' }));
      return;
    }

    const docId = payload.docId;
    if (!docId || !/^[nptc]-[a-z0-9]{6}$/.test(docId)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Invalid or missing docId' }));
      return;
    }

    // Resolve doc file path
    const typeDir = { n: 'nuggets', p: 'processes', t: 'tools', c: 'contexts' }[docId.charAt(0)];
    if (!typeDir) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Unknown doc type prefix' }));
      return;
    }
    const docPath = path.join(lassoDir, typeDir, docId + '.md');
    if (!fs.existsSync(docPath)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Document not found' }));
      return;
    }

    try {
      const oldStatus = statusMod.readDocumentStatus(docPath);

      if (oldStatus === 'draft') {
        // draft → active
        statusMod.updateDocumentStatus(docPath, 'active');

        // Rebuild MANIFEST (doc now appears in tables)
        rebuild.rebuildManifestTables(lassoDir);

        // Create a doc-leads queue item (treat as fresh content needing sync)
        const queueData = updateQueue.load(lassoDir);
        const titleMatch = fs.readFileSync(docPath, 'utf8').match(/^#\s+(?:Nugget|Process|Tool|Context):\s*(.+)$/m);
        const docName = titleMatch ? titleMatch[1].trim() : docId;
        updateQueue.addItem(queueData, {
          docId,
          docName,
          direction: 'doc-leads',
          docDate: new Date().toISOString(),
          docDiff: null,
          changedFiles: [],
        });
        updateQueue.save(lassoDir, queueData);

        // Mark all assertions for this doc as unvalidated
        try {
          const assertionsPath = path.join(lassoDir, 'assertions.json');
          if (fs.existsSync(assertionsPath)) {
            const assertionsData = JSON.parse(fs.readFileSync(assertionsPath, 'utf8'));
            const docAssertionIds = (assertionsData.byDoc && assertionsData.byDoc[docId]) || [];
            let changed = false;
            for (const aId of docAssertionIds) {
              if (assertionsData.assertions[aId]) {
                assertionsData.assertions[aId].status = 'unvalidated';
                changed = true;
              }
            }
            if (changed) {
              fs.writeFileSync(assertionsPath, JSON.stringify(assertionsData, null, 2) + '\n', 'utf8');
            }
          }
        } catch (_) {}

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, docId, oldStatus, newStatus: 'active' }));
      } else {
        // active/pending-review/conflict → draft
        statusMod.updateDocumentStatus(docPath, 'draft');

        // Rebuild MANIFEST (doc disappears from tables)
        rebuild.rebuildManifestTables(lassoDir);

        // Auto-resolve any pending queue items for this docId
        const queueData = updateQueue.load(lassoDir);
        let resolved = false;
        for (const item of queueData.items) {
          if (item.docId === docId && item.status !== 'resolved') {
            updateQueue.resolveItem(queueData, item.id, 'doc-drafted');
            resolved = true;
          }
        }
        if (resolved) updateQueue.save(lassoDir, queueData);

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, docId, oldStatus, newStatus: 'draft' }));
      }
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
  });
}

function openBrowser(url) {
  try {
    const platform = process.platform;
    if (platform === 'darwin') {
      execFileSync('open', [url]);
    } else if (platform === 'win32') {
      execFileSync('cmd', ['/c', 'start', '', url]);
    } else {
      execFileSync('xdg-open', [url]);
    }
  } catch (e) {
    // Silently fail -- user can open the URL manually
  }
}

module.exports = { run, extractDocId, isPlanPath, isRevisionPath, stripPlaceholderContent, processSection, generateDocId, replaceDeletedRefInContent };
