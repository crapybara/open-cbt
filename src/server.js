import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ContentError, contentError, normalizeSource, parseStudyMarkdown } from './markdown.js';
import {
  closeDatabase, deleteDocument, documentPath, getDatabase, getDocument, getLibrary,
  libraryCounts, safeMarkdownFilename, setExamTag, writeDocument,
} from './storage.js';
import { AttemptScoringError, clearAttempts, deleteAttempt, progress, scoreAttempt } from './study.js';
import { renderDashboard, renderLibrary, renderStudy } from './views.js';

const maxBytes = 2 * 1024 * 1024;
const maxBodyBytes = maxBytes + 64 * 1024;
const publicAssets = {
  '/logo.png': ['logo.png', 'image/png'],
  '/app.css': ['app.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
};
const pageInt = value => Math.max(0, Math.min(1e8, Math.trunc(Number(value)) || 0));

const sendJson = (res, data, status = 200) => {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
};
const fail = (res, error, status = 400, code) => sendJson(res, { error, code }, status);
const sendHtml = (res, html, status = 200) => {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html) });
  res.end(html);
};

async function readBodyBuffer(req, limit = maxBodyBytes) {
  const length = Number(req.headers['content-length']);
  if (Number.isFinite(length) && length > limit) throw Object.assign(new Error('Payload too large.'), { status: 413 });
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw Object.assign(new Error('Payload too large.'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req) {
  const raw = await readBodyBuffer(req, maxBodyBytes);
  const body = JSON.parse(raw.toString('utf8'));
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw Object.assign(new Error('Invalid request.'), { status: 400 });
  return body;
}

async function handleUpload(req, res) {
  let filename = '';
  try {
    let source;
    let replace;
    if (req.headers['content-type']?.includes('application/json')) {
      const body = await readJsonBody(req);
      filename = String(body.filename || '').trim();
      replace = body.replace === true || body.replace === 'true';
      source = typeof body.content === 'string' ? body.content : '';
    } else {
      const buf = await readBodyBuffer(req, maxBodyBytes);
      const form = await new Response(buf, { headers: { 'content-type': req.headers['content-type'] || '' } }).formData();
      const file = form.get('file');
      if (!file || typeof file === 'string') return fail(res, 'Choose a Markdown or JSON file.');
      if (file.size > maxBytes) return fail(res, 'Files must be 2 MB or smaller.', 413);
      filename = file.name;
      replace = form.get('replace') === 'true';
      try { source = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()); }
      catch { return fail(res, 'The file must be valid UTF-8 text.'); }
    }
    const name = filename.replace(/\.json$/i, '.md');
    if (!safeMarkdownFilename(name)) return fail(res, 'Use a simple .md or .json filename.');
    if (!source.trim()) return fail(res, 'The selected file is empty.');
    if (Buffer.byteLength(source) > maxBytes) return fail(res, 'Files must be 2 MB or smaller.', 413);
    source = normalizeSource(source);
    if (Buffer.byteLength(source) > maxBytes) return fail(res, 'Files must be 2 MB or smaller.', 413);
    const doc = parseStudyMarkdown(source);
    const other = doc.type === 'cbt' ? 'flashcards' : 'cbt';
    if (documentPath(`${other}:${name}`)) return fail(res, 'Another collection type uses this name.', 409, 'type-conflict');
    writeDocument(name, doc, source, replace);
    sendJson(res, { ok: true, title: doc.title, type: doc.type, count: (doc.questions ?? doc.cards).length });
  } catch (error) {
    if (error instanceof ContentError) return fail(res, `${filename}: ${contentError(error)}`, 422);
    if (error?.code === 'EEXIST') return fail(res, 'Collection already exists.', 409, 'duplicate');
    if (error?.status === 413) return fail(res, 'Files must be 2 MB or smaller.', 413);
    if (error instanceof SyntaxError || error instanceof TypeError || error?.status === 400) return fail(res, 'Invalid upload request.');
    return fail(res, 'Could not store this file.', 500);
  }
}

async function handleSession(req, res, type) {
  const body = await readJsonBody(req);
  const cards = type === 'flashcards';
  const id = cards ? body.collectionId : body.bankId;
  const ids = cards ? body.cardIds : body.questionIds;
  const answers = cards ? body.ratings : body.answers;
  const mode = cards ? 'flashcards' : (body.mode === undefined ? 'cbt' : body.mode);
  if (!cards && mode !== 'cbt' && mode !== 'rapid') return fail(res, 'Study mode is invalid.');
  if (typeof id !== 'string' || !Array.isArray(ids) || !answers || typeof answers !== 'object' || Array.isArray(answers)) {
    return fail(res, 'Session data is incomplete.');
  }
  const loaded = getDocument(id);
  if (!loaded || loaded.document.type !== type) return fail(res, 'Collection not found.', 404);
  if (body.revision !== loaded.revision) return fail(res, 'Collection changed. This session was not saved.', 409);
  const doc = loaded.document;
  const { selections, ...score } = scoreAttempt(doc.questions ?? doc.cards, ids, answers);
  const duration = typeof body.durationSeconds === 'number' && Number.isInteger(body.durationSeconds)
    ? Math.min(86400, Math.max(0, body.durationSeconds))
    : 0;
  const result = getDatabase().prepare(`INSERT INTO attempts
    (bank_id, bank_title, completed_at, duration_seconds, total, correct, incorrect, unanswered, selections_json, mode, exam_tag, mistakes_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT exam_tag FROM collection_tags WHERE collection_id=?), ''), ?)`)
    .run(id, doc.title, new Date().toISOString(), duration, score.total, score.correct, score.incorrect, score.unanswered,
      JSON.stringify(selections), mode, id, JSON.stringify(score.mistakes));
  sendJson(res, { ok: true, attemptId: Number(result.lastInsertRowid), ...score });
}

const libraryMode = { '/question-banks': 'cbt', '/flashcards': 'flashcards', '/rapid-quiz': 'rapid' };

/** Create the HTTP request listener handling pages, static assets, and JSON APIs. */
export function createRequestHandler(publicDir = path.resolve('public')) {
  return async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const { pathname, searchParams } = url;

      if (req.method === 'GET' && Object.hasOwn(publicAssets, pathname)) {
        const [file, type] = publicAssets[pathname];
        const data = fs.readFileSync(path.join(publicDir, file));
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'public, max-age=300' });
        return res.end(data);
      }

      if (req.method === 'GET') {
        const counts = () => ({ ...libraryCounts(), progress: 0 });
        if (pathname === '/') {
          const historyPage = pageInt(searchParams.get('history'));
          const reviewPage = pageInt(searchParams.get('review'));
          const examTag = searchParams.get('tag') || '';
          const bankId = searchParams.get('bank') || '';
          const stats = progress(getDatabase(), { historyPage, reviewPage, examTag, bankId });
          const library = getLibrary().filter(item => !item.error);
          return sendHtml(res, renderDashboard({ stats, library, historyPage, reviewPage, examTag, bankId, counts: counts() }));
        }
        if (Object.hasOwn(libraryMode, pathname)) {
          const mode = libraryMode[pathname];
          const items = getLibrary([mode === 'flashcards' ? 'flashcards' : 'cbt']);
          return sendHtml(res, renderLibrary({ mode, items, counts: counts() }));
        }
        const studyMatch = /^\/study\/(cbt|flashcards|rapid)\/([^/]+)$/.exec(pathname);
        if (studyMatch) {
          const mode = studyMatch[1];
          const cards = mode === 'flashcards';
          let id = '';
          let loaded = null;
          try {
            id = decodeURIComponent(studyMatch[2]);
            loaded = getDocument(id);
          } catch { /* Unreadable collections render the unavailable view with 404. */ }
          const doc = loaded?.document;
          const items = doc && doc.type === (cards ? 'flashcards' : 'cbt') ? (doc.questions ?? doc.cards) : null;
          const target = searchParams.get('item');
          const pool = target && items ? items.filter(item => item.id === target) : items;
          const status = pool?.length ? 200 : 404;
          return sendHtml(res, renderStudy({ id, mode, title: doc?.title, revision: loaded?.revision, pool, target, counts: counts() }), status);
        }
        return sendHtml(res, '<h1>Not found</h1>', 404);
      }

      if (req.method === 'POST') {
        if (pathname === '/api/upload') return await handleUpload(req, res);
        if (pathname === '/api/attempts') return await handleSession(req, res, 'cbt');
        if (pathname === '/api/card-sessions') return await handleSession(req, res, 'flashcards');
        if (pathname === '/api/tags') {
          const { collectionId, examTag } = await readJsonBody(req);
          if (typeof collectionId !== 'string' || typeof examTag !== 'string') return fail(res, 'Invalid tag data.');
          if (!documentPath(collectionId)) return fail(res, 'Collection not found.', 404);
          const tag = examTag.trim().replace(/\s+/g, ' ');
          if (tag.length > 40) return fail(res, 'Exam tags must be 40 characters or shorter.');
          setExamTag(collectionId, tag);
          return sendJson(res, { ok: true, examTag: tag });
        }
        if (pathname === '/api/files/delete') {
          const { id } = await readJsonBody(req);
          if (typeof id !== 'string') return fail(res, 'Missing collection identifier.');
          return deleteDocument(id) ? sendJson(res, { ok: true }) : fail(res, 'Collection not found.', 404);
        }
        if (pathname === '/api/attempts/delete') {
          const { id } = await readJsonBody(req);
          if (typeof id !== 'number' || !Number.isInteger(id) || id < 1) return fail(res, 'Invalid attempt identifier.');
          return deleteAttempt(getDatabase(), id) ? sendJson(res, { ok: true }) : fail(res, 'Attempt not found.', 404);
        }
        if (pathname === '/api/attempts/clear') {
          const { examTag = '', bankId = '' } = await readJsonBody(req);
          if (typeof examTag !== 'string' || typeof bankId !== 'string') return fail(res, 'Invalid filter.');
          const deleted = clearAttempts(getDatabase(), { examTag, bankId });
          return sendJson(res, { ok: true, deleted });
        }
        return fail(res, 'Not found.', 404);
      }

      res.writeHead(405).end('Method Not Allowed');
    } catch (error) {
      if (error instanceof AttemptScoringError) return fail(res, error.message, error.status);
      if (error instanceof SyntaxError) return fail(res, 'Invalid JSON.');
      if (error?.status) return fail(res, error.message, error.status);
      return fail(res, 'Could not complete request.', 500);
    }
  };
}

/** Start the HTTP server on configured HOST and PORT and attach shutdown handlers. */
export function startServer() {
  const host = process.env.HOST || '0.0.0.0';
  const port = Number(process.env.PORT || 4321);
  const server = http.createServer(createRequestHandler());
  server.listen(port, host, () => {
    console.log(`OpenCBT listening on http://${host}:${port}`);
  });
  const shutdown = () => {
    server.close(() => {
      closeDatabase();
      process.exit(0);
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer();
}
