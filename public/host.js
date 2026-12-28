// The teacher's page: log in, make quizzes, run a live game, read reports, give homework.
// Only people who chose "teacher" get it; everyone else goes to the role screen.
if (localStorage.getItem('quizrush.role') !== 'teacher' && !new URLSearchParams(location.search).get('reset')) location.replace('/');

const STORE = 'quizrush.quizzes';
const SESSION = 'quizrush.host';
const TIMES = [10, 20, 30, 45, 60, 90, 120];
const TABS = ['library', 'reports', 'homework'];

const socket = io({ autoConnect: false }); // connects after log in, so the server knows the teacher
let quizzes = [];
let draft = null;
let stopTimer = () => {};
let stopCountdown = () => {};
let finalData = null;

async function api(method, url, body) {
  let res;
  const raw = body instanceof Blob;
  try {
    res = await fetch(url, { method, headers: body ? { 'Content-Type': raw ? 'image/jpeg' : 'application/json' } : {}, body: raw ? body : body ? JSON.stringify(body) : undefined });
  } catch {
    throw new Error(t('No connection. Check the internet and try again.'));
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !/\/api\/(login|signup|me)$/.test(url)) showAuth();
  if (!res.ok) throw new Error(t(data.error || 'Something went wrong. Try again.'));
  return data;
}

function show(name) {
  for (const s of document.querySelectorAll('section')) s.hidden = s.id !== 'v-' + name;
  if (name !== 'question') {
    stopTimer();
    stopCountdown();
  }
  const tab = { report: 'reports', hwdetail: 'homework' }[name] || name;
  $('#tabs').hidden = !TABS.includes(tab);
  for (const b of document.querySelectorAll('#tabs button')) b.classList.toggle('on', b.dataset.tab === tab);
  window.scrollTo(0, 0);
}
for (const b of document.querySelectorAll('#tabs button')) {
  b.onclick = () => ({ library: openLibrary, reports: openReports, homework: openHomework })[b.dataset.tab]();
}
function openLibrary() {
  renderLibrary();
  show('library');
}

// ---------- sound ----------

function paintSound() {
  $('#soundBtn').textContent = Sfx.isOn() ? t('🔊 Sound on') : t('🔇 Sound off');
  $('#soundBtn').setAttribute('aria-pressed', String(Sfx.isOn()));
}
$('#soundBtn').onclick = () => {
  Sfx.set(!Sfx.isOn());
  paintSound();
};

// ---------- log in, sign up, forgotten password ----------

let signup = false;
function setAuthMode(isSignup) {
  signup = isSignup;
  $('#authTitle').textContent = signup ? t('Create a teacher account') : t('Teacher log in');
  $('#authSubmit').textContent = signup ? t('Create account') : t('Log in');
  $('#authSwitchText').textContent = signup ? t('Already have an account?') : t('New here?');
  $('#authSwitch').textContent = signup ? t('Log in') : t('Create a teacher account');
  $('#nameRow').hidden = !signup;
  $('#passHint').hidden = !signup;
  $('#forgotLink').hidden = signup;
  $('#aName').required = signup;
  $('#aPass').autocomplete = signup ? 'new-password' : 'current-password';
  $('#authError').textContent = '';
}
function showAuth(note) {
  socket.disconnect();
  sessionStorage.removeItem(SESSION);
  $('#who').textContent = '';
  $('#logoutBtn').hidden = true;
  $('#aPass').value = '';
  setAuthMode(false);
  if (note) $('#authError').textContent = note;
  show('auth');
}
$('#authSwitch').onclick = () => setAuthMode(!signup);
$('#authForm').onsubmit = async (e) => {
  e.preventDefault();
  $('#authSubmit').disabled = true;
  try {
    const body = { email: $('#aEmail').value, password: $('#aPass').value };
    if (signup) body.name = $('#aName').value;
    const { user } = await api('POST', signup ? '/api/signup' : '/api/login', body);
    await enterApp(user);
  } catch (err) {
    $('#authError').textContent = err.message;
  }
  $('#authSubmit').disabled = false;
};
$('#logoutBtn').onclick = async () => {
  socket.emit('host:close');
  await api('POST', '/api/logout').catch(() => {});
  showAuth();
};

$('#forgotLink').onclick = () => {
  $('#fEmail').value = $('#aEmail').value;
  $('#forgotNote').textContent = '';
  $('#forgotError').textContent = '';
  show('forgot');
};
$('#forgotBack').onclick = () => showAuth();
$('#forgotForm').onsubmit = async (e) => {
  e.preventDefault();
  $('#forgotSubmit').disabled = true;
  $('#forgotNote').textContent = '';
  $('#forgotError').textContent = '';
  try {
    await api('POST', '/api/forgot', { email: $('#fEmail').value });
    $('#forgotNote').textContent = t('If this email has an account, a link is on its way. Look in your inbox, and in spam. The link works for one hour.');
  } catch (err) {
    $('#forgotError').textContent = err.message;
  }
  $('#forgotSubmit').disabled = false;
};
const resetToken = new URLSearchParams(location.search).get('reset');
$('#resetForm').onsubmit = async (e) => {
  e.preventDefault();
  $('#resetSubmit').disabled = true;
  try {
    await api('POST', '/api/reset', { token: resetToken, password: $('#rPass').value });
    history.replaceState(null, '', '/host.html');
    localStorage.setItem('quizrush.role', 'teacher');
    showAuth(t('Your password is changed. Log in with the new one.'));
  } catch (err) {
    $('#resetError').textContent = err.message;
  }
  $('#resetSubmit').disabled = false;
};

async function enterApp(user) {
  $('#who').textContent = user.name;
  $('#logoutBtn').hidden = false;
  $('#aPass').value = '';
  // Quizzes made before accounts existed were kept in this browser: move them into the account once
  try {
    const old = JSON.parse(localStorage.getItem(STORE) || '[]');
    if (Array.isArray(old) && old.length) {
      for (const q of old) await api('POST', '/api/quizzes', { title: q.title || 'Untitled quiz', questions: q.questions });
      localStorage.removeItem(STORE);
    }
  } catch {}
  quizzes = (await api('GET', '/api/quizzes')).quizzes;
  openLibrary();
  socket.connect();
}

// ---------- questions: what they are and when they are complete ----------

const blankQ = () => ({ type: 'choice', text: '', options: ['', '', '', ''], correct: 0, answers: [], time: 20, points: 1, image: null });
const POINTS = [[1, 'Normal points'], [2, 'Double points'], [3, 'Triple points'], [0, 'No points']];
const TYPES = [['choice', 'Multiple choice'], ['tf', 'True or false'], ['poll', 'Poll (no right answer)'], ['text', 'Type the answer']];
const TF = [['True', 'False'], ['सही', 'गलत']];
const tfWords = () => (LANG === 'hi' ? TF[1] : TF[0]);
const isTf = (q) => q.type === 'choice' && !q.options[2] && !q.options[3] && TF.some(([a, b]) => q.options[0] === a && q.options[1] === b);
const typeOf = (q) => (isTf(q) ? 'tf' : q.type);
// Older saved quizzes have no type, accepted answers or picture: fill those in
function fill(q) {
  return { ...blankQ(), ...q, type: ['choice', 'poll', 'text'].includes(q.type) ? q.type : 'choice', options: [0, 1, 2, 3].map((i) => String((q.options || [])[i] || '')), answers: Array.isArray(q.answers) ? q.answers : [] };
}
const plainQuestion = ({ type, text, options, correct, answers, time, points, image }) => ({ type, text, options, correct, answers, time, points, image });

// Returns a message for the first problem found, or '' when the quiz can be played.
function problem(quiz) {
  if (!quiz.title.trim()) return t('Give the quiz a title.');
  for (let i = 0; i < quiz.questions.length; i++) {
    const q = fill(quiz.questions[i]);
    const n = i + 1;
    if (!q.text.trim()) return t('Question {n} has no text.', { n });
    if (q.type === 'text') {
      if (!q.answers.some((a) => a.trim())) return t('Question {n} needs at least one accepted answer.', { n });
      continue;
    }
    if (q.options.filter((o) => o.trim()).length < 2) return t('Question {n} needs at least two options.', { n });
    if (q.type === 'poll') continue;
    if (quiz.questions[i].check) return t('Question {n}: choose the correct answer.', { n });
    if (!q.options[q.correct].trim()) return t('Question {n}: the option marked correct is empty.', { n });
  }
  return '';
}

// ---------- library ----------

function renderLibrary() {
  const list = $('#quizList');
  list.replaceChildren();
  if (!quizzes.length) {
    list.append(el('div', 'card muted', t('No quizzes yet. Press “New quiz” to make your first one.')));
    return;
  }
  for (const q of quizzes) {
    const item = el('div', 'card quiz-item');
    const info = el('div');
    info.append(el('h3', '', q.title || t('Untitled quiz')), el('div', 'muted', count(q.questions.length, '{n} question', '{n} questions')));
    const btns = el('div', 'row');
    const button = (cls, label, fn) => {
      const b = el('button', cls, t(label));
      b.onclick = fn;
      btns.append(b);
    };
    button('', 'Start game', () => hostQuiz(q));
    button('ghost', 'Edit', () => openEditor(q));
    button('ghost', 'Homework', () => askHomework(q));
    button('ghost', 'Copy', async () => {
      try {
        const copy = await api('POST', '/api/quizzes', { title: t('{title} (copy)', { title: q.title }).slice(0, 100), questions: q.questions.map(fill).map(plainQuestion) });
        quizzes.unshift(copy.quiz);
        renderLibrary();
      } catch (err) {
        $('#libError').textContent = err.message;
      }
    });
    button('ghost', 'Export', () => download(`${(q.title || 'quiz').replace(/[^\w-]+/g, '_')}.json`, JSON.stringify({ title: q.title, questions: q.questions }, null, 2), 'application/json'));
    button('danger', 'Delete', async () => {
      if (!confirm(t('Delete “{title}”? This cannot be undone. A game running from this quiz will end for everyone.', { title: q.title }))) return;
      try {
        await api('DELETE', `/api/quizzes/${q.id}`);
        quizzes = quizzes.filter((x) => x.id !== q.id);
        renderLibrary();
      } catch (err) {
        $('#libError').textContent = err.message;
      }
    });
    item.append(info, btns);
    list.append(item);
  }
}

$('#newBtn').onclick = () => openEditor(null);
$('#importBtn').onclick = () => $('#importFile').click();
$('#importFile').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  let data;
  try {
    data = JSON.parse(await file.text());
    if (!Array.isArray(data.questions) || !data.questions.length) throw new Error();
  } catch {
    $('#libError').textContent = t('That file is not a quiz exported from QuizRush.');
    return;
  }
  try {
    const saved = await api('POST', '/api/quizzes', { title: String(data.title || t('Imported quiz')).slice(0, 100), questions: data.questions.map((q) => plainQuestion(fill(q || {}))) });
    quizzes.unshift(saved.quiz);
    renderLibrary();
    $('#libError').textContent = '';
  } catch (err) {
    $('#libError').textContent = err.message;
  }
};

// ---------- editor ----------

function openEditor(quiz) {
  draft = quiz ? { id: quiz.id, title: quiz.title, questions: quiz.questions.map(fill) } : { id: null, title: '', questions: [blankQ()] };
  $('#title').value = draft.title;
  $('#editError').textContent = '';
  $('#editNote').textContent = '';
  renderQuestions();
  show('editor');
}

function select(label, choices, value, onChange) {
  const s = el('select');
  s.setAttribute('aria-label', t(label));
  for (const [v, text] of choices) {
    const o = el('option', '', text);
    o.value = v;
    s.append(o);
  }
  s.value = value;
  s.onchange = () => onChange(s.value);
  return s;
}

function tile(text, i, extraCls) {
  const tl = el('div', `tile o${i} ${extraCls || ''}`);
  tl.append(el('span', 'letter', LETTERS[i]), el('span', '', text));
  return tl;
}

// How a question will look on the big screen
function previewOf(q) {
  const box = el('div', 'preview stack');
  box.append(el('div', 'muted', t('How it will look on the big screen')), el('div', 'qtext', q.text || t('Type the question')));
  if (q.image) {
    const img = el('img', 'qimg');
    img.src = imageUrl(q.image);
    img.alt = t('Picture for this question');
    box.append(img);
  }
  if (q.type === 'text') box.append(el('p', 'typeHint', t('Type your answer on your phone')));
  else {
    const grid = el('div', 'grid');
    q.options.filter((o) => o.trim()).forEach((o, i) => grid.append(tile(o, i)));
    box.append(grid);
  }
  return box;
}

let pictureFor = null; // the question that the file chooser was opened for

function renderQuestions() {
  const box = $('#questions');
  box.replaceChildren();
  const qs = draft.questions;
  qs.forEach((q, qi) => {
    const n = qi + 1;
    const card = el('div', 'card qcard stack');
    const head = el('div', 'qhead');
    head.append(el('h3', '', t('Question {n}', { n })));
    const right = el('div', 'row');
    right.append(
      select('Kind of question', TYPES.map(([v, l]) => [v, t(l)]), typeOf(q), (v) => {
        if (v === 'tf') Object.assign(q, { type: 'choice', options: [...tfWords(), '', ''], correct: Math.min(q.correct, 1) });
        else {
          if (isTf(q)) q.options = ['', '', '', '']; // leaving true/false: start with empty boxes
          q.type = v;
        }
        delete q.check;
        renderQuestions();
      })
    );
    if (q.type !== 'poll') right.append(select('Points for this question', POINTS.map(([v, l]) => [v, t(l)]), q.points, (v) => (q.points = Number(v))));
    right.append(select('Time to answer', TIMES.map((s) => [s, t('{n} seconds', { n: s })]), TIMES.includes(q.time) ? q.time : 20, (v) => (q.time = Number(v))));
    head.append(right);

    // Move, copy, look at, remove
    const tools = el('div', 'row tools');
    const tool = (label, title, disabled, fn) => {
      const b = el('button', 'ghost small', label);
      b.title = t(title);
      b.setAttribute('aria-label', `${t(title)}: ${t('Question {n}', { n })}`);
      b.disabled = disabled;
      b.onclick = fn;
      tools.append(b);
      return b;
    };
    const swap = (a, b) => {
      [qs[a], qs[b]] = [qs[b], qs[a]];
      renderQuestions();
    };
    tool('↑', 'Move up', qi === 0, () => swap(qi, qi - 1));
    tool('↓', 'Move down', qi === qs.length - 1, () => swap(qi, qi + 1));
    tool(t('Duplicate'), 'Make a copy of this question', qs.length >= 200, () => {
      qs.splice(qi + 1, 0, JSON.parse(JSON.stringify(plainQuestion(q))));
      renderQuestions();
    });
    tool(q.preview ? t('Hide preview') : t('Preview'), 'See how it will look', false, () => {
      q.preview = !q.preview;
      renderQuestions();
    });
    tool(t('Remove'), 'Remove this question', qs.length === 1, () => {
      qs.splice(qi, 1);
      renderQuestions();
    }).classList.replace('ghost', 'danger');

    const text = el('textarea');
    text.maxLength = 300;
    text.placeholder = t('Type the question');
    text.setAttribute('aria-label', t('Question {n} text', { n }));
    text.value = q.text;
    text.oninput = () => (q.text = text.value);
    card.append(head, tools, text);

    // Picture
    const pic = el('div', 'row');
    if (q.image) {
      const img = el('img', 'thumb');
      img.src = imageUrl(q.image);
      img.alt = t('Picture for this question');
      const rm = el('button', 'ghost small', t('Remove picture'));
      rm.onclick = () => {
        q.image = null;
        renderQuestions();
      };
      pic.append(img, rm);
    } else {
      const add = el('button', 'ghost small', t('+ Add a picture'));
      add.onclick = () => {
        pictureFor = q;
        $('#imgFile').click();
      };
      pic.append(add);
    }
    card.append(pic);

    let note = null;
    if (q.check && q.type === 'choice') {
      note = el('p', 'error', t('The PDF did not say which answer is correct. Choose it below.'));
      card.append(note);
    }

    if (q.type === 'text') {
      const wrap = el('div');
      const label = el('label', '', t('Accepted answers, with a comma between them'));
      const input = el('input');
      input.type = 'text';
      input.maxLength = 300;
      input.placeholder = t('e.g. Paris, paris city');
      input.id = `answers-${qi}`;
      label.htmlFor = input.id;
      input.value = q.answers.join(', ');
      input.oninput = () => (q.answers = input.value.split(',').map((a) => a.trim()).filter(Boolean));
      wrap.append(label, input, el('div', 'muted hint', t('Capital letters and extra spaces do not matter. Spelling does.')));
      card.append(wrap);
    } else {
      const tf = isTf(q);
      q.options.forEach((opt, oi) => {
        if (tf && oi > 1) return;
        const row = el('div', 'opt');
        const input = el('input');
        input.type = 'text';
        input.maxLength = 120;
        input.placeholder = oi < 2 ? t('Option {letter}', { letter: LETTERS[oi] }) : t('Option {letter} (optional)', { letter: LETTERS[oi] });
        input.setAttribute('aria-label', t('Question {n} option {letter}', { n, letter: LETTERS[oi] }));
        input.value = opt;
        input.readOnly = tf;
        input.oninput = () => (q.options[oi] = input.value);
        row.append(el('span', `letter o${oi}`, LETTERS[oi]), input);
        if (q.type === 'choice') {
          const pick = el('label', 'pick');
          const radio = el('input');
          radio.type = 'radio';
          radio.name = `correct-${qi}`;
          radio.checked = !q.check && q.correct === oi;
          radio.onchange = () => {
            q.correct = oi;
            delete q.check;
            if (note) note.remove();
          };
          pick.append(radio, document.createTextNode(t('Correct')));
          row.append(pick);
        }
        card.append(row);
      });
    }
    if (q.preview) card.append(previewOf(q));
    box.append(card);
  });
}

// A photo from a phone can be many megabytes: it is made smaller in the browser before it is sent
async function shrinkPicture(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1000 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; // JPEG has no see-through parts
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.82, 0.6, 0.4]) {
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', quality));
    if (blob && blob.size <= 380 * 1024) return blob;
  }
  throw new Error('too big');
}
$('#imgFile').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  const q = pictureFor;
  pictureFor = null;
  if (!file || !q) return;
  $('#editError').textContent = '';
  $('#editNote').textContent = t('Adding the picture…');
  try {
    let blob;
    try {
      blob = await shrinkPicture(file);
    } catch {
      throw new Error(t('This picture could not be used. Try another one.'));
    }
    q.image = (await api('POST', '/api/images', blob)).id;
    renderQuestions();
  } catch (err) {
    $('#editError').textContent = err.message;
  }
  $('#editNote').textContent = '';
};

$('#title').oninput = (e) => (draft.title = e.target.value);
$('#addQ').onclick = () => {
  draft.questions.push(blankQ());
  renderQuestions();
  $('#questions').lastElementChild.scrollIntoView({ behavior: 'smooth' });
};
$('#backBtn').onclick = openLibrary;

// Many questions at once from a PDF. The PDF is read in this browser; the file is not sent to the server.
async function pdfToText(file) {
  const pdfjs = await import('/vendor/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
  const task = pdfjs.getDocument({ data: await file.arrayBuffer() });
  const doc = await task.promise;
  let text = '';
  for (let p = 1; p <= Math.min(doc.numPages, 100); p++) {
    const page = await doc.getPage(p);
    const { items } = await page.getTextContent();
    let line = '';
    let lastY = null;
    // Pieces of text on the same height belong to one line
    for (const it of items) {
      if (typeof it.str !== 'string') continue;
      const y = it.transform[5];
      if (lastY !== null && Math.abs(y - lastY) > 2 && line) {
        text += line + '\n';
        line = '';
      }
      line += it.str;
      lastY = y;
      if (it.hasEOL) {
        text += line + '\n';
        line = '';
      }
    }
    text += line + '\n';
  }
  if (typeof task.destroy === 'function') Promise.resolve(task.destroy()).catch(() => {}); // frees the PDF's memory
  return text;
}

$('#pdfAddBtn').onclick = () => $('#pdfFile').click();
$('#pdfFile').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  $('#editError').textContent = '';
  if (file.size > 20 * 1024 * 1024) {
    $('#editError').textContent = t('This file is too big. Use a PDF under 20 MB.');
    return;
  }
  $('#editNote').textContent = t('Reading {file}…', { file: file.name });
  $('#pdfAddBtn').disabled = true;
  let text;
  try {
    text = await pdfToText(file);
  } catch (err) {
    console.error(err);
    $('#editNote').textContent = '';
    $('#editError').textContent = err && err.name === 'PasswordException' ? t('This PDF is locked with a password. Remove the password and try again.') : t('This file could not be read. Check that it is a PDF.');
    $('#pdfAddBtn').disabled = false;
    return;
  }
  $('#pdfAddBtn').disabled = false;
  $('#editNote').textContent = '';
  if (!text.trim()) {
    $('#editError').textContent = t('No text was found in this PDF. A scanned or photographed page cannot be read; the PDF must contain real text.');
    return;
  }
  const { questions, errors } = QuizText.questionsFromText(text, TIMES);
  // A new quiz starts with one empty question; the PDF's questions take its place
  const empty = (q) => !q.text.trim() && q.options.every((o) => !o.trim()) && !q.answers.length && !q.image;
  const kept = draft.questions.filter((q) => !empty(q));
  const added = questions.slice(0, Math.max(0, 200 - kept.length)).map((q) => ({ ...fill(q), check: q.check }));
  if (added.length) {
    draft.questions = kept.concat(added);
    renderQuestions();
    const need = added.filter((q) => q.check).length;
    $('#editNote').textContent =
      count(added.length, 'Added {n} question from the PDF.', 'Added {n} questions from the PDF.') +
      ' ' +
      (need ? count(need, '{n} had no answer in the PDF: choose the correct option for it.', '{n} had no answer in the PDF: choose the correct option for them.') + ' ' : '') +
      t('Check them, then press Save quiz.');
  }
  // The messages about single questions come from the PDF reader and stay in English
  const problems = errors.slice(0, 5);
  if (errors.length > 5) problems.push(t('…and {n} more questions with problems.', { n: errors.length - 5 }));
  if (questions.length > added.length) problems.push(t('{n} questions were left out: a quiz can have 200 at most.', { n: questions.length - added.length }));
  if (!questions.length && !errors.length) problems.push(t('No questions were found. Number each question (1. 2. 3.), start each option with A) B) C) D), and add a line like “Answer: B”.'));
  $('#editError').textContent = problems.join(' ');
};

$('#saveBtn').onclick = async () => {
  const msg = problem(draft);
  $('#editError').textContent = msg;
  if (msg) return;
  $('#saveBtn').disabled = true;
  try {
    const body = { title: draft.title.trim(), questions: draft.questions.map(plainQuestion) };
    if (draft.id) {
      const { quiz } = await api('PUT', `/api/quizzes/${draft.id}`, body);
      quizzes = quizzes.map((q) => (q.id === quiz.id ? quiz : q));
    } else {
      quizzes.unshift((await api('POST', '/api/quizzes', body)).quiz);
    }
    openLibrary();
  } catch (err) {
    $('#editError').textContent = err.message;
  }
  $('#saveBtn').disabled = false;
};

// ---------- running a live game ----------

function hostQuiz(quiz) {
  const msg = problem(quiz);
  if (msg) {
    $('#libError').textContent = t('“{title}” cannot start yet: {problem}', { title: quiz.title, problem: msg });
    return;
  }
  // The server reads the saved quiz itself, so only its id is sent
  socket.emit('host:create', { quizId: quiz.id, origin: location.origin }, (res) => {
    if (!res.ok) {
      $('#libError').textContent = t(res.error);
      return;
    }
    $('#libError').textContent = '';
    sessionStorage.setItem(SESSION, JSON.stringify({ pin: res.pin, hostKey: res.hostKey }));
    enterLobby(res);
  });
}

function enterLobby(res) {
  $('#pin').textContent = res.pin.slice(0, 3) + ' ' + res.pin.slice(3);
  $('#site').textContent = res.site;
  $('#qr').src = res.qr || '';
  $('#qr').hidden = !res.qr;
  renderPlayers({ players: [], teams: res.teams || 0 });
  show('lobby');
}

function renderPlayers({ players, teams }) {
  $('#countLine').textContent = count(players.length, '{n} player joined', '{n} players joined');
  $('#startBtn').disabled = players.length === 0;
  $('#teamSel').value = String(teams || 0);
  const chips = $('#chips');
  chips.replaceChildren();
  for (const p of players) {
    const c = el('button', `chip${p.connected ? '' : ' off'}${p.team ? ' team-' + p.team.toLowerCase() : ''}`, p.name);
    c.title = p.team ? `${teamLabel(p.team)} · ${t('Remove this player')}` : t('Remove this player');
    c.onclick = () => {
      if (confirm(t('Remove {name} from the game?', { name: p.name }))) socket.emit('host:kick', { id: p.id });
    };
    chips.append(c);
  }
}

function leaveGame() {
  sessionStorage.removeItem(SESSION);
  socket.emit('host:close');
  openLibrary();
}

$('#teamSel').onchange = () => socket.emit('host:teams', { teams: Number($('#teamSel').value) });
$('#startBtn').onclick = () => socket.emit('host:start');
$('#closeBtn').onclick = leaveGame;
$('#skipBtn').onclick = () => socket.emit('host:skip');
$('#nextBtn').onclick = () => socket.emit('host:next');
$('#doneBtn').onclick = leaveGame;
$('#csvBtn').onclick = () => {
  if (!finalData) return;
  const rows = [['Rank', 'Name', 'Team', 'Score', 'Correct', 'Questions'], ...finalData.leaderboard.map((p) => [p.rank, p.name, p.team || '', p.score, p.correct, finalData.total])];
  download('quiz-results.csv', toCsv(rows), 'text/csv');
};

socket.on('host:players', renderPlayers);

// The game was ended from somewhere else, for example its quiz was deleted in another tab
socket.on('host:closed', () => {
  sessionStorage.removeItem(SESSION);
  if (!$('#v-auth').hidden) return;
  openLibrary();
});

const answeredLine = (answered, players) => ($('#answeredLine').textContent = t('{answered} of {players} answered', { answered, players }));

socket.on('host:question', (q) => {
  const typed = q.type === 'text';
  $('#qNum').textContent = questionLabel(q);
  $('#qText').textContent = q.text;
  setImage($('#qImage'), q.image);
  answeredLine(q.answered, q.players);
  $('#tiles').replaceChildren(...q.options.map((o, i) => tile(o, i)));
  // The question shows straight away; the options appear when the "3, 2, 1" is over
  $('#tiles').hidden = true;
  $('#typeHint').hidden = true;
  $('#clock').textContent = '';
  $('#barFill').style.transform = 'scaleX(1)';
  show('question');
  stopTimer();
  stopCountdown = runCountdown($('#countdown'), q.startsIn, () => Sfx.count(), () => {
    if (q.startsIn > 0) Sfx.go();
    $('#tiles').hidden = typed;
    $('#typeHint').hidden = !typed;
    let last = null;
    stopTimer = runClock($('#clock'), $('#barFill'), q.remaining, q.duration, (secs) => {
      if (secs > 0 && secs <= 5 && secs !== last) {
        last = secs;
        Sfx.tick();
      }
    });
  });
});

socket.on('host:answered', ({ answered, players }) => answeredLine(answered, players));

function board(list, rows, withCorrect) {
  list.replaceChildren(
    ...rows.map((p, i) => {
      const li = el('li', i === 0 ? 'first' : '');
      const name = p.team ? `${i + 1}. ${p.name} (${t(p.team)})` : `${i + 1}. ${p.name}`;
      li.append(el('span', 'who', name), el('span', '', withCorrect ? t('{score} · {correct} correct', { score: p.score, correct: p.correct }) : String(p.score)));
      return li;
    })
  );
  if (!rows.length) list.append(el('li', '', t('No players')));
}

function renderTeams(box, teams) {
  box.replaceChildren();
  if (!teams) return;
  box.append(el('h2', '', t('Teams')));
  const list = el('ol', 'board');
  teams.forEach((tm, i) => {
    const li = el('li', `team-${tm.name.toLowerCase()}`);
    li.append(el('span', 'who', `${i + 1}. ${teamLabel(tm.name)} (${count(tm.members, '{n} player', '{n} players')})`), el('span', '', String(tm.score)));
    list.append(li);
  });
  box.append(list, el('p', 'muted hint', t('A team’s score is the average of its players, so a bigger team has no advantage.')));
}

socket.on('host:reveal', (r) => {
  Sfx.reveal();
  $('#rNum').textContent = questionLabel(r);
  $('#rText').textContent = r.text;
  const typed = r.type === 'text';
  $('#rTiles').hidden = typed;
  $('#rTyped').hidden = !typed;
  if (typed) {
    $('#rTyped').replaceChildren(
      el('div', 'muted', count(r.answers.length, 'Accepted answer', 'Accepted answers')),
      el('div', 'qtext', r.answers.join(' · ')),
      el('div', '', t('{right} of {answered} got it right', { right: r.correctCount, answered: r.answeredCount }))
    );
  } else {
    $('#rTiles').replaceChildren(
      ...r.options.map((o, i) => {
        const right = r.type === 'choice' && i === r.correct;
        const tl = tile(o, i, r.type === 'poll' ? '' : right ? 'right' : 'dim');
        if (right) tl.append(el('span', 'mark', '✓'));
        const c = el('span', 'count', r.counts[i]);
        c.title = t('Players who chose this');
        tl.append(c);
        return tl;
      })
    );
  }
  board($('#rBoard'), r.leaderboard);
  renderTeams($('#rTeams'), r.teams);
  $('#nextBtn').textContent = r.isLast ? t('Show final results') : t('Next question');
  show('reveal');
});

socket.on('host:final', (f) => {
  Sfx.fanfare();
  finalData = f;
  $('#fTitle').textContent = `${f.title} · ${count(f.leaderboard.length, '{n} player', '{n} players')}`;
  renderTeams($('#fTeams'), f.teams);
  board($('#fBoard'), f.leaderboard, true);
  show('final');
});

// ---------- reports ----------

const when = (ms) => new Date(ms).toLocaleString(LANG === 'hi' ? 'hi-IN' : undefined, { dateStyle: 'medium', timeStyle: 'short' });
const percent = (part, whole) => (whole ? Math.round((100 * part) / whole) : 0);

// What one player answered to one question, as a short line
function answerLine(q, a, n) {
  const given = a.a == null ? t('no answer') : q.type === 'text' ? a.a : q.options[a.a] ?? '?';
  const mark = a.ok == null ? '🗳️' : a.ok ? '✓' : a.a == null ? '—' : '✗';
  const line = el('div', `ans ${a.ok ? 'good' : a.ok === false ? 'bad' : ''}`);
  line.append(el('span', '', `${mark} ${t('Q{n}', { n })}: ${given}`), el('span', 'muted', a.pts ? `+${a.pts}` : ''));
  return line;
}

function playerDetails(rank, label, questions, answers) {
  const d = el('details', 'card');
  d.append(el('summary', '', `${rank}. ${label}`));
  questions.forEach((q, i) => d.append(answerLine(q, (answers || [])[i] || { a: null, ok: q.type === 'poll' ? null : false, pts: 0 }, i + 1)));
  return d;
}

async function openReports() {
  show('reports');
  $('#repError').textContent = '';
  const list = $('#reportList');
  list.replaceChildren(el('div', 'muted', t('Loading…')));
  let reports;
  try {
    reports = (await api('GET', '/api/reports')).reports;
  } catch (err) {
    list.replaceChildren();
    $('#repError').textContent = err.message;
    return;
  }
  list.replaceChildren();
  if (!reports.length) list.append(el('div', 'card muted', t('No reports yet. Finish a game and it will appear here.')));
  for (const r of reports) {
    const item = el('div', 'card quiz-item');
    const info = el('div');
    info.append(el('h3', '', r.title), el('div', 'muted', `${when(r.played)} · ${count(r.players, '{n} player', '{n} players')}`));
    const btns = el('div', 'row');
    const open = el('button', '', t('Open'));
    open.onclick = () => openReport(r.id);
    const del = el('button', 'danger', t('Delete'));
    del.onclick = async () => {
      if (!confirm(t('Delete this report? This cannot be undone.'))) return;
      await api('DELETE', `/api/reports/${r.id}`).catch((err) => ($('#repError').textContent = err.message));
      openReports();
    };
    btns.append(open, del);
    item.append(info, btns);
    list.append(item);
  }
}

async function openReport(id) {
  let r;
  try {
    r = (await api('GET', `/api/reports/${id}`)).report;
  } catch (err) {
    $('#repError').textContent = err.message;
    return;
  }
  const players = r.players.length;
  const scored = r.questions.filter((q) => q.type !== 'poll').length;
  const average = players ? Math.round(r.players.reduce((n, p) => n + p.score, 0) / players) : 0;
  $('#repTitle').textContent = r.title;
  $('#repMeta').textContent = `${when(r.played)} · ${count(players, '{n} player', '{n} players')} · ${t('average score {n}', { n: average })}`;
  renderTeams($('#repTeams'), r.teams);

  const numbered = r.questions.map((q, i) => ({ ...q, n: i + 1 }));
  const hard = numbered.filter((q) => q.type !== 'poll').sort((a, b) => a.right - b.right).slice(0, 3);
  $('#repHard').replaceChildren(
    ...hard.map((q) => {
      const row = el('div', 'card');
      row.append(el('strong', '', `${t('Q{n}', { n: q.n })}: ${q.text}`), el('div', 'muted', t('{percent}% got it right ({right} of {players})', { percent: percent(q.right, players), right: q.right, players })));
      return row;
    })
  );
  if (!hard.length) $('#repHard').append(el('div', 'muted', t('This quiz had only polls.')));

  $('#repPlayers').replaceChildren(
    ...r.players.map((p) => playerDetails(p.rank, `${p.name}${p.team ? ` (${teamLabel(p.team)})` : ''} — ${t('{score} points · {correct} of {total} correct', { score: p.score, correct: p.correct, total: scored })}`, r.questions, p.answers))
  );

  $('#repQuestions').replaceChildren(
    ...numbered.map((q) => {
      const card = el('div', 'card stack');
      card.append(el('strong', '', `${t('Q{n}', { n: q.n })}: ${q.text}`));
      if (q.type === 'text') card.append(el('div', 'muted', `${count(q.answers.length, 'Accepted answer', 'Accepted answers')}: ${q.answers.join(' · ')}`));
      else {
        q.options.forEach((o, i) => {
          const row = el('div', `ans ${q.type === 'choice' && i === q.correct ? 'good' : ''}`);
          row.append(el('span', '', `${LETTERS[i]}. ${o}${q.type === 'choice' && i === q.correct ? ' ✓' : ''}`), el('span', 'muted', String(q.counts[i] || 0)));
          card.append(row);
        });
      }
      card.append(el('div', 'muted', q.type === 'poll' ? t('Poll · {answered} of {players} voted', { answered: q.answered, players }) : t('{percent}% got it right ({right} of {players})', { percent: percent(q.right, players), right: q.right, players })));
      return card;
    })
  );

  $('#repCsv').onclick = () => {
    const cellFor = (q, a) => (!a || a.a == null ? '' : q.type === 'text' ? a.a : q.options[a.a] ?? '');
    const rows = [['Rank', 'Name', 'Team', 'Score', 'Correct', ...r.questions.map((q, i) => `Q${i + 1}: ${q.text}`)], ...r.players.map((p) => [p.rank, p.name, p.team || '', p.score, p.correct, ...r.questions.map((q, i) => cellFor(q, p.answers[i]))])];
    download('quiz-report.csv', toCsv(rows), 'text/csv');
  };
  show('report');
}
$('#repBack').onclick = openReports;

// ---------- homework ----------

const hwLink = (id) => `${location.origin}/hw.html?c=${id}`;
let homeworkQuiz = null;

function askHomework(quiz) {
  const msg = problem(quiz);
  if (msg) {
    $('#libError').textContent = t('“{title}” cannot start yet: {problem}', { title: quiz.title, problem: msg });
    return;
  }
  homeworkQuiz = quiz;
  $('#hwDialogTitle').textContent = t('Give “{title}” as homework', { title: quiz.title });
  $('#hwDeadline').value = '';
  $('#hwDialogError').textContent = '';
  $('#hwDialog').showModal();
}
$('#hwCancel').onclick = () => $('#hwDialog').close('cancel');
$('#hwCreate').onclick = async (e) => {
  e.preventDefault();
  const value = $('#hwDeadline').value;
  const deadline = value ? new Date(value).getTime() : null;
  if (deadline && deadline < Date.now()) {
    $('#hwDialogError').textContent = t('Choose a date and time that is still to come.');
    return;
  }
  try {
    const { homework } = await api('POST', '/api/homework', { quizId: homeworkQuiz.id, deadline });
    $('#hwDialog').close('ok');
    await openHomework();
    $('#hwNote').textContent = t('The link is ready. Copy it and send it to your students: {link}', { link: hwLink(homework.id) });
  } catch (err) {
    $('#hwDialogError').textContent = err.message;
  }
};

async function openHomework() {
  show('homework');
  $('#hwError').textContent = '';
  $('#hwNote').textContent = '';
  const list = $('#hwList');
  list.replaceChildren(el('div', 'muted', t('Loading…')));
  let items;
  try {
    items = (await api('GET', '/api/homework')).homework;
  } catch (err) {
    list.replaceChildren();
    $('#hwError').textContent = err.message;
    return;
  }
  list.replaceChildren();
  if (!items.length) list.append(el('div', 'card muted', t('No homework yet.')));
  for (const h of items) {
    const item = el('div', 'card stack');
    const closed = h.deadline && Date.now() > h.deadline;
    const head = el('div', 'quiz-item');
    const info = el('div');
    info.append(
      el('h3', '', h.title),
      el('div', 'muted', `${h.deadline ? t(closed ? 'Closed on {date}' : 'Open until {date}', { date: when(h.deadline) }) : t('No last date')} · ${t('{started} started · {finished} finished', { started: h.started, finished: h.finished })}`)
    );
    const btns = el('div', 'row');
    const copy = el('button', '', t('Copy link'));
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(hwLink(h.id));
        copy.textContent = t('Copied');
      } catch {
        link.select(); // no clipboard access: the link is selected so it can be copied by hand
      }
    };
    const results = el('button', 'ghost', t('Results'));
    results.onclick = () => openHomeworkDetail(h.id);
    const del = el('button', 'danger', t('Delete'));
    del.onclick = async () => {
      if (!confirm(t('Delete this homework and all its results? This cannot be undone.'))) return;
      await api('DELETE', `/api/homework/${h.id}`).catch((err) => ($('#hwError').textContent = err.message));
      openHomework();
    };
    btns.append(copy, results, del);
    head.append(info, btns);
    const link = el('input');
    link.type = 'text';
    link.readOnly = true;
    link.value = hwLink(h.id);
    link.setAttribute('aria-label', t('Homework link'));
    link.onfocus = () => link.select();
    item.append(head, link);
    list.append(item);
  }
}

async function openHomeworkDetail(id) {
  let h;
  try {
    h = (await api('GET', `/api/homework/${id}`)).homework;
  } catch (err) {
    $('#hwError').textContent = err.message;
    return;
  }
  const total = h.questions.length;
  const scored = h.questions.filter((q) => q.type !== 'poll').length;
  const finished = h.attempts.filter((a) => a.finished).length;
  $('#hwTitle').textContent = h.title;
  $('#hwMeta').textContent = `${h.deadline ? t('Open until {date}', { date: when(h.deadline) }) : t('No last date')} · ${t('{started} started · {finished} finished', { started: h.attempts.length, finished })}`;
  const box = $('#hwPlayers');
  box.replaceChildren(
    ...h.attempts.map((a, i) =>
      playerDetails(
        i + 1,
        `${a.name} — ${t('{score} points · {correct} of {total} correct', { score: a.score, correct: a.correct, total: scored })} · ${a.finished ? t('finished {date}', { date: when(a.finished) }) : t('not finished ({done} of {total} done)', { done: a.done, total })}`,
        h.questions.slice(0, a.finished ? total : a.done),
        a.answers
      )
    )
  );
  if (!h.attempts.length) box.append(el('div', 'card muted', t('Nobody has started yet.')));
  $('#hwCsv').onclick = () => {
    const cellFor = (q, a) => (!a || a.a == null ? '' : q.type === 'text' ? a.a : q.options[a.a] ?? '');
    const rows = [['Name', 'Score', 'Correct', 'Finished', ...h.questions.map((q, i) => `Q${i + 1}: ${q.text}`)], ...h.attempts.map((a) => [a.name, a.score, a.correct, a.finished ? new Date(a.finished).toISOString() : '', ...h.questions.map((q, i) => cellFor(q, a.answers[i]))])];
    download('homework-results.csv', toCsv(rows), 'text/csv');
  };
  show('hwdetail');
}
$('#hwBack').onclick = openHomework;

// ---------- connection ----------

socket.on('connect', () => {
  $('#conn').hidden = true;
  let s = null;
  try {
    s = JSON.parse(sessionStorage.getItem(SESSION));
  } catch {}
  if (!s) return;
  socket.emit('host:rejoin', s, (res) => {
    if (!res.ok) {
      sessionStorage.removeItem(SESSION);
      return;
    }
    if (res.state === 'lobby') enterLobby(res);
    // other states arrive as events straight after this
  });
});
socket.on('disconnect', () => ($('#conn').hidden = false));

paintSound();
if (resetToken) show('reset');
else
  api('GET', '/api/me')
    .then(({ user }) => enterApp(user))
    .catch(() => showAuth());
