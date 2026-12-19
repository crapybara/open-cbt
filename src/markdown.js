import { parse as parseYaml } from 'yaml';

/** Validation error carrying an optional 1-based source line number. */
export class ContentError extends Error {
  constructor(message, line) {
    super(message);
    this.line = line;
  }
}

/** Format a parser or validation error with its line number when available. */
export function contentError(error) {
  const prefix = error instanceof ContentError && error.line ? `Line ${error.line}: ` : '';
  return prefix + (error instanceof Error ? error.message : 'Invalid study file.');
}

const clean = text => text.replace(/[ \t]+\n/g, '\n').trim();
const choice = /^\s*(?:[-*+]\s+)?(?:\(([a-z])\)|([a-z])[.)])\s*(.*)$/i;
const answerLine = /^\s*(?:\*\*)?(?:Correct\s+)?(?:Answer|Ans)\s*(?:\*\*)?\s*:\s*(?:\*\*)?/i;
const explanationLine = /^\s*(?:\*\*)?(?:Explanation|Rationale|Notes?)(?:\*\*)?\s*:\s*(?:\*\*)?/i;

function identifiers() {
  const used = new Map();
  return (text, explicit, line) => {
    const base = explicit
      || text.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 72)
      || 'item';
    if (explicit && used.has(base)) throw new ContentError(`Duplicate question identifier “${base}”.`, line);
    let id = base;
    let suffix = used.get(base) ?? 1;
    while (used.has(id)) id = `${base}-${++suffix}`;
    used.set(base, suffix);
    used.set(id, 1);
    return id;
  };
}

function metadata(source) {
  let meta;
  try {
    meta = parseYaml(source);
  } catch (error) {
    // Accept common unquoted titles/descriptions such as "Physics: Wave Optics".
    const fixed = source.replace(/^((?:title|description):[ \t]+)([^"'\n].*: .*)$/gm,
      (_, key, value) => key + JSON.stringify(value.trim()));
    try {
      if (source === fixed) throw error;
      meta = parseYaml(fixed);
    } catch {
      throw new ContentError(`Malformed YAML frontmatter: ${error.message}`, 2);
    }
  }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new ContentError('Frontmatter must be a YAML mapping.', 2);
  const { title, type, description, id } = meta;
  if (typeof title !== 'string' || !title.trim()) throw new ContentError('Frontmatter requires a non-empty title.', 2);
  if (type !== 'cbt' && type !== 'flashcards') throw new ContentError('Frontmatter type must be cbt or flashcards.', 2);
  if (description !== undefined && typeof description !== 'string') throw new ContentError('Description must be plain text.', 2);
  if (id !== undefined && (typeof id !== 'string' || !/^[\w.-]+$/.test(id))) throw new ContentError('Invalid frontmatter id.', 2);
  return { title: title.trim(), type, description };
}

function parseQuestion(heading, rows, line, identify) {
  const explicit = heading.match(/\s+\{#([\w.-]+)\}$/);
  const text = heading.slice(0, explicit?.index).trim();
  const first = rows.findIndex(row => choice.test(row));
  const intro = rows.slice(0, first).join('\n').trim();
  const title = text.replace(/^Q(?:uestion)?\s*\d+\s*[.:)-]?\s*/i, '').trim() || intro.split('\n')[0];
  if (!title) throw new ContentError('Question heading is empty.', line);
  if (first < 0) throw new ContentError(`Question “${title}” has no answer options.`, line);
  const end = rows.findIndex(row => answerLine.test(row));
  if (end < first || rows.some((row, i) => i > end && answerLine.test(row))) {
    throw new ContentError(`Question “${title}” must have exactly one Answer: line.`, line);
  }
  const options = [];
  for (let i = first; i < end; i++) {
    const match = rows[i].match(choice);
    if (match) {
      const key = (match[1] || match[2]).toUpperCase();
      if (options.some(o => o.key === key)) throw new ContentError(`Repeated option ${key}.`, line + i + 1);
      options.push({ key, text: match[3].trim() });
    } else if (rows[i].trim()) {
      const current = options.at(-1);
      current.text = `${current.text}\n${rows[i].trim()}`.trim();
    }
  }
  if (options.length < 2 || options.some(o => !o.text)) throw new ContentError('Provide at least two non-empty options.', line);
  const value = rows[end].replace(answerLine, '').replace(/\*\*$/, '').trim();
  const match = value.match(/^(?:Option\s+)?(?:\(([a-z])\)|\[([a-z])\]|([a-z]))(?=[.)\s:]|$)[.:)-]?\s*/i);
  if (!match) throw new ContentError('Use one option letter after Answer:.', line + end + 1);
  const answer = (match[1] || match[2] || match[3]).toUpperCase();
  if (!options.some(o => o.key === answer)) throw new ContentError(`Question “${title}” refers to missing option ${answer}.`, line + end + 1);
  const after = rows.slice(end + 1);
  const start = after.findIndex(row => explanationLine.test(row));
  const explanation = clean(after.slice(Math.max(start, 0)).join('\n').replace(explanationLine, '')) || value.slice(match[0].length);
  return {
    id: identify(title, explicit?.[1], line),
    prompt: clean([text, intro].join('\n')),
    options,
    answer,
    explanation: explanation || undefined,
  };
}

/** Normalize JSON study payloads into canonical Markdown before parsing and storage. */
export function normalizeSource(source) {
  const trimmed = source.trimStart();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('```')) return source;
  const input = trimmed.trimEnd().replace(/^```(?:json)?\s*\n/i, '').replace(/\n```$/, '').trim();
  if (!input.startsWith('{')) return source;
  let data;
  try {
    data = JSON.parse(input);
  } catch {
    throw new ContentError('Invalid JSON study file.', 1);
  }
  const cards = data.type === 'flashcards' || (!data.questions && (data.cards || data.flashcards));
  const items = cards ? data.cards ?? data.flashcards : data.questions;
  if (!Array.isArray(items) || !items.length) throw new ContentError('Provide a non-empty questions or cards array.');
  const title = (typeof data.title === 'string' && data.title.trim()) || 'Imported Study Bank';
  const lines = ['---', `title: ${JSON.stringify(title)}`, `type: ${cards ? 'flashcards' : 'cbt'}`];
  if (typeof data.description === 'string') lines.push(`description: ${JSON.stringify(data.description)}`);
  lines.push('---', '');
  for (const [i, item] of items.entries()) {
    if (!item || typeof item !== 'object') throw new ContentError(`Invalid item #${i + 1}.`);
    const id = typeof item.id === 'string' && /^[\w.-]+$/.test(item.id) ? ` {#${item.id}}` : '';
    if (cards) {
      lines.push(`## ${item.front || item.prompt || item.question || item.term || `Card ${i + 1}`}${id}`,
        '', String(item.back ?? item.answer ?? item.definition ?? ''), '');
      continue;
    }
    const prompt = String(item.prompt || item.question || item.text || `Question ${i + 1}`).split('\n');
    lines.push(`## ${prompt.shift()}${id}`, ...prompt, '');
    if (!item.options || typeof item.options !== 'object' || Object.keys(item.options).length > 26) {
      throw new ContentError('Provide between 2 and 26 options.');
    }
    for (const [index, opt] of Object.entries(item.options)) {
      const key = Array.isArray(item.options) ? String.fromCharCode(65 + Number(index)) : index;
      if (!/^[a-z]$/i.test(key)) throw new ContentError('Each option must have a single letter key.');
      if (typeof opt === 'string' && choice.test(opt) && Array.isArray(item.options)) lines.push(opt);
      else if (opt && typeof opt === 'object') {
        const letter = String(opt.key ?? opt.label ?? opt.letter ?? key);
        if (!/^[a-z]$/i.test(letter)) throw new ContentError('Each option must have a single letter key.');
        lines.push(`- ${letter}. ${opt.text ?? opt.value ?? opt.content ?? ''}`);
      } else lines.push(`- ${key}. ${opt ?? ''}`);
    }
    lines.push('', `Answer: ${item.answer ?? item.correctAnswer ?? item.correct ?? ''}`);
    if (item.explanation) lines.push('', `Explanation: ${item.explanation}`);
    lines.push('');
  }
  return lines.join('\n');
}

/** Parse and validate a CBT or flashcard study Markdown/JSON document. */
export function parseStudyMarkdown(source) {
  if (source.includes('\0')) throw new ContentError('File contains a null byte.');
  const lines = normalizeSource(source).replace(/\r\n?/g, '\n').trim().split('\n');
  const first = lines.findIndex(line => line.trim() === '---');
  if (first < 0) throw new ContentError('Expected YAML frontmatter starting with ---.', 1);
  if (lines[first - 1]?.startsWith('```') && lines.at(-1) === '```') lines.pop();
  const end = lines.findIndex((line, i) => i > first && line.trim() === '---');
  if (end < 0) throw new ContentError('Frontmatter is not closed with ---.', first + 1);
  const meta = metadata(lines.slice(first + 1, end).join('\n'));
  const identify = identifiers();
  const heading = lines.some((line, i) => i > end && /^##\s+/.test(line)) ? /^##\s+/ : /^###\s+/;
  const starts = [];
  for (let i = end + 1; i < lines.length; i++) if (heading.test(lines[i])) starts.push(i);
  if (!starts.length) throw new ContentError('No study item headings found.', end + 2);
  const sections = parse => starts.map((i, n) =>
    parse(lines[i].replace(heading, '').trim(), lines.slice(i + 1, starts[n + 1]), i + 1));
  if (meta.type === 'cbt') {
    return { ...meta, type: 'cbt', questions: sections((h, r, l) => parseQuestion(h, r, l, identify)) };
  }
  const cards = sections((text, rows, line) => {
    const explicit = text.match(/\s+\{#([\w.-]+)\}$/);
    const front = text.slice(0, explicit?.index).replace(/^(?:\*\*)?Front\s*(?:\*\*)?:\s*/i, '');
    const back = clean(rows.join('\n')).replace(/^(?:\*\*)?Back\s*(?:\*\*)?:\s*/i, '');
    if (!front) throw new ContentError('Flashcard front is empty.', line);
    if (!back) throw new ContentError(`Flashcard “${front}” has no answer.`, line);
    return { front, back, id: identify(front, explicit?.[1], line) };
  });
  return { ...meta, type: 'flashcards', cards };
}
