// Homework: a student opens the teacher's link and plays the quiz alone, at their own time.
// The server keeps the clock and the answers; this page only shows questions and sends what was chosen.
const code = (new URLSearchParams(location.search).get('c') || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const KEY = 'quizrush.hw.' + code;
let token = localStorage.getItem(KEY);
let stopTimer = () => {};

function show(name) {
  for (const s of document.querySelectorAll('section')) s.hidden = s.id !== 'v-' + name;
  if (name !== 'question') stopTimer();
  $('#footer').hidden = !['question', 'result'].includes(name);
  window.scrollTo(0, 0);
}
function gone(message) {
  $('#goneTitle').textContent = message;
  show('gone');
}

async function api(method, url, body) {
  let res;
  try {
    res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw Object.assign(new Error(t('No connection. Check the internet and try again.')), { offline: true });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(t(data.error || 'Something went wrong. Try again.')), { status: res.status });
  return data;
}

async function next() {
  let q;
  try {
    q = await api('POST', '/api/hw/next', { token });
  } catch (err) {
    if (err.status === 404) {
      localStorage.removeItem(KEY);
      return gone(err.message);
    }
    $('#qError').textContent = err.message;
    return;
  }
  if (q.done) return showFinal(q);
  showQuestion(q);
}

function showQuestion(q) {
  $('#qNum').textContent = questionLabel(q);
  $('#qText').textContent = q.text;
  $('#qError').textContent = '';
  $('#footScore').textContent = t('{n} points', { n: q.score });
  setImage($('#qImage'), q.image);
  const box = $('#answers');
  const form = $('#textForm');
  const typed = q.type === 'text';
  box.hidden = typed;
  form.hidden = !typed;
  box.replaceChildren();
  $('#textAnswer').value = '';
  let sent = false;
  const send = async (answer) => {
    if (sent) return;
    sent = true;
    stopTimer();
    for (const b of document.querySelectorAll('#answers button, #textForm button')) b.disabled = true;
    try {
      showResult(await api('POST', '/api/hw/answer', { token, ...answer }));
    } catch (err) {
      if (err.status === 409) return next(); // the question was already closed: move on
      sent = false;
      for (const b of document.querySelectorAll('#answers button, #textForm button')) b.disabled = false;
      $('#qError').textContent = err.message;
    }
  };
  if (typed) {
    form.querySelector('button').disabled = false;
    form.onsubmit = (e) => {
      e.preventDefault();
      const text = $('#textAnswer').value.trim();
      if (text) send({ text });
    };
  } else {
    box.append(
      ...q.options.map((text, i) => {
        const b = el('button', 'o' + i);
        b.append(el('span', 'letter', LETTERS[i]), el('span', '', text));
        b.onclick = () => send({ choice: i });
        return b;
      })
    );
  }
  show('question');
  if (typed) $('#textAnswer').focus();
  let over = false;
  stopTimer = runClock($('#clock'), $('#barFill'), q.remaining, q.duration, (secs) => {
    // Time is up: the server marks the question as missed and gives the next one
    if (secs === 0 && !over && !sent) {
      over = true;
      sent = true;
      stopTimer();
      setTimeout(() => showResult({ type: q.type, answered: false, correct: false, points: 0, worth: q.points, streak: 0, isLast: q.index + 1 >= q.total, missed: true }), 1700);
    }
  });
}

function showResult(r) {
  showVerdict(r);
  if (r.score != null) $('#footScore').textContent = t('{n} points', { n: r.score });
  $('#nextBtn').textContent = r.isLast ? t('See my result') : t('Next question');
  $('#nextBtn').disabled = false;
  show('result');
}
$('#nextBtn').onclick = () => {
  $('#nextBtn').disabled = true;
  next();
};

function showFinal(f) {
  localStorage.setItem(KEY, token); // kept, so opening the link again shows the result instead of a second try
  $('#fName').textContent = f.name;
  $('#fScoreBig').textContent = t('{n} points', { n: f.score });
  $('#fDetail').textContent = t('{correct} of {total} correct', { correct: f.correct, total: f.total });
  renderBoard($('#fBoard'), f.top, f.rank, f.of, f.score, t('Leaderboard so far'), f.name);
  show('final');
}

$('#startForm').onsubmit = async (e) => {
  e.preventDefault();
  $('#startError').textContent = '';
  try {
    const res = await api('POST', `/api/hw/${code}/start`, { name: $('#name').value });
    token = res.token;
    localStorage.setItem(KEY, token);
    $('#footName').textContent = res.name;
    next();
  } catch (err) {
    $('#startError').textContent = err.message;
  }
};

(async () => {
  if (!code) return gone(t('This homework link does not work. Check it with your teacher.'));
  if (token) return next(); // came back after a refresh or a closed tab
  try {
    const info = await api('GET', `/api/hw/${code}`);
    if (info.closed) return gone(t('The time for this homework is over.'));
    $('#hwTitle').textContent = info.title;
    const when = info.deadline ? new Date(info.deadline).toLocaleString(LANG === 'hi' ? 'hi-IN' : undefined, { dateStyle: 'medium', timeStyle: 'short' }) : null;
    $('#hwInfo').textContent = count(info.total, '{n} question', '{n} questions') + (when ? ` · ${t('Start before {date}', { date: when })}` : '');
    show('intro');
  } catch (err) {
    gone(err.message);
  }
})();
