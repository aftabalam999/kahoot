const $ = (s) => document.querySelector(s);
const LETTERS = ['A', 'B', 'C', 'D'];
const SESSION = 'quizrush.player';
const socket = io();
let me = null; // { pin, playerId, name }
let stopTimer = () => {};

function show(name) {
  for (const s of document.querySelectorAll('section')) s.hidden = s.id !== 'v-' + name;
  if (name !== 'question') stopTimer();
  $('#footer').hidden = !me || ['role', 'join', 'gone', 'final'].includes(name);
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

// A QR code or PIN link always means a student. Otherwise ask once and remember.
if (urlPin) {
  localStorage.setItem(ROLE, 'student');
  $('#pin').value = urlPin.replace(/\D/g, '').slice(0, 6);
  show('join');
  $('#name').focus();
} else if (localStorage.getItem(ROLE) === 'teacher') {
  location.replace('/host.html');
} else if (localStorage.getItem(ROLE) === 'student') {
  show('join');
} else {
  show('role');
}

$('#roleTeacher').onclick = () => {
  localStorage.setItem(ROLE, 'teacher');
  location.href = '/host.html';
};
$('#roleStudent').onclick = () => {
  localStorage.setItem(ROLE, 'student');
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
  const old = saved();
  join({ pin, name: $('#name').value, playerId: old && old.pin === pin ? old.playerId : undefined }, (err) => {
    $('#joinError').textContent = err || 'Could not join. Try again.';
  });
};

// After a dropped connection or a reload, go straight back into the same game.
socket.on('connect', () => {
  $('#conn').hidden = true;
  const s = me || saved();
  if (!s || (urlPin && urlPin !== s.pin) || localStorage.getItem(ROLE) !== 'student') return;
  join({ pin: s.pin, playerId: s.playerId }, () => {
    forget();
    show(localStorage.getItem(ROLE) === 'student' ? 'join' : 'role');
  });
});
socket.on('disconnect', () => ($('#conn').hidden = false));

socket.on('p:lobby', ({ name }) => {
  $('#lobbyName').textContent = name;
  $('#fScore').textContent = '';
  show('lobby');
});

socket.on('p:question', (q) => {
  if (q.answered) return show('sent');
  $('#qNum').textContent = `Question ${q.index + 1} of ${q.total}`;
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

socket.on('p:result', (r) => {
  const v = $('#verdict');
  v.className = 'verdict ' + (r.correct ? 'good' : r.answered ? 'bad' : 'none');
  $('#rMark').textContent = r.correct ? '✓' : r.answered ? '✗' : '⏰';
  $('#rTitle').textContent = r.correct ? 'Correct!' : r.answered ? 'Not this time' : "Time's up";
  $('#rPoints').textContent = r.correct ? `+${r.points} points` : '';
  $('#rAnswer').textContent = r.correct ? `You are ${ordinal(r.rank)} of ${r.of}.` : `Correct answer: ${r.correctText}. You are ${ordinal(r.rank)} of ${r.of}.`;
  $('#fScore').textContent = `${r.score} points`;
  show('result');
});

socket.on('p:final', (f) => {
  localStorage.removeItem(SESSION); // a finished game should not come back on the next visit
  $('#fRank').textContent = `${ordinal(f.rank)} of ${f.of}`;
  $('#fDetail').textContent = `${f.score} points · ${f.correct} of ${f.total} correct`;
  show('final');
});

function gone(title) {
  forget();
  $('#goneTitle').textContent = title;
  show('gone');
}
socket.on('p:kicked', () => gone('The presenter removed you from this game.'));
socket.on('p:closed', () => gone('The presenter ended this game.'));

const restart = () => {
  forget();
  history.replaceState(null, '', '/');
  $('#pin').value = '';
  show('join');
};
$('#againBtn').onclick = restart;
$('#goneBtn').onclick = restart;
