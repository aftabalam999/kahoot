const $ = (s) => document.querySelector(s);
const LETTERS = ['A', 'B', 'C', 'D'];
const SESSION = 'quizrush.player';
const socket = io();
let me = null; // { pin, playerId, name }
let stopTimer = () => {};

function show(name) {
  for (const s of document.querySelectorAll('section')) s.hidden = s.id !== 'v-' + name;
  if (name !== 'question') stopTimer();
  $('#footer').hidden = !me || ['role', 'join', 'wait', 'final'].includes(name);
}
function saved() {
  try {
    return JSON.parse(localStorage.getItem(SESSION));
  } catch {
    return null;
  }
}
function forget() {
  me = null;
  localStorage.removeItem(SESSION);
}
function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

const ROLE = 'quizrush.role';
const params = new URLSearchParams(location.search);
const urlPin = params.get('pin');
if (params.get('role') === 'choose') {
  localStorage.removeItem(ROLE);
  history.replaceState(null, '', '/');
}

// Back to the very first screen: "teacher or student". Used whenever there is no live game to be in.
function toStart(note) {
  forget();
  if (localStorage.getItem(ROLE) === 'student') localStorage.removeItem(ROLE);
  history.replaceState(null, '', '/');
  $('#pin').value = '';
  $('#joinError').textContent = '';
  $('#roleNote').textContent = note || '';
  show('role');
}

// Where a page load lands:
//   in a game that is still running  -> back into that game (a refresh or a locked phone must not throw a student out)
//   a QR code or PIN link            -> the join screen
//   a teacher                        -> the teacher page
//   anything else                    -> "teacher or student"
const old = saved();
if (old && (!urlPin || urlPin === old.pin)) {
  show('wait'); // the connect handler below tries to rejoin, and goes to the start if the game is gone
} else if (urlPin) {
  $('#pin').value = urlPin.replace(/\D/g, '').slice(0, 6);
  show('join');
  $('#name').focus();
} else if (localStorage.getItem(ROLE) === 'teacher') {
  location.replace('/host.html');
} else {
  show('role');
}

$('#roleTeacher').onclick = () => {
  localStorage.setItem(ROLE, 'teacher');
  location.href = '/host.html';
};
$('#roleStudent').onclick = () => {
  $('#roleNote').textContent = '';
  show('join');
  $('#pin').focus();
};

function join(data, onFail) {
  socket.emit('player:join', data, (res) => {
    if (!res.ok) return onFail(res.error);
    me = { pin: res.pin, playerId: res.playerId, name: res.name };
    localStorage.setItem(SESSION, JSON.stringify(me));
    $('#fName').textContent = me.name;
  });
}

$('#joinForm').onsubmit = (e) => {
  e.preventDefault();
  $('#joinError').textContent = '';
  const pin = $('#pin').value.replace(/\D/g, '');
  if (pin.length !== 6) {
    $('#joinError').textContent = 'The PIN has 6 digits.';
    return;
  }
  const before = saved();
  join({ pin, name: $('#name').value, playerId: before && before.pin === pin ? before.playerId : undefined }, (err) => {
    $('#joinError').textContent = err || 'Could not join. Try again.';
  });
};

// After a dropped connection or a reload, go straight back into the same game.
socket.on('connect', () => {
  $('#conn').hidden = true;
  const s = me || saved();
  if (!s || (urlPin && urlPin !== s.pin)) return;
  join({ pin: s.pin, playerId: s.playerId }, () => toStart('That game has ended.'));
});
socket.on('disconnect', () => ($('#conn').hidden = false));

socket.on('p:lobby', ({ name }) => {
  $('#lobbyName').textContent = name;
  $('#fScore').textContent = '';
  show('lobby');
});

socket.on('p:question', (q) => {
  if (q.answered) return show('sent');
  const worth = { 0: 'No points', 2: 'Double points', 3: 'Triple points' }[q.points];
  $('#qNum').textContent = `Question ${q.index + 1} of ${q.total}` + (worth ? ` · ${worth}` : '');
  $('#qText').textContent = q.text;
  const box = $('#answers');
  box.replaceChildren(
    ...q.options.map((text, i) => {
      const b = document.createElement('button');
      b.className = 'o' + i;
      const letter = document.createElement('span');
      letter.className = 'letter';
      letter.textContent = LETTERS[i];
      const label = document.createElement('span');
      label.textContent = text;
      b.append(letter, label);
      b.onclick = () => {
        for (const x of box.children) x.disabled = true;
        socket.emit('player:answer', { choice: i }, (res) => {
          if (res && res.ok) show('sent');
        });
      };
      return b;
    })
  );
  show('question');
  stopTimer();
  const end = Date.now() + q.remaining;
  const tick = () => {
    const left = Math.max(0, end - Date.now());
    $('#clock').textContent = Math.ceil(left / 1000);
    $('#barFill').style.transform = `scaleX(${q.duration ? left / q.duration : 0})`;
  };
  tick();
  const id = setInterval(tick, 100);
  stopTimer = () => clearInterval(id);
});

// The leaderboard on the phone: a podium for the top three, then places 4 to 10, then the player's own place
function renderBoard(box, top, rank, of, score, heading) {
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  box.replaceChildren();
  if (!top || !top.length) return;
  box.append(el('h2', 'boardTitle', heading));

  const podium = el('div', 'podium');
  const medals = ['🥇', '🥈', '🥉'];
  top.slice(0, 3).forEach((p, i) => {
    const card = el('div', `pod p${i + 1}${rank === i + 1 ? ' me' : ''}`);
    card.append(el('div', 'medal', medals[i]), el('div', 'nm', p.name), el('div', 'sc', String(p.score)));
    if (rank === i + 1) card.append(el('div', 'youTag', 'You'));
    podium.append(card);
  });
  box.append(podium);

  if (top.length > 3) {
    const list = el('ol', 'board small');
    top.slice(3).forEach((p, i) => {
      const li = el('li', rank === i + 4 ? 'me' : '');
      li.append(el('span', 'who', `${i + 4}. ${p.name}${rank === i + 4 ? ' (you)' : ''}`), el('span', '', String(p.score)));
      list.append(li);
    });
    box.append(list);
  }

  // Outside the top ten: the player's own row comes after a gap, so they still see their name and place
  if (rank > top.length) {
    box.append(el('div', 'gapDots', '⋮'));
    const own = el('ol', 'board small');
    const li = el('li', 'me');
    li.append(el('span', 'who', `${rank}. ${me ? me.name : 'You'} (you)`), el('span', '', String(score)));
    own.append(li);
    box.append(own);
  }

  const mine = el('div', 'myRank');
  mine.append(el('span', '', `Your rank: ${ordinal(rank)} of ${of}`), el('span', '', `${score} points`));
  box.append(mine);
}

socket.on('p:result', (r) => {
  const v = $('#verdict');
  v.className = 'verdict ' + (r.correct ? 'good' : r.answered ? 'bad' : 'none');
  $('#rMark').textContent = r.correct ? '✓' : r.answered ? '✗' : '⏰';
  $('#rTitle').textContent = r.correct ? 'Correct!' : r.answered ? 'Not this time' : "Time's up";
  const bonus = { 2: ' (double points)', 3: ' (triple points)' }[r.worth] || '';
  $('#rPoints').textContent = !r.correct ? '' : r.worth === 0 ? 'This question had no points' : `+${r.points} points${bonus}`;
  $('#rAnswer').textContent = r.correct ? '' : `Correct answer: ${r.correctText}`;
  $('#rAnswer').hidden = r.correct;
  renderBoard($('#rBoard'), r.top, r.rank, r.of, r.score, 'Leaderboard');
  $('#fScore').textContent = `${r.score} points`;
  show('result');
});

socket.on('p:final', (f) => {
  localStorage.removeItem(SESSION); // a finished game should not come back on the next visit
  $('#fRank').textContent = `${ordinal(f.rank)} of ${f.of}`;
  $('#fDetail').textContent = `${f.score} points · ${f.correct} of ${f.total} correct`;
  renderBoard($('#fBoard'), f.top, f.rank, f.of, f.score, 'Final leaderboard');
  show('final');
});

socket.on('p:kicked', () => toStart('The teacher removed you from this game.'));
socket.on('p:closed', () => toStart('The teacher ended this game.'));
$('#againBtn').onclick = () => toStart();
