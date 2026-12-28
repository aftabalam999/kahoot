// Small helpers shared by the teacher page, the player page and the homework page.
const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const LETTERS = ['A', 'B', 'C', 'D'];

// ---------- language ----------
// English text is the key. Hindi lives in hi.js; anything missing there simply stays in English.
const LANG = localStorage.getItem('quizrush.lang') === 'hi' ? 'hi' : 'en';
document.documentElement.lang = LANG;

function t(text, vars) {
  let out = (LANG === 'hi' && window.HI && window.HI[text]) || text;
  if (vars) for (const k in vars) out = out.split(`{${k}}`).join(vars[k]);
  return out;
}
// "1 question" / "5 questions"
const count = (n, one, many) => t(n === 1 ? one : many, { n });

// Text written in the HTML is translated once when the page loads
function translatePage() {
  if (LANG !== 'hi' || !window.HI) return;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    const key = n.nodeValue.trim();
    if (key && window.HI[key]) n.nodeValue = n.nodeValue.replace(key, window.HI[key]);
  }
  for (const e of document.querySelectorAll('[placeholder], [aria-label], [title], [alt]')) {
    for (const attr of ['placeholder', 'aria-label', 'title', 'alt']) {
      const v = e.getAttribute(attr);
      if (v && window.HI[v]) e.setAttribute(attr, window.HI[v]);
    }
  }
  if (window.HI[document.title]) document.title = window.HI[document.title];
}

function setUpLanguageButton() {
  const b = $('#langBtn');
  if (!b) return;
  b.textContent = LANG === 'hi' ? 'English' : 'हिन्दी';
  b.onclick = () => {
    localStorage.setItem('quizrush.lang', LANG === 'hi' ? 'en' : 'hi');
    location.reload();
  };
}
document.addEventListener('DOMContentLoaded', () => {
  translatePage();
  setUpLanguageButton();
});

// ---------- small pieces ----------

function ordinal(n) {
  if (LANG === 'hi') return String(n);
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

const worthLabel = (n) => (n === 0 ? t('No points') : n === 2 ? t('Double points') : n === 3 ? t('Triple points') : '');
const questionLabel = (q) => {
  const base = t('Question {n} of {total}', { n: q.index + 1, total: q.total });
  const extra = q.type === 'poll' ? t('Poll') : worthLabel(q.points);
  return extra ? `${base} · ${extra}` : base;
};
const teamLabel = (name) => t('Team {name}', { name: t(name) });
const imageUrl = (id) => `/img/${id}`;

// Shows or hides a question's picture
function setImage(img, id) {
  img.hidden = !id;
  if (id) img.src = imageUrl(id);
  else img.removeAttribute('src');
}

// A countdown bar and number. Returns a function that stops it.
function runClock(clockEl, barEl, remaining, duration, onTick) {
  const end = Date.now() + remaining;
  const tick = () => {
    const left = Math.max(0, end - Date.now());
    const secs = Math.ceil(left / 1000);
    clockEl.textContent = secs;
    barEl.style.transform = `scaleX(${duration ? left / duration : 0})`;
    if (onTick) onTick(secs);
  };
  tick();
  const id = setInterval(tick, 100);
  return () => clearInterval(id);
}

// The "3, 2, 1" before a question. Calls done() when it reaches zero. Returns a function that cancels it.
function runCountdown(box, ms, onNumber, done) {
  if (ms <= 0) {
    box.hidden = true;
    done();
    return () => {};
  }
  box.hidden = false;
  const end = Date.now() + ms;
  let last = null;
  const tick = () => {
    const left = end - Date.now();
    if (left <= 0) {
      clearInterval(id);
      box.hidden = true;
      done();
      return;
    }
    const n = Math.ceil(left / 1000);
    if (n !== last) {
      last = n;
      box.textContent = n;
      if (onNumber) onNumber(n);
    }
  };
  const id = setInterval(tick, 50);
  tick();
  return () => {
    clearInterval(id);
    box.hidden = true;
  };
}

// The leaderboard on a phone: a podium for the top three, then places 4 to 10, then the player's own place
function renderBoard(box, top, rank, of, score, heading, myName) {
  box.replaceChildren();
  if (!top || !top.length) return;
  box.append(el('h2', 'boardTitle', heading));

  const podium = el('div', 'podium');
  const medals = ['🥇', '🥈', '🥉'];
  top.slice(0, 3).forEach((p, i) => {
    const card = el('div', `pod p${i + 1}${rank === i + 1 ? ' me' : ''}`);
    card.append(el('div', 'medal', medals[i]), el('div', 'nm', p.name), el('div', 'sc', String(p.score)));
    if (rank === i + 1) card.append(el('div', 'youTag', t('You')));
    podium.append(card);
  });
  box.append(podium);

  const you = ` (${t('you')})`;
  if (top.length > 3) {
    const list = el('ol', 'board small');
    top.slice(3).forEach((p, i) => {
      const li = el('li', rank === i + 4 ? 'me' : '');
      li.append(el('span', 'who', `${i + 4}. ${p.name}${rank === i + 4 ? you : ''}`), el('span', '', String(p.score)));
      list.append(li);
    });
    box.append(list);
  }

  // Outside the top ten: the player's own row comes after a gap, so they still see their name and place
  if (rank > top.length) {
    box.append(el('div', 'gapDots', '⋮'));
    const own = el('ol', 'board small');
    const li = el('li', 'me');
    li.append(el('span', 'who', `${rank}. ${myName || t('You')}${you}`), el('span', '', String(score)));
    own.append(li);
    box.append(own);
  }

  const mine = el('div', 'myRank');
  mine.append(el('span', '', t('Your rank: {rank} of {of}', { rank: ordinal(rank), of })), el('span', '', t('{n} points', { n: score })));
  box.append(mine);
}

// What a player is told after a question. Used by live games and homework.
function showVerdict(r) {
  const poll = r.type === 'poll';
  $('#verdict').className = 'verdict ' + (poll ? 'none' : r.correct ? 'good' : r.answered ? 'bad' : 'none');
  $('#rMark').textContent = poll ? '🗳️' : r.correct ? '✓' : r.answered ? '✗' : '⏰';
  $('#rTitle').textContent = poll ? (r.answered ? t('Vote counted') : t("Time's up")) : r.correct ? t('Correct!') : r.answered ? t('Not this time') : t("Time's up");
  let pts = '';
  if (r.correct) {
    if (r.worth === 0) pts = t('This question had no points');
    else {
      pts = t('+{n} points', { n: r.points });
      if (r.worth === 2) pts += ` (${t('Double points')})`;
      if (r.worth === 3) pts += ` (${t('Triple points')})`;
    }
  }
  $('#rPoints').textContent = pts;
  const streak = $('#rStreak');
  streak.hidden = !(r.correct && r.streak >= 2);
  if (!streak.hidden) streak.textContent = r.bonus ? t('🔥 {n} in a row! +{bonus} bonus', { n: r.streak, bonus: r.bonus }) : t('🔥 {n} in a row!', { n: r.streak });
  const ans = $('#rAnswer');
  ans.hidden = poll || r.correct || !r.correctText;
  ans.textContent = ans.hidden ? '' : t('Correct answer: {text}', { text: r.correctText });
}

function download(name, text, type) {
  const a = el('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// A CSV file from rows of values. A leading quote stops spreadsheet apps from running a name as a formula.
function toCsv(rows) {
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
  };
  return rows.map((r) => r.map(cell).join(',')).join('\n');
}
