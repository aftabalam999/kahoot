// Only people who chose "teacher" get the quiz builder; everyone else goes to the role screen.
if (localStorage.getItem('quizrush.role') !== 'teacher') location.replace('/');

const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const LETTERS = ['A', 'B', 'C', 'D'];
const STORE = 'quizrush.quizzes';
const SESSION = 'quizrush.host';
const TIMES = [10, 20, 30, 45, 60, 90, 120];

const socket = io({ autoConnect: false }); // connects after log in, so the server knows the teacher
let quizzes = [];
let draft = null;
let stopTimer = () => {};
let finalData = null;

async function api(method, url, body) {
  let res;
  try {
    res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new Error('No connection. Check the internet and try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !/\/api\/(login|signup|me)$/.test(url)) showAuth();
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.');
  return data;
}

// ---------- log in ----------

let signup = false;
function setAuthMode(isSignup) {
  signup = isSignup;
  $('#authTitle').textContent = signup ? 'Create a teacher account' : 'Teacher log in';
  $('#authSubmit').textContent = signup ? 'Create account' : 'Log in';
  $('#authSwitchText').textContent = signup ? 'Already have an account?' : 'New here?';
  $('#authSwitch').textContent = signup ? 'Log in' : 'Create a teacher account';
  $('#nameRow').hidden = !signup;
  $('#passHint').hidden = !signup;
  $('#aName').required = signup;
  $('#aPass').autocomplete = signup ? 'new-password' : 'current-password';
  $('#authError').textContent = '';
}
function showAuth() {
  socket.disconnect();
  sessionStorage.removeItem(SESSION);
  $('#who').textContent = '';
  $('#logoutBtn').hidden = true;
  $('#aPass').value = '';
  setAuthMode(false);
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
  renderLibrary();
  show('library');
  socket.connect();
}
function show(name) {
  for (const s of document.querySelectorAll('section')) s.hidden = s.id !== 'v-' + name;
  if (name !== 'question') stopTimer();
  window.scrollTo(0, 0);
}
const blankQ = () => ({ text: '', options: ['', '', '', ''], correct: 0, time: 20, points: 1 });
// How much a question is worth: none, normal, double or triple
const POINTS = [[1, 'Normal points'], [2, 'Double points'], [3, 'Triple points'], [0, 'No points']];
const worth = (n) => (n === 0 ? 'No points' : n === 2 ? 'Double points' : n === 3 ? 'Triple points' : '');
const withWorth = (text, n) => (worth(n) ? `${text} · ${worth(n)}` : text);

// ---------- library ----------

function renderLibrary() {
  const list = $('#quizList');
  list.replaceChildren();
  if (!quizzes.length) {
    list.append(el('div', 'card muted', 'No quizzes yet. Press “New quiz” to make your first one.'));
    return;
  }
  for (const q of quizzes) {
    const item = el('div', 'card quiz-item');
    const info = el('div');
    info.append(el('h3', '', q.title || 'Untitled quiz'), el('div', 'muted', `${q.questions.length} question${q.questions.length === 1 ? '' : 's'}`));
    const btns = el('div', 'row');
    const host = el('button', '', 'Start game');
    host.onclick = () => hostQuiz(q);
    const edit = el('button', 'ghost', 'Edit');
    edit.onclick = () => openEditor(q);
    const exp = el('button', 'ghost', 'Export');
    exp.onclick = () => download(`${(q.title || 'quiz').replace(/[^\w-]+/g, '_')}.json`, JSON.stringify({ title: q.title, questions: q.questions }, null, 2), 'application/json');
    const del = el('button', 'danger', 'Delete');
    del.onclick = async () => {
      if (!confirm(`Delete “${q.title}”? This cannot be undone. A game running from this quiz will end for everyone.`)) return;
      try {
        await api('DELETE', `/api/quizzes/${q.id}`);
        quizzes = quizzes.filter((x) => x.id !== q.id);
        renderLibrary();
      } catch (err) {
        $('#libError').textContent = err.message;
      }
    };
    btns.append(host, edit, exp, del);
    item.append(info, btns);
    list.append(item);
  }
}

function download(name, text, type) {
  const a = el('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

$('#newBtn').onclick = () => openEditor(null);
$('#importBtn').onclick = () => $('#importFile').click();
$('#importFile').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data.questions) || !data.questions.length) throw new Error();
    const questions = data.questions.map((q) => {
      const options = [0, 1, 2, 3].map((i) => String((q.options || [])[i] || '').slice(0, 120));
      const correct = Number.isInteger(q.correct) && q.correct >= 0 && q.correct < 4 ? q.correct : 0;
      return { text: String(q.text || '').slice(0, 300), options, correct, time: Number(q.time) || 20, points: [0, 1, 2, 3].includes(q.points) ? q.points : 1 };
    });
    let saved;
    try {
      saved = await api('POST', '/api/quizzes', { title: String(data.title || 'Imported quiz').slice(0, 100), questions });
    } catch (err) {
      $('#libError').textContent = err.message;
      return;
    }
    quizzes.unshift(saved.quiz);
    renderLibrary();
    $('#libError').textContent = '';
  } catch {
    $('#libError').textContent = 'That file is not a quiz exported from QuizRush.';
  }
};

// ---------- editor ----------

function openEditor(quiz) {
  draft = quiz ? JSON.parse(JSON.stringify(quiz)) : { id: null, title: '', questions: [blankQ()] };
  $('#title').value = draft.title;
  $('#editError').textContent = '';
  $('#editNote').textContent = '';
  renderQuestions();
  show('editor');
}

function renderQuestions() {
  const box = $('#questions');
  box.replaceChildren();
  draft.questions.forEach((q, qi) => {
    const card = el('div', 'card qcard stack');
    const head = el('div', 'qhead');
    head.append(el('h3', '', `Question ${qi + 1}`));
    const right = el('div', 'row');
    const time = el('select');
    time.setAttribute('aria-label', 'Time to answer');
    for (const t of TIMES) {
      const o = el('option', '', `${t} seconds`);
      o.value = t;
      time.append(o);
    }
    time.value = TIMES.includes(q.time) ? q.time : 20;
    time.onchange = () => (q.time = Number(time.value));
    const del = el('button', 'danger small', 'Remove');
    del.disabled = draft.questions.length === 1;
    del.onclick = () => {
      draft.questions.splice(qi, 1);
      renderQuestions();
    };
    const pts = el('select');
    pts.setAttribute('aria-label', 'Points for this question');
    for (const [v, label] of POINTS) {
      const o = el('option', '', label);
      o.value = v;
      pts.append(o);
    }
    pts.value = [0, 1, 2, 3].includes(q.points) ? q.points : 1;
    pts.onchange = () => (q.points = Number(pts.value));
    right.append(pts, time, del);
    head.append(right);

    const text = el('textarea');
    text.maxLength = 300;
    text.placeholder = 'Type the question';
    text.setAttribute('aria-label', `Question ${qi + 1} text`);
    text.value = q.text;
    text.oninput = () => (q.text = text.value);
    card.append(head, text);
    let note = null;
    if (q.check) {
      note = el('p', 'error', 'The PDF did not say which answer is correct. Choose it below.');
      card.append(note);
    }

    q.options.forEach((opt, oi) => {
      const row = el('div', 'opt');
      const input = el('input');
      input.type = 'text';
      input.maxLength = 120;
      input.placeholder = oi < 2 ? `Option ${LETTERS[oi]}` : `Option ${LETTERS[oi]} (optional)`;
      input.setAttribute('aria-label', `Question ${qi + 1} option ${LETTERS[oi]}`);
      input.value = opt;
      input.oninput = () => (q.options[oi] = input.value);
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
      pick.append(radio, document.createTextNode('Correct'));
      row.append(el('span', `letter o${oi}`, LETTERS[oi]), input, pick);
      card.append(row);
    });
    box.append(card);
  });
}

$('#title').oninput = (e) => (draft.title = e.target.value);
$('#addQ').onclick = () => {
  draft.questions.push(blankQ());
  renderQuestions();
  $('#questions').lastElementChild.scrollIntoView({ behavior: 'smooth' });
};
$('#backBtn').onclick = () => show('library');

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
    $('#editError').textContent = 'This file is too big. Use a PDF under 20 MB.';
    return;
  }
  $('#editNote').textContent = `Reading ${file.name}…`;
  $('#pdfAddBtn').disabled = true;
  let text;
  try {
    text = await pdfToText(file);
  } catch (err) {
    console.error(err);
    $('#editNote').textContent = '';
    $('#editError').textContent = err && err.name === 'PasswordException' ? 'This PDF is locked with a password. Remove the password and try again.' : 'This file could not be read. Check that it is a PDF.';
    $('#pdfAddBtn').disabled = false;
    return;
  }
  $('#pdfAddBtn').disabled = false;
  $('#editNote').textContent = '';
  if (!text.trim()) {
    $('#editError').textContent = 'No text was found in this PDF. A scanned or photographed page cannot be read; the PDF must contain real text.';
    return;
  }
  const { questions, errors, unanswered } = QuizText.questionsFromText(text, TIMES);
  // A new quiz starts with one empty question; the PDF's questions take its place
  const empty = (q) => !q.text.trim() && q.options.every((o) => !o.trim());
  const kept = draft.questions.filter((q) => !empty(q));
  const added = questions.slice(0, Math.max(0, 200 - kept.length));
  if (added.length) {
    draft.questions = kept.concat(added);
    renderQuestions();
    const need = added.filter((q) => q.check).length;
    $('#editNote').textContent =
      `Added ${added.length} question${added.length === 1 ? '' : 's'} from ${file.name}. ` +
      (need ? `${need} had no answer in the PDF: choose the correct option for ${need === 1 ? 'it' : 'them'}. ` : '') +
      'Check them, then press Save quiz.';
  }
  const problems = errors.slice(0, 5);
  if (errors.length > 5) problems.push(`…and ${errors.length - 5} more questions with problems.`);
  if (questions.length > added.length) problems.push(`${questions.length - added.length} questions were left out: a quiz can have 200 at most.`);
  if (!questions.length && !errors.length) problems.push('No questions were found. Number each question (1. 2. 3.), start each option with A) B) C) D), and add a line like “Answer: B”.');
  $('#editError').textContent = problems.join(' ');
};

// Returns a message for the first problem found, or '' when the quiz can be played.
function problem(quiz) {
  if (!quiz.title.trim()) return 'Give the quiz a title.';
  for (let i = 0; i < quiz.questions.length; i++) {
    const q = quiz.questions[i];
    const n = i + 1;
    if (!q.text.trim()) return `Question ${n} has no text.`;
    if (q.options.filter((o) => o.trim()).length < 2) return `Question ${n} needs at least two options.`;
    if (q.check) return `Question ${n}: choose the correct answer.`;
    if (!q.options[q.correct].trim()) return `Question ${n}: the option marked correct is empty.`;
  }
  return '';
}

$('#saveBtn').onclick = async () => {
  const msg = problem(draft);
  $('#editError').textContent = msg;
  if (msg) return;
  $('#saveBtn').disabled = true;
  try {
    const body = { title: draft.title.trim(), questions: draft.questions };
    if (draft.id) {
      const { quiz } = await api('PUT', `/api/quizzes/${draft.id}`, body);
      quizzes = quizzes.map((q) => (q.id === quiz.id ? quiz : q));
    } else {
      quizzes.unshift((await api('POST', '/api/quizzes', body)).quiz);
    }
    renderLibrary();
    show('library');
  } catch (err) {
    $('#editError').textContent = err.message;
  }
  $('#saveBtn').disabled = false;
};

// ---------- hosting ----------

function hostQuiz(quiz) {
  const msg = problem(quiz);
  if (msg) {
    $('#libError').textContent = `“${quiz.title}” cannot start yet: ${msg}`;
    return;
  }
  // Empty options are dropped, so the correct index has to be worked out again
  const questions = quiz.questions.map((q) => {
    const kept = q.options.map((o, i) => ({ o: o.trim(), i })).filter((x) => x.o);
    return { text: q.text.trim(), options: kept.map((x) => x.o), correct: kept.findIndex((x) => x.i === q.correct), time: q.time, points: q.points ?? 1 };
  });
  socket.emit('host:create', { quiz: { title: quiz.title, questions }, quizId: quiz.id, origin: location.origin }, (res) => {
    if (!res.ok) {
      $('#libError').textContent = res.error;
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
  renderPlayers([]);
  show('lobby');
}

function renderPlayers(players) {
  $('#count').textContent = players.length;
  $('#startBtn').disabled = players.length === 0;
  const chips = $('#chips');
  chips.replaceChildren();
  for (const p of players) {
    const c = el('button', 'chip' + (p.connected ? '' : ' off'), p.name);
    c.title = 'Remove this player';
    c.onclick = () => {
      if (confirm(`Remove ${p.name} from the game?`)) socket.emit('host:kick', { id: p.id });
    };
    chips.append(c);
  }
}

function leaveGame() {
  sessionStorage.removeItem(SESSION);
  socket.emit('host:close');
  renderLibrary();
  show('library');
}

$('#startBtn').onclick = () => socket.emit('host:start');
$('#closeBtn').onclick = leaveGame;
$('#skipBtn').onclick = () => socket.emit('host:skip');
$('#nextBtn').onclick = () => socket.emit('host:next');
$('#doneBtn').onclick = leaveGame;
$('#csvBtn').onclick = () => {
  if (!finalData) return;
  // A leading quote stops spreadsheet apps from running a name as a formula
  const cell = (v) => {
    let s = String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const rows = [['Rank', 'Name', 'Score', 'Correct', 'Questions'], ...finalData.leaderboard.map((p) => [p.rank, p.name, p.score, p.correct, finalData.total])];
  download('quiz-results.csv', rows.map((r) => r.map(cell).join(',')).join('\n'), 'text/csv');
};

function tile(text, i, extraCls) {
  const t = el('div', `tile o${i} ${extraCls || ''}`);
  t.append(el('span', 'letter', LETTERS[i]), el('span', '', text));
  return t;
}

function startTimer(remaining, duration) {
  stopTimer();
  const end = Date.now() + remaining;
  const tick = () => {
    const left = Math.max(0, end - Date.now());
    $('#clock').textContent = Math.ceil(left / 1000);
    $('#barFill').style.transform = `scaleX(${duration ? left / duration : 0})`;
  };
  tick();
  const id = setInterval(tick, 100);
  stopTimer = () => clearInterval(id);
}

socket.on('host:players', ({ players }) => renderPlayers(players));

// The game was ended from somewhere else, for example its quiz was deleted in another tab
socket.on('host:closed', () => {
  sessionStorage.removeItem(SESSION);
  if (!$('#v-auth').hidden) return;
  renderLibrary();
  show('library');
});

socket.on('host:question', (q) => {
  $('#qNum').textContent = withWorth(`Question ${q.index + 1} of ${q.total}`, q.points);
  $('#qText').textContent = q.text;
  $('#answered').textContent = q.answered;
  $('#playersN').textContent = q.players;
  $('#tiles').replaceChildren(...q.options.map((o, i) => tile(o, i)));
  show('question');
  startTimer(q.remaining, q.duration);
});

socket.on('host:answered', ({ answered, players }) => {
  $('#answered').textContent = answered;
  $('#playersN').textContent = players;
});

socket.on('host:reveal', (r) => {
  $('#rNum').textContent = withWorth(`Question ${r.index + 1} of ${r.total}`, r.points);
  $('#rText').textContent = r.text;
  $('#rTiles').replaceChildren(
    ...r.options.map((o, i) => {
      const right = i === r.correct;
      const t = tile(o, i, right ? 'right' : 'dim');
      if (right) t.append(el('span', 'mark', '✓'));
      const c = el('span', 'count', r.counts[i]);
      c.title = 'Players who chose this';
      t.append(c);
      return t;
    })
  );
  board($('#rBoard'), r.leaderboard);
  $('#nextBtn').textContent = r.isLast ? 'Show final results' : 'Next question';
  show('reveal');
});

socket.on('host:final', (f) => {
  finalData = f;
  $('#fTitle').textContent = `${f.title} · ${f.leaderboard.length} player${f.leaderboard.length === 1 ? '' : 's'}`;
  board($('#fBoard'), f.leaderboard, true);
  show('final');
});

function board(list, rows, withCorrect) {
  list.replaceChildren(
    ...rows.map((p, i) => {
      const li = el('li', i === 0 ? 'first' : '');
      li.append(el('span', 'who', `${i + 1}. ${p.name}`), el('span', '', withCorrect ? `${p.score} · ${p.correct} correct` : String(p.score)));
      return li;
    })
  );
  if (!rows.length) list.append(el('li', '', 'No players'));
}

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

api('GET', '/api/me')
  .then(({ user }) => enterApp(user))
  .catch(() => showAuth());
