// The student's page: choose a role, join with a PIN, answer questions, see the leaderboard.
const SESSION = 'quizrush.player';
const ROLE = 'quizrush.role';
const socket = io();
let me = null; // { pin, playerId, name }
let stopTimer = () => {};
let stopCountdown = () => {};

function show(name) {
  for (const s of document.querySelectorAll('section')) s.hidden = s.id !== 'v-' + name;
  if (name !== 'question') {
    stopTimer();
    stopCountdown();
  }
  $('#footer').hidden = !me || ['role', 'join', 'wait', 'final'].includes(name);
  window.scrollTo(0, 0);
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
    $('#joinError').textContent = t('The PIN has 6 digits.');
    return;
  }
  const before = saved();
  join({ pin, name: $('#name').value, playerId: before && before.pin === pin ? before.playerId : undefined }, (err) => {
    $('#joinError').textContent = t(err || 'Could not join. Try again.');
  });
};

// After a dropped connection or a reload, go straight back into the same game.
socket.on('connect', () => {
  $('#conn').hidden = true;
  const s = me || saved();
  if (!s || (urlPin && urlPin !== s.pin)) return;
  join({ pin: s.pin, playerId: s.playerId }, () => toStart(t('That game has ended.')));
});
socket.on('disconnect', () => ($('#conn').hidden = false));

function showTeam(box, team, withRank) {
  box.hidden = !team;
  if (!team) return;
  const name = typeof team === 'string' ? team : team.name;
  box.className = `teamTag team-${name.toLowerCase()}`;
  box.textContent = withRank ? t('{team} · place {rank} of {of} · {score} points', { team: teamLabel(name), rank: team.rank, of: team.of, score: team.score }) : teamLabel(name);
}

socket.on('p:lobby', ({ name, team }) => {
  $('#lobbyHello').textContent = t("You're in, {name}!", { name });
  showTeam($('#lobbyTeam'), team, false);
  $('#fScore').textContent = '';
  show('lobby');
});

function send(answer, lock) {
  lock(true);
  socket.emit('player:answer', answer, (res) => {
    if (res && res.ok) show('sent');
    else lock(false); // for example sent before the countdown ended: let the player try again
  });
}

socket.on('p:question', (q) => {
  if (q.answered) return show('sent');
  $('#qNum').textContent = questionLabel(q);
  $('#qText').textContent = q.text;
  setImage($('#qImage'), q.image);
  const box = $('#answers');
  const form = $('#textForm');
  const typed = q.type === 'text';
  box.replaceChildren();
  $('#textAnswer').value = '';
  if (typed) {
    form.onsubmit = (e) => {
      e.preventDefault();
      const text = $('#textAnswer').value.trim();
      if (text) send({ text }, (on) => (form.querySelector('button').disabled = on));
    };
    form.querySelector('button').disabled = false;
  } else {
    box.append(
      ...q.options.map((text, i) => {
        const b = el('button', 'o' + i);
        b.append(el('span', 'letter', LETTERS[i]), el('span', '', text));
        b.onclick = () => send({ choice: i }, (on) => [...box.children].forEach((x) => (x.disabled = on)));
        return b;
      })
    );
  }
  // The question shows straight away; the answers appear when the "3, 2, 1" is over
  box.hidden = true;
  form.hidden = true;
  $('#clock').textContent = '';
  $('#barFill').style.transform = 'scaleX(1)';
  show('question');
  stopTimer();
  stopCountdown = runCountdown($('#countdown'), q.startsIn, null, () => {
    box.hidden = typed;
    form.hidden = !typed;
    if (typed) $('#textAnswer').focus();
    stopTimer = runClock($('#clock'), $('#barFill'), q.remaining, q.duration);
  });
});

socket.on('p:result', (r) => {
  showVerdict(r);
  showTeam($('#rTeam'), r.team, true);
  renderBoard($('#rBoard'), r.top, r.rank, r.of, r.score, t('Leaderboard'), me && me.name);
  $('#fScore').textContent = t('{n} points', { n: r.score });
  show('result');
});

socket.on('p:final', (f) => {
  localStorage.removeItem(SESSION); // a finished game should not come back on the next visit
  $('#fRank').textContent = t('{rank} of {of}', { rank: ordinal(f.rank), of: f.of });
  $('#fDetail').textContent = t('{score} points · {correct} of {total} correct', { score: f.score, correct: f.correct, total: f.total });
  showTeam($('#fTeam'), f.team, true);
  renderBoard($('#fBoard'), f.top, f.rank, f.of, f.score, t('Final leaderboard'), me && me.name);
  show('final');
});

socket.on('p:kicked', () => toStart(t('The teacher removed you from this game.')));
socket.on('p:closed', () => toStart(t('The teacher ended this game.')));
$('#againBtn').onclick = () => toStart();
