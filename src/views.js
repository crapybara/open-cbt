import { pageSize } from './study.js';

const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Escape untrusted text for safe HTML attribute and body interpolation. */
export const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => escapes[ch]);

const tabs = [
  ['progress', '/', 'Progress'],
  ['cbt', '/question-banks', 'Question Banks'],
  ['flashcards', '/flashcards', 'Flashcards'],
  ['rapid', '/rapid-quiz', 'Rapid Quiz'],
];

const labels = { cbt: 'CBT test', rapid: 'Rapid quiz', flashcards: 'Study cards' };

function studyLinks(id, mode) {
  const modes = mode === 'flashcards' ? [mode] : [mode, mode === 'cbt' ? 'rapid' : 'cbt'];
  return modes.map(key =>
    `<a class="button${key === mode ? ' primary' : ''}" href="/study/${key}/${encodeURIComponent(id)}">${labels[key]} →</a>`
  ).join('');
}

function queryUrl(params, hash = '') {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== '' && value !== 0 && value != null) search.set(key, String(value));
  }
  const qs = search.toString();
  return (qs ? `/?${qs}` : '/') + hash;
}

function pager(page, hasNext, baseParams, key, hash, prevLabel, nextLabel) {
  const prev = page > 0 ? `<a href="${queryUrl({ ...baseParams, [key]: page - 1 }, hash)}">${prevLabel}</a>` : '';
  const next = hasNext ? `<a href="${queryUrl({ ...baseParams, [key]: page + 1 }, hash)}">${nextLabel}</a>` : '';
  return `<div class="row">${prev}${next}</div>`;
}

/** Wrap page content in the shared shell, navigation sidebar, and dialogs. */
export function renderLayout({ title, tab, counts, content }) {
  const nav = tabs.map(([key, href, label]) => {
    const count = counts[key] > 0 ? `<small>${counts[key]}</small>` : '';
    const current = key === tab ? ' aria-current="page"' : '';
    return `<a href="${href}"${current}>${label}${count}</a>`;
  }).join('');

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <link rel="icon" type="image/png" href="/logo.png" />
    <link rel="apple-touch-icon" href="/logo.png" />
    <link rel="stylesheet" href="/app.css" />
    <title>${esc(title)} · OpenCBT</title>
    <script>try { document.documentElement.dataset.theme = localStorage.getItem('opencbt-theme') || 'light'; } catch {}</script>
  </head>
  <body>
    <aside>
      <a href="/" class="brand"><img src="/logo.png" alt="" width="36" height="36" />opencbt</a>
      <nav aria-label="Main navigation">${nav}</nav>
      <button class="primary" data-upload>＋ Upload</button>
      <button id="theme-toggle">◐ Day / night</button>
    </aside>
    <main>${content}</main>
    <dialog id="upload" aria-labelledby="upload-title">
      <form id="upload-form" class="stack">
        <div class="row"><h2 id="upload-title">Add study material</h2><button type="button" data-close aria-label="Close">×</button></div>
        <label>Markdown or JSON · up to 2 MB
          <input type="file" name="file" accept=".md,.json,text/markdown,application/json" required />
        </label>
        <p>Files stay on this server. We check the format before saving.</p>
        <button class="primary">Validate & add →</button>
        <output role="status"></output>
      </form>
    </dialog>
    <dialog id="prompt" aria-labelledby="prompt-title">
      <div class="stack">
        <div class="row"><h2 id="prompt-title">Get an AI prompt</h2><button data-close aria-label="Close">×</button></div>
        <p>Copy the prompt into your AI assistant with your notes, then upload the resulting Markdown file.</p>
        <select aria-label="Study mode">
          <option value="cbt">CBT test</option><option value="flashcards">Flashcards</option><option value="rapid">Rapid quiz</option>
        </select>
        <textarea aria-label="Generated prompt" rows="12" readonly></textarea>
        <button class="primary" id="copy-prompt">Copy prompt</button>
      </div>
    </dialog>
    <script type="module" src="/app.js"></script>
  </body>
</html>`;
}

const dateFmt = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });
const durationFmt = s => (s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m` : `${Math.floor(s / 60)}m ${s % 60}s`);
const sessionsLabel = n => (n === 1 ? '1 session' : `${n} sessions`);

/** Render the home progress dashboard with tag/collection filtering and history controls. */
export function renderDashboard({ stats, library, historyPage, reviewPage, examTag, bankId, counts }) {
  const banks = new Map(stats.bankProgress.map(b => [b.bankId, b]));
  const available = new Set(library.map(item => item.id));
  const filtered = Boolean(examTag || bankId);
  const metrics = [
    ['SESSIONS COMPLETED', stats.totalAttempts, filtered ? 'Filtered sessions' : 'Tests, quizzes and cards'],
    ['OVERALL ACCURACY', `${stats.overallAccuracy}%`, `${stats.totalCorrect} correct`],
    ['ITEMS PRACTICED', stats.totalQuestions, `${stats.totalIncorrect} incorrect · ${stats.totalUnanswered} unanswered`],
    ['STUDY TIME', durationFmt(stats.totalDurationSeconds), filtered ? 'Filtered study time' : 'Across all sessions'],
  ];
  const breakdown = [['Correct', stats.totalCorrect], ['Incorrect', stats.totalIncorrect], ['Unanswered', stats.totalUnanswered]];

  const filterBar = (stats.tagProgress.length || stats.bankProgress.length || filtered) ? `
    <form method="GET" action="/" class="actions filter-bar" id="progress-filter">
      <select name="tag" aria-label="Filter by exam tag">
        <option value="">All exam tags</option>
        ${stats.tagProgress.map(t => `<option value="${esc(t.tagKey)}"${t.tagKey === examTag ? ' selected' : ''}>${esc(t.examTag)} (${t.totalAttempts})</option>`).join('')}
      </select>
      <select name="bank" aria-label="Filter by collection">
        <option value="">All collections</option>
        ${stats.bankProgress.map(b => `<option value="${esc(b.bankId)}"${b.bankId === bankId ? ' selected' : ''}>${esc(b.bankTitle)}</option>`).join('')}
      </select>
      <button type="submit">Filter</button>
      ${filtered ? '<a class="button" href="/">Reset</a>' : ''}
    </form>` : '';

  const content = `
    <header class="row">
      <div><p class="kicker">USER PROGRESS DASHBOARD</p><h1>Your study <em>progress.</em></h1></div>
      <button data-prompt="cbt">Get AI prompt</button>
    </header>
    ${filterBar}
    <div class="grid metrics">
      ${metrics.map(([label, value, hint]) => `<article><div class="kicker">${label}</div><strong>${esc(value)}</strong><small>${esc(hint)}</small></article>`).join('')}
    </div>
    ${stats.totalQuestions > 0 ? `<article class="distribution">
      <div class="bar">${breakdown.map(([key, n]) => `<span style="flex:${n}" title="${key} ${n}"></span>`).join('')}</div>
      <div class="actions">${breakdown.map(([key, n]) => `<small>${key} · ${n} (${Math.round(n * 100 / stats.totalQuestions)}%)</small>`).join('')}</div>
    </article>` : ''}
    <section>
      <h2>Progress by exam tag</h2>
      <div class="grid">
        ${!stats.tagProgress.length ? '<p>Add an exam tag to a collection to group its sessions here.</p>' : stats.tagProgress.map(t => `
          <article>
            <h3><a href="${queryUrl({ tag: t.tagKey })}">${esc(t.examTag)}</a></h3>
            <p>${t.accuracy}% accuracy · ${t.totalCorrect}/${t.totalQuestions} correct · ${sessionsLabel(t.totalAttempts)}</p>
          </article>`).join('')}
      </div>
    </section>
    <section>
      <div class="row"><h2>Progress by collection</h2><a href="/question-banks">Question banks →</a></div>
      ${!library.length ? '<article class="row">Upload a question bank or flashcard deck to start studying.<button class="primary" data-upload>Upload study material →</button></article>' : ''}
      <div class="grid">
        ${library.map(item => {
          const b = banks.get(item.id);
          return `<article class="stack">
            <small>${item.count} ${item.type === 'cbt' ? 'questions' : 'cards'}${item.examTag ? ` · ${esc(item.examTag)}` : ''}</small>
            <h3>${esc(item.title)}</h3>
            ${item.description ? `<p>${esc(item.description)}</p>` : ''}
            <p>${b ? `${sessionsLabel(b.totalAttempts)} · Best ${b.bestScore}/${b.bestTotal} (${b.bestPercentage}%) · Average ${b.averagePercentage}%` : 'No sessions yet'}</p>
            <div class="actions">${studyLinks(item.id, item.type)}</div>
          </article>`;
        }).join('')}
      </div>
    </section>
    <section id="history">
      <div class="row">
        <h2>Study history</h2>
        ${stats.totalAttempts > 0 ? `<button class="danger" data-clear-history data-tag="${esc(examTag)}" data-bank="${esc(bankId)}">${filtered ? 'Clear filtered history' : 'Clear history'}</button>` : ''}
      </div>
      ${!stats.recentAttempts.length ? '<p>No sessions on this page.</p>' : stats.recentAttempts.map(a => {
        const modeName = a.mode === 'rapid' ? 'Rapid quiz' : a.mode === 'cbt' ? 'CBT test' : 'Flashcards';
        const stamp = Number.isNaN(Date.parse(a.completed_at)) ? a.completed_at : dateFmt.format(new Date(a.completed_at));
        return `<article class="history">
          <div><strong>${esc(a.bank_title)}</strong><small>${modeName} · ${esc(a.exam_tag || 'Untagged')}</small></div>
          <div>${esc(stamp)}<small>${durationFmt(a.duration_seconds)}</small></div>
          <div class="row">
            <div><span class="attempt-score">${a.correct}<small>/${a.total}</small></span> · ${a.percentage}%
              <small>${a.incorrect} incorrect · ${a.unanswered} unanswered</small></div>
            <button class="danger" data-delete-attempt="${a.id}" aria-label="Delete attempt ${a.id}">Delete</button>
          </div>
          ${a.mistakes.length > 0 ? `<details><summary>${a.mistakes.length} to revisit</summary>
            ${a.mistakes.map(m => `<p>#${m.number} · ${esc(m.label)}</p>`).join('')}</details>` : ''}
        </article>`;
      }).join('')}
      ${pager(historyPage, (historyPage + 1) * pageSize < stats.totalAttempts, { review: reviewPage, tag: examTag, bank: bankId }, 'history', '#history', '← Newer sessions', 'Older sessions →')}
    </section>
    <section id="review">
      <h2>Questions and cards to revisit</h2>
      ${!stats.mistakeProgress.length ? '<p>No missed items on this page.</p>' : stats.mistakeProgress.map(m => `
        <article class="row">
          <div class="grow"><small>${esc(m.bankTitle)} · ${esc(m.examTag || 'Untagged')} · #${m.number} · missed ${m.mistakes}×</small><p>${esc(m.label)}</p></div>
          ${available.has(m.bankId) ? `<a href="/study/${m.mode === 'flashcards' ? 'flashcards' : 'cbt'}/${encodeURIComponent(m.bankId)}?item=${encodeURIComponent(m.id)}">Practice item →</a>` : ''}
        </article>`).join('')}
      ${pager(reviewPage, stats.moreReviews, { history: historyPage, tag: examTag, bank: bankId }, 'review', '#review', '← Previous items', 'More items →')}
    </section>`;

  return renderLayout({ title: 'Study progress', tab: 'progress', counts, content });
}

const libraryMeta = {
  cbt: ['Question banks', 'for CBT tests.', 'Set a timer, shuffle questions and review every answer when you finish.'],
  flashcards: ['Flashcards', 'for active recall.', 'Reveal each answer and rate your recall to track cards that need more practice.'],
  rapid: ['Rapid quiz', 'with instant feedback.', 'Use your question banks for short practice rounds with explanations after each answer.'],
};

/** Render the Question Banks, Flashcards, or Rapid Quiz library page. */
export function renderLibrary({ mode, items, counts }) {
  const cards = mode === 'flashcards';
  const [title, subtitle, intro] = libraryMeta[mode];
  const content = `
    <header>
      <p class="kicker">Your library · ${items.length} ${cards ? 'decks' : 'banks'}</p>
      <h1>${title}<br /><em>${subtitle}</em></h1>
      <p>${intro}</p>
      <div class="actions">
        <button class="primary" data-upload>${cards ? 'Add flashcards' : 'Add question bank'} →</button>
        <button data-prompt="${mode}">Get AI prompt</button>
      </div>
    </header>
    <section class="stack">
      <div class="row">
        <h2>${cards ? 'Flashcard decks' : 'Available banks'}</h2>
        ${items.length > 1 ? '<input type="search" placeholder="Search title, file or tag" aria-label="Search collections" />' : ''}
      </div>
      ${!items.length ? '<article>Upload a Markdown or JSON file to begin.</article>' : ''}
      ${items.map(item => `
        <article class="row" data-search="${esc(`${item.title} ${item.filename} ${item.examTag}`.toLowerCase())}">
          <div class="grow">
            <small>${item.error ? 'Needs attention' : `${item.count} ${cards ? 'cards' : 'questions'}`} · ${esc(item.filename)}</small>
            <h3>${esc(item.title)}</h3>
            <p class="${item.error ? 'danger' : ''}">${esc(item.error || item.description)}</p>
            <details>
              <summary>${item.examTag ? `Exam tag · ${esc(item.examTag)}` : 'Add exam tag'}</summary>
              <form class="actions" data-tag="${esc(item.id)}">
                <input name="examTag" aria-label="Exam tag for ${esc(item.title)}" maxlength="40" value="${esc(item.examTag)}" />
                <button class="primary">Save tag</button><output role="status"></output>
              </form>
            </details>
          </div>
          <div class="actions">
            ${!item.error ? studyLinks(item.id, mode) : ''}
            <button class="danger" aria-label="Remove ${esc(item.title)}" data-delete="${esc(item.id)}" data-title="${esc(item.title)}">Remove</button>
          </div>
        </article>`).join('')}
      <p id="no-results" hidden>No collections match this search.</p>
    </section>`;
  return renderLayout({ title, tab: mode, counts, content });
}

/** Render the interactive CBT test, Rapid Quiz, or Flashcards study session page. */
export function renderStudy({ id, mode, title, revision, pool, target, counts }) {
  const cards = mode === 'flashcards';
  const exam = mode === 'cbt';
  const back = cards ? '/flashcards' : exam ? '/question-banks' : '/rapid-quiz';
  const label = cards ? 'Flashcards' : exam ? 'CBT test' : 'Rapid quiz';
  const count = pool?.length || 0;
  const payload = JSON.stringify({ id, mode, revision, items: pool }).replace(/</g, '\\u003c');

  const body = !count
    ? `<section><h1>Study item unavailable</h1><a href="${back}">Return to library →</a></section>`
    : `<section class="study">
        <script type="application/json" id="study-data">${payload}</script>
        ${!cards ? `<article class="stack" id="setup">
          <p class="kicker">${label}</p>
          <h1>${target ? 'Practice this item' : 'Set up your session'}</h1>
          <label>Questions out of ${count} ${!exam ? '(0 for all)' : ''}
            <input id="question-count" type="number" min="${exam ? 1 : 0}" max="${count}" value="${Math.min(count, exam ? 20 : 10)}" />
          </label>
          ${exam ? `<div class="timer-panel stack">
            <div class="row"><span class="kicker">SESSION TIMER</span><span id="pacing-preview"></span></div>
            <div class="actions">
              ${[0, 10, 15, 20, 30, 45, 60].map(n => `<button data-minutes="${n}">${n ? `${n}m` : 'Untimed'}</button>`).join('')}
            </div>
            <div class="actions">
              <button id="time-sub-5">−5m</button>
              <label><input id="time-limit" type="number" min="0" max="480" value="30" /> minutes</label>
              <button id="time-add-5">+5m</button>
            </div>
            <label><input id="prep-timer-toggle" type="checkbox" checked /> 3-second countdown before starting</label>
            <dialog id="prep-overlay">
              <p class="kicker">Get ready</p><h1 id="prep-counter">3</h1>
              <button class="primary" id="skip-prep-timer">Start immediately →</button>
            </dialog>
          </div>` : ''}
          <label><input id="randomize-questions" type="checkbox" checked /> Randomize questions</label>
          <label><input id="shuffle-options" type="checkbox" checked /> Shuffle answer options</label>
          <button class="primary" id="begin-test">${exam ? 'Begin test' : 'Start quick quiz'} →</button>
        </article>` : ''}
        <div id="session" hidden>
          <article class="stack">
            <div class="row">
              <strong id="counter"></strong><span id="answered-count"></span>
              ${exam ? '<button id="review-toggle">☆ Mark for review</button><strong id="timer"></strong>' : ''}
            </div>
            <progress aria-label="Session progress"></progress>
            <h2 id="question-prompt" aria-live="polite" tabindex="-1"></h2>
            <div id="answer-options" class="stack" role="radiogroup" aria-labelledby="question-prompt"></div>
            <div id="feedback" role="status"></div>
            <div class="row" id="move">
              <button id="previous-question"${mode === 'rapid' ? ' hidden' : ''}>← Previous</button>
              ${cards ? '<button id="card-reveal" class="primary">Reveal answer</button>' : ''}
              <button${!cards ? ' class="primary"' : ''} id="next-question">Next →</button>
            </div>
            ${cards ? `<div id="ratings" class="actions" hidden>
              <span>Rate your recall</span><button id="card-missed">Need practice</button><button id="card-known">Got it</button>
            </div>
            <div class="actions"><small>← → Move · Space to flip</small><button id="shuffle-cards">Shuffle deck</button>
              <button id="finish-cards" class="primary">Finish & save</button></div>` : ''}
          </article>
          ${exam ? `<article class="stack">
            <div class="row"><h3>Question palette</h3><button id="submit-test" class="primary">Submit test</button></div>
            <div id="question-palette" class="actions" aria-label="Jump to question"></div>
            <small>Green · Answered &nbsp; ★ · Marked for review</small>
          </article>` : ''}
        </div>
        <article id="result" class="stack" hidden>
          <p class="kicker">Session complete</p>
          <h1 id="score"></h1><p id="summary"></p><p id="save-status" role="status"></p>
          <div class="actions">
            <a class="button primary" href="/">View progress</a><a class="button" href="${back}">All collections</a>
            <button id="again">Another round</button>
          </div>
          <details id="review-list"><summary>Review answers</summary>
            <label id="missed-filter"><input type="checkbox" id="missed-only" /> Only missed items</label>
            <div class="row"><button id="review-prev">← Previous</button><span id="position"></span><button id="review-next">Next →</button></div>
            <h3 id="review-title"></h3><p id="review-text"></p>
          </details>
        </article>
      </section>`;

  return renderLayout({
    title: title ?? 'Unavailable',
    tab: mode,
    counts,
    content: `<div class="row"><a href="${back}">← ${label}</a><strong>${esc(title)}</strong></div>${body}`,
  });
}
