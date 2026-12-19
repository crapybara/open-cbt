import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { parseStudyMarkdown, contentError } from './markdown.js';

const root = path.resolve(process.env.STUDY_DATA_DIR || 'data');
export const cbtDir = path.join(root, 'content/question-banks');
export const flashcardDir = path.join(root, 'content/flashcards');
export const databasePath = path.join(root, 'app.db');
const dirs = { cbt: cbtDir, flashcards: flashcardDir };
const cache = new Map();
let ready = false;
let db;

/** Validate safe single-level Markdown filenames to prevent path traversal. */
export function safeMarkdownFilename(name) {
  return name.length <= 160 && /^[\p{L}\p{N} _().-]+\.md$/u.test(name);
}

function ensureStorage() {
  if (ready) return;
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true });
  ready = true;
  // Import loose study Markdown files in root once on first startup.
  for (const file of fs.readdirSync('.', { withFileTypes: true })) {
    if (!file.isFile() || !safeMarkdownFilename(file.name) || /^(readme|skill|license)\.md$/i.test(file.name)) continue;
    try {
      const source = fs.readFileSync(file.name, 'utf8');
      writeDocument(file.name, parseStudyMarkdown(source), source);
    } catch { /* Non-study Markdown and existing collections are left alone. */ }
  }
}

function files(type) {
  ensureStorage();
  return fs.readdirSync(dirs[type]).filter(name => /\.md$/i.test(name));
}

/** Return counts of stored CBT banks, rapid-eligible banks, and flashcard decks. */
export function libraryCounts() {
  const cbt = files('cbt').length;
  return { cbt, rapid: cbt, flashcards: files('flashcards').length };
}

function describe(type, filename) {
  const file = path.join(dirs[type], filename);
  try {
    if (!safeMarkdownFilename(filename)) throw new Error('Rename this file to a simple .md filename.');
    const stat = fs.statSync(file);
    const stamp = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    const entry = cache.get(file);
    if (entry?.stamp === stamp) return entry.summary;
    const doc = parseStudyMarkdown(fs.readFileSync(file, 'utf8'));
    if (doc.type !== type) throw new Error(`Expected ${type} content in this folder.`);
    const summary = { title: doc.title, description: doc.description, count: (doc.questions ?? doc.cards).length };
    // Store detached metadata only so cached entries never retain source file buffers.
    const serialized = JSON.stringify(summary);
    if (serialized.length < 4096 && (entry || cache.size < 512)) {
      cache.set(file, { stamp, summary: JSON.parse(serialized) });
    }
    return summary;
  } catch (error) {
    return { title: filename, count: 0, error: contentError(error) };
  }
}

/** List library collections with parsed metadata, item counts, and exam tags. */
export function getLibrary(types = ['cbt', 'flashcards']) {
  const tags = getDatabase().prepare('SELECT collection_id, exam_tag FROM collection_tags').all();
  const byId = new Map(tags.map(t => [t.collection_id, t.exam_tag]));
  return types.flatMap(type => files(type).sort((a, b) => a.localeCompare(b)).map(filename => {
    const id = `${type}:${filename}`;
    return { id, type, filename, examTag: byId.get(id) ?? '', ...describe(type, filename) };
  }));
}

/** Resolve an existing collection ID to its verified file path, or null. */
export function documentPath(id) {
  const match = /^(cbt|flashcards):(.+)$/.exec(id);
  if (!match || !safeMarkdownFilename(match[2])) return null;
  ensureStorage();
  const file = path.join(dirs[match[1]], match[2]);
  return fs.statSync(file, { throwIfNoEntry: false })?.isFile() ? file : null;
}

/** Load and parse a collection along with its SHA-256 revision token. */
export function getDocument(id) {
  const file = documentPath(id);
  if (!file) return null;
  const source = fs.readFileSync(file, 'utf8');
  const document = parseStudyMarkdown(source);
  if (!id.startsWith(`${document.type}:`)) return null;
  return { document, revision: createHash('sha256').update(source).digest('hex') };
}

/** Atomically write or replace a validated study Markdown file on disk. */
export function writeDocument(filename, document, source, replace = false) {
  if (!safeMarkdownFilename(filename)) throw new Error('Invalid filename.');
  ensureStorage();
  const target = path.join(dirs[document.type], filename);
  const temporary = path.join(dirs[document.type], `.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporary, source, { flag: 'wx', mode: 0o664 });
    if (replace) fs.renameSync(temporary, target);
    else fs.linkSync(temporary, target);
    cache.delete(target);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

/** Delete a collection Markdown file and clear its tag. */
export function deleteDocument(id) {
  const file = documentPath(id);
  if (!file) return false;
  fs.unlinkSync(file);
  cache.delete(file);
  setExamTag(id, '');
  return true;
}

/** Open or return the initialized SQLite database connection. */
export function getDatabase() {
  if (db?.isOpen) return db;
  ensureStorage();
  db = new DatabaseSync(databasePath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, bank_id TEXT NOT NULL, bank_title TEXT NOT NULL,
      completed_at TEXT NOT NULL, duration_seconds INTEGER NOT NULL, total INTEGER NOT NULL,
      correct INTEGER NOT NULL, incorrect INTEGER NOT NULL, unanswered INTEGER NOT NULL, selections_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS collection_tags (collection_id TEXT PRIMARY KEY, exam_tag TEXT NOT NULL DEFAULT '');
  `);
  const columns = db.prepare('PRAGMA table_info(attempts)').all();
  for (const [name, value] of Object.entries({ mode: 'cbt', exam_tag: '', mistakes_json: '[]' })) {
    if (!columns.some(c => c.name === name)) db.exec(`ALTER TABLE attempts ADD COLUMN ${name} TEXT NOT NULL DEFAULT '${value}'`);
  }
  return db;
}

/** Close the open SQLite database connection if active. */
export function closeDatabase() {
  if (db?.isOpen) db.close();
}

/** Persist or clear the exam tag associated with a collection ID. */
export function setExamTag(id, tag) {
  const conn = getDatabase();
  if (tag) conn.prepare('INSERT OR REPLACE INTO collection_tags (collection_id, exam_tag) VALUES (?, ?)').run(id, tag);
  else conn.prepare('DELETE FROM collection_tags WHERE collection_id = ?').run(id);
}
