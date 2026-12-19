const $ = selector => document.querySelector(selector);
const input = id => $('#' + id);
const button = id => $('#' + id);
const pressed = (el, active) => el.setAttribute('aria-pressed', String(active));
const clamp = (value, min, max) => Math.min(max, Math.max(min, Math.trunc(value) || 0));

const formatCountdown = seconds => {
  const safe = Math.max(0, Math.trunc(seconds));
  return `${String(Math.floor(safe / 60)).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`;
};

async function post(path, data) {
  const response = await fetch('/api/' + path, data instanceof FormData
    ? { method: 'POST', body: data }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || 'Request failed.'), { code: result.code });
  return result;
}

const examples = {
  cbt: `## Q1. Which protocol provides reliable, connection-oriented transport?\n\n- A. UDP\n- B. TCP\n- C. IP\n- D. ICMP\n\nAnswer: B\n\nExplanation: TCP provides reliable, connection-oriented transport.`,
  flashcards: `## What does DNS stand for?\n\nDomain Name System.\n\n## What is the purpose of TCP?\n\nIt provides reliable, connection-oriented transport between network endpoints.`,
};

function generatePrompt(mode) {
  const type = mode === 'flashcards' ? 'flashcards' : 'cbt';
  const rules = type === 'cbt'
    ? 'Give each choice a unique uppercase letter. Write the correct letter alone after "Answer: ". Preserve any explanation in a separate "Explanation: " paragraph.'
    : 'Use the heading as the front of each card and the following paragraph as its back.';
  return `Convert my study material into a single UTF-8 Markdown file for ${mode === 'rapid' ? 'Rapid Quiz' : type}.
Preserve the original wording, numbering and answers. Include every complete item. Ask about missing answers before generating the file.
Return only Markdown. Begin with YAML frontmatter. Double-quote the title and any description.
Start each item with a single-line ## heading. ${rules}
Follow this example exactly, including spacing and punctuation.

---
title: "Computer Networks"
type: ${type}
---

${examples[type]}`;
}

$('#theme-toggle').onclick = () => {
  const theme = document.documentElement.dataset;
  theme.theme = theme.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('opencbt-theme', theme.theme);
};

const upload = $('#upload');
const form = $('#upload-form');
const output = $('output');
const promptDialog = $('#prompt');
const modeSelect = $('#prompt select');
const promptArea = $('#prompt textarea');
const copyBtn = $('#copy-prompt');

function updatePrompt() {
  promptArea.value = generatePrompt(modeSelect.value);
  copyBtn.textContent = 'Copy prompt';
}
modeSelect.onchange = updatePrompt;
copyBtn.onclick = async () => {
  try {
    await navigator.clipboard.writeText(promptArea.value);
    copyBtn.textContent = 'Copied';
  } catch {
    promptArea.select();
    copyBtn.textContent = 'Text selected · copy manually';
  }
};

const search = $('input[type=search]');
if (search) {
  search.oninput = () => {
    const query = search.value.trim().toLowerCase();
    for (const row of document.querySelectorAll('[data-search]')) row.hidden = !row.dataset.search.includes(query);
    $('#no-results').hidden = !!document.querySelector('[data-search]:not([hidden])');
  };
}

const filterForm = $('#progress-filter');
if (filterForm) {
  for (const select of filterForm.querySelectorAll('select')) {
    select.onchange = () => filterForm.requestSubmit();
  }
}

document.addEventListener('click', async event => {
  const btn = event.target.closest('button');
  if (!btn) return;
  const data = btn.dataset;
  if ('close' in data) btn.closest('dialog')?.close();
  if ('prompt' in data) {
    modeSelect.value = data.prompt || 'cbt';
    updatePrompt();
    promptDialog.showModal();
  }
  if ('upload' in data) {
    form.reset();
    output.textContent = '';
    upload.showModal();
  }
  if (data.delete && confirm(`Remove “${data.title}” and its local file? Study history will be kept.`)) {
    btn.disabled = true;
    try { await post('files/delete', { id: data.delete }); location.reload(); }
    catch (error) { btn.disabled = false; alert(String(error)); }
  }
  if (data.deleteAttempt && confirm('Delete this study session from history?')) {
    btn.disabled = true;
    try { await post('attempts/delete', { id: Number(data.deleteAttempt) }); location.reload(); }
    catch (error) { btn.disabled = false; alert(String(error)); }
  }
  if ('clearHistory' in data) {
    const scoped = Boolean(data.tag || data.bank);
    if (!confirm(scoped ? 'Delete all study sessions matching the current filter?' : 'Delete all study history? Collections will not be removed.')) return;
    btn.disabled = true;
    try { await post('attempts/clear', { examTag: data.tag || '', bankId: data.bank || '' }); location.reload(); }
    catch (error) { btn.disabled = false; alert(String(error)); }
  }
});

async function uploadFile(file) {
  if ((file.get('file')?.size ?? 0) > 2 * 1024 * 1024) throw new Error('Files must be 2 MB or smaller.');
  try { return await post('upload', file); }
  catch (error) {
    if (error?.code !== 'duplicate') throw error;
    if (!confirm('Replace the existing collection with this file?')) return;
    file.set('replace', 'true');
    return post('upload', file);
  }
}

document.addEventListener('submit', async event => {
  const target = event.target;
  if (target !== form && !target.dataset.tag) return;
  event.preventDefault();
  const submit = target.querySelector('.primary');
  const status = target.querySelector('output');
  const data = new FormData(target);
  submit.disabled = true;
  status.textContent = 'Saving…';
  try {
    const result = target === form ? await uploadFile(data)
      : await post('tags', { collectionId: target.dataset.tag, examTag: data.get('examTag') });
    if (!result) { status.textContent = 'Upload cancelled.'; return; }
    if (target === form) location.assign(result.type === 'flashcards' ? '/flashcards' : '/question-banks');
    else location.reload();
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : 'Could not save.';
  } finally { submit.disabled = false; }
});

function shuffle(items) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
}

function setupTimer(count, begin) {
  const time = input('time-limit');
  const presets = document.querySelectorAll('[data-minutes]');
  const minutes = () => clamp(time.valueAsNumber, 0, 480);
  const pacing = () => {
    const seconds = Math.round(minutes() * 60 / count());
    $('#pacing-preview').textContent = minutes() ? `${formatCountdown(seconds)} per question` : 'Untimed';
    presets.forEach(btn => pressed(btn, Number(btn.dataset.minutes) === minutes()));
  };
  const set = value => { time.valueAsNumber = clamp(value, 0, 480); pacing(); };
  presets.forEach(btn => { btn.onclick = () => set(Number(btn.dataset.minutes)); });
  button('time-sub-5').onclick = () => set(minutes() - 5);
  button('time-add-5').onclick = () => set(minutes() + 5);
  time.oninput = input('question-count').oninput = pacing;
  pacing();

  const prep = $('#prep-overlay');
  button('begin-test').onclick = () => {
    if (!input('prep-timer-toggle').checked) return begin(minutes() * 60);
    let left = 3;
    $('#prep-counter').textContent = '3';
    prep.showModal();
    const start = () => { window.clearInterval(interval); prep.close(); begin(minutes() * 60); };
    const interval = window.setInterval(() => {
      if (--left === 0) start();
      else $('#prep-counter').textContent = String(left);
    }, 1000);
    prep.oncancel = () => window.clearInterval(interval);
    button('skip-prep-timer').onclick = start;
  };
}

function runStudy({ id, revision, mode, items }) {
  const exam = mode === 'cbt';
  const rapid = mode === 'rapid';
  const cards = mode === 'flashcards';
  const next = button('next-question');
  const previous = button('previous-question');
  const prompt = $('#question-prompt');
  const options = $('#answer-options');
  const feedback = $('#feedback');
  const session = $('#session');
  const bar = $('progress');
  const selected = new Map();
  const marked = new Set();
  let index = 0, started = 0, deadline = 0, interval = 0, revealed = false, finished = false;

  const count = () => {
    const value = input('question-count').valueAsNumber;
    return clamp(Number.isNaN(value) || (rapid && value === 0) ? items.length : value, 1, items.length);
  };

  function begin(seconds) {
    if (!cards) {
      if (input('randomize-questions').checked) shuffle(items);
      items.length = count();
      if (input('shuffle-options').checked) for (const item of items) if ('options' in item) shuffle(item.options);
      $('#setup').remove();
    }
    session.hidden = false;
    started = cards ? 0 : Date.now();
    bar.max = items.length;
    if (seconds) {
      deadline = started + seconds * 1000;
      interval = window.setInterval(tick, 1000);
      tick();
    }
    render();
  }

  function tick() {
    if (!deadline || finished) return;
    const left = Math.ceil((deadline - Date.now()) / 1000);
    $('#timer').textContent = formatCountdown(left);
    $('#timer').classList.toggle('danger', left <= 60);
    if (left <= 0) void finish(true);
  }

  function updateStatus() {
    $('#answered-count').textContent = `${selected.size} ${cards ? 'rated' : 'answered'}`;
    if (!exam) return;
    const item = items[index];
    button('review-toggle').textContent = marked.has(item.id) ? '★ Marked for review' : '☆ Mark for review';
    const palette = $('#question-palette');
    const first = Math.floor(index / 50) * 50;
    const end = Math.min(first + 50, items.length);
    if (palette.dataset.first !== String(first)) {
      palette.dataset.first = String(first);
      palette.replaceChildren();
      const add = (i, text) => {
        const b = document.createElement('button');
        b.textContent = text;
        b.dataset.index = String(i);
        palette.append(b);
      };
      if (first) add(first - 1, '←');
      for (let i = first; i < end; i++) add(i, String(i + 1));
      if (end < items.length) add(end, '→');
    }
    for (const b of palette.querySelectorAll('button')) {
      const i = Number(b.dataset.index);
      const qid = items[i].id;
      b.classList.toggle('answered', selected.has(qid));
      b.classList.toggle('marked', marked.has(qid));
      b.setAttribute('aria-current', String(i === index));
      b.setAttribute('aria-label', `Question ${i + 1}, ${selected.has(qid) ? 'answered' : 'unanswered'}${marked.has(qid) ? ', marked' : ''}`);
    }
  }

  const answerText = q => {
    const correct = q.options.find(o => o.key === q.answer).text;
    const state = !selected.has(q.id) ? 'Unanswered' : selected.get(q.id) === q.answer ? 'Correct' : 'Incorrect';
    return [`${state} · Answer: ${correct}`, q.explanation].filter(Boolean).join('\n\n');
  };

  function render() {
    const item = items[index];
    bar.value = index + 1;
    $('#counter').textContent = `${index + 1} of ${items.length}`;
    previous.disabled = index === 0;
    const last = index === items.length - 1;
    next.disabled = cards && last;
    next.hidden = rapid;
    next.textContent = !cards && last ? (exam ? 'Finish test →' : 'See score →') : 'Next →';
    feedback.textContent = '';
    updateStatus();
    if ('front' in item) {
      prompt.textContent = revealed ? item.back : item.front;
      button('card-reveal').textContent = revealed ? 'Show prompt' : 'Reveal answer';
      $('#ratings').hidden = !revealed;
      pressed(button('card-known'), selected.get(item.id) === true);
      pressed(button('card-missed'), selected.get(item.id) === false);
      return;
    }
    prompt.textContent = item.prompt;
    prompt.focus();
    options.replaceChildren();
    for (const [i, option] of item.options.entries()) {
      const label = document.createElement('label');
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'choice';
      radio.value = option.key;
      radio.checked = selected.get(item.id) === option.key;
      label.append(radio, `${String.fromCharCode(65 + i)}. ${option.text}`);
      options.append(label);
    }
  }

  options.onchange = event => {
    tick();
    const item = items[index];
    if (finished || !('options' in item)) return;
    selected.set(item.id, event.target.value);
    updateStatus();
    if (!rapid) return;
    for (const radio of options.querySelectorAll('input')) {
      radio.disabled = true;
      if (radio.value === item.answer) radio.parentElement.className = 'correct';
      else if (radio.checked) radio.parentElement.className = 'wrong';
    }
    feedback.textContent = answerText(item);
    next.hidden = false;
    next.focus();
  };

  const move = to => {
    if (finished || to < 0 || to >= items.length) return;
    index = to;
    revealed = false;
    render();
  };
  previous.onclick = () => move(index - 1);
  next.onclick = () => (index + 1 < items.length ? move(index + 1) : void finish());
  const isCorrect = item => selected.get(item.id) === ('front' in item ? true : item.answer);

  function review() {
    const list = input('missed-only').checked ? items.filter(item => selected.has(item.id) && !isCorrect(item)) : items;
    let i = 0;
    const show = () => {
      const item = list[i];
      const value = selected.get(item.id);
      $('#position').textContent = `${i + 1} of ${list.length}`;
      button('review-prev').disabled = i === 0;
      button('review-next').disabled = i === list.length - 1;
      $('#review-title').textContent = 'front' in item ? item.front : item.prompt;
      $('#review-text').textContent = 'front' in item
        ? `${value == null ? 'Unrated' : value ? 'Remembered' : 'Need practice'}\n${item.back}`
        : `Your answer: ${item.options.find(o => o.key === value)?.text ?? 'None'}\n${answerText(item)}`;
    };
    button('review-prev').onclick = () => { i--; show(); };
    button('review-next').onclick = () => { i++; show(); };
    show();
  }

  async function finish(expired = false) {
    const unanswered = items.length - selected.size;
    const ask = unanswered ? `You have ${unanswered} unanswered question${unanswered === 1 ? '' : 's'}. Submit your test now?` : 'Submit your test now?';
    if (finished || (exam && !expired && !confirm(ask))) return;
    finished = true;
    window.clearInterval(interval);
    session.hidden = true;
    $('#result').hidden = false;
    $('#result').scrollIntoView({ block: 'nearest' });
    const correct = items.reduce((n, item) => n + Number(isCorrect(item)), 0);
    $('#score').textContent = `${correct} / ${items.length} ${cards ? 'remembered' : 'correct'}`;
    $('#summary').textContent = `${selected.size - correct} to revisit · ${unanswered} ${cards ? 'unrated' : 'unanswered'}`;
    $('#missed-filter').hidden = selected.size === correct;
    input('missed-only').onchange = review;
    $('#review-list').addEventListener('toggle', review, { once: true });
    button('again').onclick = () => location.reload();
    const status = $('#save-status');
    status.textContent = 'Saving…';
    const ids = items.map(item => item.id);
    const answers = Object.fromEntries(selected);
    const data = cards ? { collectionId: id, cardIds: ids, ratings: answers } : { bankId: id, questionIds: ids, answers, mode };
    const durationSeconds = started ? Math.round(((expired ? deadline : Date.now()) - started) / 1000) : 0;
    try {
      await post(cards ? 'card-sessions' : 'attempts', { ...data, revision, durationSeconds });
      status.textContent = (expired ? 'Time expired. ' : '') + 'Saved to your study history.';
    } catch (error) {
      status.textContent = `Session not saved. ${String(error)} You can still review your answers.`;
    }
  }

  if (exam) {
    setupTimer(count, begin);
    document.addEventListener('visibilitychange', tick);
    $('#question-palette').onclick = e => {
      if (e.target instanceof HTMLButtonElement) move(Number(e.target.dataset.index));
    };
    button('submit-test').onclick = () => void finish();
    button('review-toggle').onclick = () => {
      const qid = items[index].id;
      if (!marked.delete(qid)) marked.add(qid);
      updateStatus();
    };
  } else if (rapid) {
    button('begin-test').onclick = () => begin(0);
  } else {
    const flip = () => {
      if (!started) started = Date.now();
      revealed = !revealed;
      render();
    };
    button('card-reveal').onclick = flip;
    button('card-known').onclick = () => { selected.set(items[index].id, true); render(); };
    button('card-missed').onclick = () => { selected.set(items[index].id, false); render(); };
    button('shuffle-cards').onclick = () => { shuffle(items); move(0); };
    button('finish-cards').onclick = () => void finish();
    document.addEventListener('keydown', event => {
      if (finished || event.altKey || event.ctrlKey || event.metaKey || document.querySelector('dialog[open]')) return;
      if (event.key === 'ArrowLeft') move(index - 1);
      else if (event.key === 'ArrowRight') move(index + 1);
      else if ((event.key === ' ' || event.key === 'Enter') && !event.target.closest('a, button, input, select, textarea, summary')) {
        event.preventDefault();
        flip();
      }
    });
    begin(0);
  }
}

const studyData = $('#study-data');
if (studyData) {
  runStudy(JSON.parse(studyData.textContent));
  studyData.remove();
}
