/** Error thrown when submitted attempt IDs or selections fail validation. */
export class AttemptScoringError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/** Deterministically score CBT/Rapid answers or flashcard ratings against current items. */
export function scoreAttempt(items, ids, answers) {
  const selected = new Set(ids);
  if (!ids.length || ids.length > items.length || selected.size !== ids.length || ids.some(id => typeof id !== 'string')) {
    throw new AttemptScoringError('Question list is invalid.');
  }
  const selections = Object.create(null);
  const mistakes = [];
  let correct = 0;
  let unanswered = 0;
  for (const [index, item] of items.entries()) {
    const { id } = item;
    if (!selected.delete(id)) continue;
    const value = Object.hasOwn(answers, id) ? answers[id] : undefined;
    if ('front' in item) {
      if (value === undefined) { unanswered++; continue; }
      if (typeof value !== 'boolean') throw new AttemptScoringError('Card ratings are invalid.');
      selections[id] = value;
      if (value) correct++;
      else mistakes.push({ number: index + 1, id, label: item.front });
    } else if (value == null || value === '') {
      selections[id] = null;
      unanswered++;
    } else if (typeof value === 'string' && item.options.some(o => o.key === value)) {
      selections[id] = value;
      if (value === item.answer) correct++;
      else {
        const options = item.options.map(o => `- ${o.key}. ${o.text}`).join('\n');
        mistakes.push({ number: index + 1, id, label: `${item.prompt}\n\n${options}` });
      }
    } else throw new AttemptScoringError(`Invalid answer selection for ${id}.`);
  }
  if (selected.size) throw new AttemptScoringError('The collection changed during this session.', 409);
  if (Object.keys(answers).some(id => !Object.hasOwn(selections, id))) throw new AttemptScoringError('Unexpected answer.');
  return { selections, correct, incorrect: mistakes.length, unanswered, total: ids.length, mistakes };
}

export const pageSize = 20;
const counts = `COUNT(*) totalAttempts, TOTAL(total) totalQuestions, TOTAL(correct) totalCorrect,
  TOTAL(incorrect) totalIncorrect, COALESCE(ROUND(100.0 * TOTAL(correct) / NULLIF(TOTAL(total), 0)), 0) accuracy`;
const pct = 'COALESCE(100.0 * correct / NULLIF(total, 0), 0)';

function buildAttemptFilter({ examTag = '', bankId = '' } = {}, alias = '') {
  const col = name => (alias ? `${alias}.${name}` : name);
  const clauses = [];
  const params = [];
  if (examTag === '__untagged__') clauses.push(`${col('exam_tag')} = ''`);
  else if (examTag) {
    clauses.push(`${col('exam_tag')} = ?`);
    params.push(examTag);
  }
  if (bankId) {
    clauses.push(`${col('bank_id')} = ?`);
    params.push(bankId);
  }
  return { clauses, params, where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '' };
}

/** Query filtered or all-time dashboard metrics, tag/bank summaries, history, and missed items. */
export function progress(db, optionsOrHistory = {}, maybeReview = 0) {
  const opts = typeof optionsOrHistory === 'number'
    ? { historyPage: optionsOrHistory, reviewPage: maybeReview }
    : optionsOrHistory;
  const { historyPage = 0, reviewPage = 0, examTag = '', bankId = '' } = opts;
  const filter = buildAttemptFilter({ examTag, bankId });
  const aFilter = buildAttemptFilter({ examTag, bankId }, 'a');

  const overall = db.prepare(`SELECT ${counts}, TOTAL(unanswered) totalUnanswered,
    TOTAL(duration_seconds) totalDurationSeconds FROM attempts ${filter.where}`).get(...filter.params);

  const tagProgress = db.prepare(`SELECT COALESCE(NULLIF(exam_tag, ''), 'Untagged') examTag,
    CASE WHEN exam_tag = '' THEN '__untagged__' ELSE exam_tag END tagKey, ${counts}
    FROM attempts GROUP BY examTag ORDER BY examTag COLLATE NOCASE`).all();

  const bankProgress = db.prepare(`WITH ranked AS (
    SELECT id, bank_id, ${pct} pct, ROW_NUMBER() OVER (PARTITION BY bank_id ORDER BY ${pct} DESC, id) rank
    FROM attempts
  ), scores AS (
    SELECT bank_id, COUNT(*) totalAttempts, ROUND(AVG(pct)) averagePercentage,
      MAX(id) latest, MAX(CASE WHEN rank=1 THEN id END) best FROM ranked GROUP BY bank_id
  )
  SELECT s.bank_id bankId, l.bank_title bankTitle, totalAttempts, averagePercentage,
    b.correct bestScore, b.total bestTotal, COALESCE(ROUND(100.0*b.correct/NULLIF(b.total, 0)),0) bestPercentage,
    l.correct latestScore, l.total latestTotal, COALESCE(ROUND(100.0*l.correct/NULLIF(l.total, 0)),0) latestPercentage,
    l.completed_at latestCompletedAt
  FROM scores s JOIN attempts b ON b.id=s.best JOIN attempts l ON l.id=s.latest
  ORDER BY l.bank_title COLLATE NOCASE`).all();

  const rows = db.prepare(`SELECT id, bank_id, bank_title, mode, exam_tag, completed_at, duration_seconds,
    correct, incorrect, unanswered, total, ROUND(${pct}) percentage, mistakes_json
    FROM attempts ${filter.where} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...filter.params, pageSize, historyPage * pageSize);

  const recentAttempts = rows.map(({ mistakes_json, ...row }) => {
    let mistakes = [];
    try {
      const list = JSON.parse(mistakes_json);
      if (Array.isArray(list)) mistakes = list.filter(m => Number.isInteger(m?.number) && typeof m.label === 'string' && typeof m.id === 'string');
    } catch { /* Keep scores readable for rows with invalid JSON. */ }
    return { ...row, mistakes };
  });

  const mConditions = [
    ...aFilter.clauses,
    "m.type = 'object'",
    "typeof(m.value->>'id') = 'text'",
    "typeof(m.value->>'label') = 'text'",
    "typeof(m.value->>'number') = 'integer'",
  ];
  const mistakeProgress = db.prepare(`SELECT a.bank_id bankId, a.bank_title bankTitle, a.exam_tag examTag,
    a.mode, m.value->>'number' number, m.value->>'id' id, m.value->>'label' label,
    COUNT(*) mistakes, MAX(a.id) lastMiss
    FROM attempts a, json_each(CASE WHEN json_valid(mistakes_json) THEN mistakes_json ELSE '[]' END) m
    WHERE ${mConditions.join(' AND ')}
    GROUP BY a.bank_id, m.value->>'id'
    ORDER BY mistakes DESC, bankTitle, number, bankId, m.value->>'id'
    LIMIT ? OFFSET ?`).all(...aFilter.params, pageSize + 1, reviewPage * pageSize);

  const moreReviews = mistakeProgress.length > pageSize;
  if (moreReviews) mistakeProgress.pop();
  return {
    ...overall,
    overallAccuracy: overall.accuracy,
    tagProgress,
    bankProgress,
    recentAttempts,
    mistakeProgress,
    moreReviews,
  };
}

/** Delete a single recorded study attempt by ID. */
export function deleteAttempt(db, id) {
  return Number(db.prepare('DELETE FROM attempts WHERE id = ?').run(id).changes) > 0;
}

/** Clear all or filtered study attempts from history. */
export function clearAttempts(db, filter = {}) {
  const { where, params } = buildAttemptFilter(filter);
  return Number(db.prepare(`DELETE FROM attempts ${where}`).run(...params).changes);
}
