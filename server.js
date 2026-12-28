const express = require('express');
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const QRCode = require('qrcode');

const PORT = process.env.PORT || 3000;
const GAME_TTL_MS = 3 * 60 * 60 * 1000; // a game is dropped 3 hours after it was made
const ENDED_TTL_MS = 15 * 60 * 1000;
const MAX_PLAYERS = 1000; // only a guard against abuse; a class of 70 is far below it

const auth = require('./auth');

const app = express();
// Set TRUST_PROXY=1 on a host that sits behind a proxy (Render, Railway), so login limits see the real visitor address
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || 1);
app.use(express.static(path.join(__dirname, 'public')));
// The PDF reader runs in the teacher's browser; these are its two files
app.use('/vendor/pdfjs', express.static(path.join(__dirname, 'node_modules/pdfjs-dist/legacy/build'), { maxAge: '7d' }));
app.use('/api', auth.router);
app.get('/healthz', (req, res) => res.send('ok'));

const server = http.createServer(app);
const io = new Server(server);

/** pin -> game */
const games = new Map();

// ---------- helpers ----------

function lanIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family === 'IPv4' && !i.internal) return i.address;
    }
  }
  return null;
}

// The address phones should open. A presenter on localhost gets the laptop's Wi-Fi address instead.
function joinBase(origin) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('bad protocol');
    if (['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) {
      const ip = lanIp();
      if (ip) return `http://${ip}:${u.port || PORT}`;
    }
    return u.origin;
  } catch {
    return `http://localhost:${PORT}`;
  }
}

function newPin() {
  let pin;
  do {
    pin = String(crypto.randomInt(100000, 1000000));
  } while (games.has(pin));
  return pin;
}

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function cleanQuiz(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.questions)) return null;
  if (raw.questions.length < 1 || raw.questions.length > 200) return null;
  const questions = [];
  for (const q of raw.questions) {
    if (!q || !Array.isArray(q.options)) return null;
    const text = str(q.text, 300);
    const options = q.options.map((o) => str(o, 120));
    const correct = Number(q.correct);
    const time = Math.min(240, Math.max(5, Math.round(Number(q.time)) || 20));
    if (!text || options.length < 2 || options.length > 4) return null;
    if (options.some((o) => !o)) return null;
    if (!Number.isInteger(correct) || correct < 0 || correct >= options.length) return null;
    const points = [0, 1, 2, 3].includes(Number(q.points)) ? Number(q.points) : 1; // 0 none, 1 normal, 2 double, 3 triple
    questions.push({ text, options, correct, time, points });
  }
  return { title: str(raw.title, 100) || 'Quiz', questions };
}

const room = (g) => `game:${g.pin}`;
const toHost = (g, ev, data) => g.hostSocket && io.to(g.hostSocket).emit(ev, data);

function playerList(g) {
  return [...g.players.values()].map((p) => ({ id: p.id, name: p.name, connected: p.connected }));
}

function ranked(g) {
  return [...g.players.values()].sort((a, b) => b.score - a.score || a.joined - b.joined);
}

function questionPayload(g) {
  const q = g.quiz.questions[g.qIndex];
  return {
    index: g.qIndex,
    total: g.quiz.questions.length,
    text: q.text,
    options: q.options,
    duration: q.time * 1000,
    points: q.points,
    remaining: Math.max(0, g.qEnd - Date.now()),
  };
}

function revealPayload(g) {
  const q = g.quiz.questions[g.qIndex];
  const counts = q.options.map(() => 0);
  for (const a of g.answers.values()) counts[a.choice]++;
  return {
    index: g.qIndex,
    total: g.quiz.questions.length,
    text: q.text,
    options: q.options,
    correct: q.correct,
    points: q.points,
    counts,
    leaderboard: ranked(g).slice(0, 5).map((p) => ({ name: p.name, score: p.score })),
    isLast: g.qIndex === g.quiz.questions.length - 1,
  };
}

// The ten best players, shown on every phone
const topTen = (order) => order.slice(0, 10).map((x) => ({ name: x.name, score: x.score }));

function resultPayload(g, p, order = ranked(g)) {
  const q = g.quiz.questions[g.qIndex];
  return {
    ...(p.last || { answered: false, correct: false, points: 0 }),
    correctText: q.options[q.correct],
    score: p.score,
    rank: order.indexOf(p) + 1,
    of: order.length,
    top: topTen(order),
  };
}

function finalPayload(g) {
  return {
    title: g.quiz.title,
    leaderboard: ranked(g).map((p, i) => ({ rank: i + 1, name: p.name, score: p.score, correct: p.correctCount })),
    total: g.quiz.questions.length,
  };
}

function playerFinal(g, p, order = ranked(g)) {
  return { rank: order.indexOf(p) + 1, of: order.length, score: p.score, correct: p.correctCount, total: g.quiz.questions.length, top: topTen(order) };
}

// ---------- game flow ----------

function startQuestion(g) {
  g.qIndex++;
  g.state = 'question';
  g.answers = new Map();
  const q = g.quiz.questions[g.qIndex];
  g.qStart = Date.now();
  g.qEnd = g.qStart + q.time * 1000;
  for (const p of g.players.values()) p.last = null;
  const payload = questionPayload(g);
  io.to(room(g)).emit('p:question', { ...payload, answered: false });
  toHost(g, 'host:question', { ...payload, answered: 0, players: g.players.size });
  clearTimeout(g.timer);
  g.timer = setTimeout(() => endQuestion(g), q.time * 1000 + 300);
}

function endQuestion(g) {
  if (g.state !== 'question') return;
  clearTimeout(g.timer);
  g.state = 'reveal';
  const q = g.quiz.questions[g.qIndex];
  for (const p of g.players.values()) {
    const a = g.answers.get(p.id);
    const correct = !!a && a.choice === q.correct;
    let points = 0;
    if (correct) {
      // 1000 for an instant answer, falling to 500 at the last moment
      const used = Math.min(1, Math.max(0, (a.at - g.qStart) / (q.time * 1000)));
      points = Math.round(1000 - 500 * used) * q.points;
      p.correctCount++;
    }
    p.score += points;
    p.last = { answered: !!a, correct, points, worth: q.points };
  }
  const order = ranked(g);
  for (const p of g.players.values()) {
    if (p.socketId) io.to(p.socketId).emit('p:result', resultPayload(g, p, order));
  }
  toHost(g, 'host:reveal', revealPayload(g));
}

function endGame(g) {
  g.state = 'ended';
  g.endedAt = Date.now();
  const order = ranked(g);
  for (const p of g.players.values()) {
    if (p.socketId) io.to(p.socketId).emit('p:final', playerFinal(g, p, order));
  }
  toHost(g, 'host:final', finalPayload(g));
}

// Ends a game for everyone in it. Phones go back to the "teacher or student" screen.
function closeGame(g) {
  clearTimeout(g.timer);
  io.to(room(g)).emit('p:closed');
  toHost(g, 'host:closed');
  games.delete(g.pin);
}

// A deleted quiz takes its running games with it
auth.events.on('quizDeleted', ({ userId, quizId }) => {
  for (const g of [...games.values()]) {
    if (g.userId === userId && g.quizId === quizId) closeGame(g);
  }
});

function syncPlayer(g, p, socket) {
  if (g.state === 'lobby') socket.emit('p:lobby', { name: p.name, title: g.quiz.title });
  else if (g.state === 'question') socket.emit('p:question', { ...questionPayload(g), answered: g.answers.has(p.id) });
  else if (g.state === 'reveal') socket.emit('p:result', resultPayload(g, p));
  else socket.emit('p:final', playerFinal(g, p));
}

function syncHost(g, socket) {
  socket.emit('host:players', { players: playerList(g) });
  if (g.state === 'question') socket.emit('host:question', { ...questionPayload(g), answered: g.answers.size, players: g.players.size });
  else if (g.state === 'reveal') socket.emit('host:reveal', revealPayload(g));
  else if (g.state === 'ended') socket.emit('host:final', finalPayload(g));
}

// ---------- sockets ----------

io.use(async (socket, next) => {
  // A database hiccup must not stop students from joining, so it only means "not logged in"
  socket.data.user = await auth.userFromCookie(socket.handshake.headers.cookie).catch(() => null);
  next();
});

io.on('connection', (socket) => {
  const hostGame = () => {
    const g = games.get(socket.data.hostPin);
    return g && g.hostSocket === socket.id ? g : null;
  };
  const fn = (ack) => (typeof ack === 'function' ? ack : () => {});

  socket.on('host:create', async (data, ack) => {
    ack = fn(ack);
    if (!socket.data.user) return ack({ ok: false, error: 'Log in as a teacher to start a game.' });
    const quiz = cleanQuiz(data && data.quiz);
    if (!quiz) return ack({ ok: false, error: 'This quiz is not complete. Check every question has text, at least two options and a correct answer.' });
    const pin = newPin();
    const g = {
      pin,
      hostKey: crypto.randomBytes(16).toString('hex'),
      hostSocket: socket.id,
      userId: socket.data.user.id,
      quizId: Number(data && data.quizId) || null,
      quiz,
      players: new Map(),
      answers: new Map(),
      state: 'lobby',
      qIndex: -1,
      created: Date.now(),
      joinUrl: `${joinBase(data && data.origin)}/?pin=${pin}`,
    };
    g.site = g.joinUrl.replace(/^https?:\/\//, '').replace(/\/\?pin=.*$/, '');
    try {
      g.qr = await QRCode.toDataURL(g.joinUrl, { margin: 1, width: 480 });
    } catch {
      g.qr = null;
    }
    games.set(pin, g);
    socket.data.hostPin = pin;
    ack({ ok: true, pin, hostKey: g.hostKey, joinUrl: g.joinUrl, site: g.site, qr: g.qr, title: quiz.title });
  });

  socket.on('host:rejoin', (data, ack) => {
    ack = fn(ack);
    const g = games.get(String((data && data.pin) || ''));
    if (!g || g.hostKey !== (data && data.hostKey)) return ack({ ok: false });
    g.hostSocket = socket.id;
    socket.data.hostPin = g.pin;
    ack({ ok: true, pin: g.pin, joinUrl: g.joinUrl, site: g.site, qr: g.qr, title: g.quiz.title, state: g.state });
    syncHost(g, socket);
  });

  socket.on('host:start', () => {
    const g = hostGame();
    if (g && g.state === 'lobby' && g.players.size > 0) startQuestion(g);
  });

  socket.on('host:skip', () => {
    const g = hostGame();
    if (g) endQuestion(g);
  });

  socket.on('host:next', () => {
    const g = hostGame();
    if (!g || g.state !== 'reveal') return;
    if (g.qIndex >= g.quiz.questions.length - 1) endGame(g);
    else startQuestion(g);
  });

  socket.on('host:kick', (data) => {
    const g = hostGame();
    const p = g && g.players.get(data && data.id);
    if (!p) return;
    g.players.delete(p.id);
    if (p.socketId) {
      io.to(p.socketId).emit('p:kicked');
      const s = io.sockets.sockets.get(p.socketId);
      if (s) {
        s.leave(room(g));
        s.data.playerPin = null;
      }
    }
    toHost(g, 'host:players', { players: playerList(g) });
  });

  socket.on('host:close', () => {
    const g = hostGame();
    if (g) closeGame(g);
  });

  socket.on('player:join', (data, ack) => {
    ack = fn(ack);
    const pin = String((data && data.pin) || '').replace(/\D/g, '');
    const g = games.get(pin);
    if (!g) return ack({ ok: false, error: 'No game found with this PIN. Check the number on the big screen.' });

    // Coming back after a lost connection or a locked phone
    let p = data && typeof data.playerId === 'string' ? g.players.get(data.playerId) : null;
    if (!p) {
      const name = str(data && data.name, 20);
      if (!name) return ack({ ok: false, error: 'Please type your name.' });
      if (g.state === 'ended') return ack({ ok: false, error: 'This game is over.' });
      if (g.players.size >= MAX_PLAYERS) return ack({ ok: false, error: 'This game is full.' });
      const taken = [...g.players.values()].some((x) => x.name.toLowerCase() === name.toLowerCase());
      if (taken) return ack({ ok: false, error: 'Someone already has this name. Try another one.' });
      p = { id: crypto.randomBytes(12).toString('hex'), name, score: 0, correctCount: 0, joined: Date.now(), last: null };
      g.players.set(p.id, p);
    } else if (p.socketId && p.socketId !== socket.id) {
      const old = io.sockets.sockets.get(p.socketId);
      if (old) old.leave(room(g));
    }
    p.socketId = socket.id;
    p.connected = true;
    socket.data.playerPin = pin;
    socket.data.playerId = p.id;
    socket.join(room(g));
    ack({ ok: true, playerId: p.id, name: p.name, pin });
    syncPlayer(g, p, socket);
    toHost(g, 'host:players', { players: playerList(g) });
  });

  socket.on('player:answer', (data, ack) => {
    ack = fn(ack);
    const g = games.get(socket.data.playerPin);
    const p = g && g.players.get(socket.data.playerId);
    if (!p || g.state !== 'question' || g.answers.has(p.id)) return ack({ ok: false });
    const choice = Number(data && data.choice);
    const q = g.quiz.questions[g.qIndex];
    if (!Number.isInteger(choice) || choice < 0 || choice >= q.options.length) return ack({ ok: false });
    g.answers.set(p.id, { choice, at: Date.now() });
    ack({ ok: true });
    toHost(g, 'host:answered', { answered: g.answers.size, players: g.players.size });
    const waiting = [...g.players.values()].some((x) => x.connected && !g.answers.has(x.id));
    if (!waiting) endQuestion(g);
  });

  socket.on('disconnect', () => {
    const g = games.get(socket.data.playerPin);
    const p = g && g.players.get(socket.data.playerId);
    if (p && p.socketId === socket.id) {
      p.connected = false;
      p.socketId = null;
      toHost(g, 'host:players', { players: playerList(g) });
    }
  });
});

// Drop old games so memory does not grow for ever
setInterval(() => {
  const now = Date.now();
  for (const [pin, g] of games) {
    if (now - g.created > GAME_TTL_MS || (g.endedAt && now - g.endedAt > ENDED_TTL_MS)) {
      closeGame(g);
    }
  }
}, 60 * 1000).unref();

auth.store.ready
  .catch((e) => {
    console.error('Could not open the database:', e.message);
    process.exit(1);
  })
  .then(() => server.listen(PORT, started));

function started() {
  const ip = lanIp();
  console.log(`QuizRush is running. Accounts are kept in: ${auth.store.kind}.`);
  console.log(`  Presenter: http://localhost:${PORT}/host.html`);
  if (ip) console.log(`  Phones on the same Wi-Fi: http://${ip}:${PORT}`);
}
