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
// The "3, 2, 1" before each question. Tests set it to 0 so they do not have to wait.
const COUNTDOWN_MS = process.env.COUNTDOWN_MS != null ? Number(process.env.COUNTDOWN_MS) : 3000;
const TEAM_NAMES = ['Red', 'Blue', 'Green', 'Yellow', 'Purple', 'Orange'];

const auth = require('./auth');
const api = require('./api');
const rules = require('./quiz');
const { isRudeName } = require('./names');

const app = express();
// Set TRUST_PROXY=1 on a host that sits behind a proxy (Render, Railway), so login limits see the real visitor address
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || 1);
app.use(express.static(path.join(__dirname, 'public')));
// The PDF reader runs in the teacher's browser; these are its two files
app.use('/vendor/pdfjs', express.static(path.join(__dirname, 'node_modules/pdfjs-dist/legacy/build'), { maxAge: '7d' }));
app.use('/api', auth.router);
app.use('/api', api.router);
app.get('/img/:id', api.sendImage);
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

const room = (g) => `game:${g.pin}`;
const toHost = (g, ev, data) => g.hostSocket && io.to(g.hostSocket).emit(ev, data);
const question = (g) => g.quiz.questions[g.qIndex];
const teamName = (g, p) => (g.teams && p.team != null ? TEAM_NAMES[p.team] : null);

function playerList(g) {
  return { players: [...g.players.values()].map((p) => ({ id: p.id, name: p.name, connected: p.connected, team: teamName(g, p) })), teams: g.teams };
}

function ranked(g) {
  return [...g.players.values()].sort((a, b) => b.score - a.score || a.joined - b.joined);
}

// Teams are ranked by the average score of their members, so a team with one more player has no advantage
function teamStandings(g) {
  if (!g.teams) return null;
  const teams = TEAM_NAMES.slice(0, g.teams).map((name, i) => {
    const members = [...g.players.values()].filter((p) => p.team === i);
    return { name, members: members.length, score: members.length ? Math.round(members.reduce((n, p) => n + p.score, 0) / members.length) : 0 };
  });
  return teams.sort((a, b) => b.score - a.score);
}

// Puts a player in the team with the fewest members
function assignTeam(g, p) {
  const sizes = Array.from({ length: g.teams }, () => 0);
  for (const x of g.players.values()) if (x !== p && x.team != null && x.team < g.teams) sizes[x.team]++;
  p.team = sizes.indexOf(Math.min(...sizes));
}

function questionPayload(g) {
  const q = question(g);
  const now = Date.now();
  return {
    index: g.qIndex,
    total: g.quiz.questions.length,
    type: q.type,
    text: q.text,
    options: q.options,
    image: q.image,
    duration: q.time * 1000,
    points: q.points,
    startsIn: Math.max(0, g.qStart - now),
    remaining: Math.min(q.time * 1000, Math.max(0, g.qEnd - now)),
  };
}

function revealPayload(g) {
  const q = question(g);
  const stats = g.stats[g.qIndex];
  return {
    index: g.qIndex,
    total: g.quiz.questions.length,
    type: q.type,
    text: q.text,
    image: q.image,
    options: q.options,
    correct: q.correct,
    answers: q.answers,
    points: q.points,
    counts: stats.counts,
    correctCount: stats.correct,
    answeredCount: stats.answered,
    leaderboard: ranked(g).slice(0, 5).map((p) => ({ name: p.name, score: p.score })),
    teams: teamStandings(g),
    isLast: g.qIndex === g.quiz.questions.length - 1,
  };
}

// The ten best players, shown on every phone
const topTen = (order) => order.slice(0, 10).map((x) => ({ name: x.name, score: x.score }));

function myTeam(g, p, standings) {
  if (!standings || p.team == null) return null;
  const i = standings.findIndex((t) => t.name === TEAM_NAMES[p.team]);
  return { name: TEAM_NAMES[p.team], rank: i + 1, of: standings.length, score: standings[i].score };
}

function resultPayload(g, p, order = ranked(g), standings = teamStandings(g)) {
  const q = question(g);
  return {
    ...(p.last || { answered: false, correct: false, points: 0, bonus: 0, streak: 0, worth: q.points }),
    type: q.type,
    correctText: rules.correctText(q),
    score: p.score,
    rank: order.indexOf(p) + 1,
    of: order.length,
    top: topTen(order),
    team: myTeam(g, p, standings),
  };
}

const scoredQuestions = (g) => g.quiz.questions.filter((q) => q.type !== 'poll').length;

function finalPayload(g) {
  return {
    title: g.quiz.title,
    leaderboard: ranked(g).map((p, i) => ({ rank: i + 1, name: p.name, score: p.score, correct: p.correctCount, team: teamName(g, p) })),
    teams: teamStandings(g),
    total: scoredQuestions(g),
  };
}

function playerFinal(g, p, order = ranked(g), standings = teamStandings(g)) {
  return { rank: order.indexOf(p) + 1, of: order.length, score: p.score, correct: p.correctCount, total: scoredQuestions(g), top: topTen(order), team: myTeam(g, p, standings) };
}

// ---------- game flow ----------

function startQuestion(g) {
  g.qIndex++;
  g.state = 'question';
  g.answers = new Map();
  const q = question(g);
  g.qStart = Date.now() + COUNTDOWN_MS;
  g.qEnd = g.qStart + q.time * 1000;
  for (const p of g.players.values()) p.last = null;
  const payload = questionPayload(g);
  io.to(room(g)).emit('p:question', { ...payload, answered: false });
  toHost(g, 'host:question', { ...payload, answered: 0, players: g.players.size });
  clearTimeout(g.timer);
  g.timer = setTimeout(() => endQuestion(g), COUNTDOWN_MS + q.time * 1000 + 300);
}

function endQuestion(g) {
  if (g.state !== 'question') return;
  clearTimeout(g.timer);
  g.state = 'reveal';
  const q = question(g);
  const stats = { counts: q.options.map(() => 0), correct: 0, answered: 0 };
  for (const p of g.players.values()) {
    const a = g.answers.get(p.id) || null;
    const given = a ? (q.type === 'text' ? a.text : a.choice) : null;
    if (a) {
      stats.answered++;
      if (q.type !== 'text') stats.counts[a.choice]++;
    }
    if (q.type === 'poll') {
      // A poll has no right answer: it gives no points and does not touch the streak
      p.last = { answered: !!a, correct: false, points: 0, bonus: 0, streak: p.streak, worth: 0 };
      p.history.push({ a: given, ok: null, pts: 0 });
      continue;
    }
    const correct = rules.isCorrect(q, a);
    p.streak = correct ? p.streak + 1 : 0;
    let earned = { points: 0, bonus: 0 };
    if (correct) {
      earned = rules.score(q, (a.at - g.qStart) / (q.time * 1000), p.streak);
      p.correctCount++;
      stats.correct++;
    }
    p.score += earned.points;
    p.last = { answered: !!a, correct, ...earned, streak: p.streak, worth: q.points };
    p.history.push({ a: given, ok: correct, pts: earned.points });
  }
  g.stats[g.qIndex] = stats;
  const order = ranked(g);
  const standings = teamStandings(g);
  for (const p of g.players.values()) {
    if (p.socketId) io.to(p.socketId).emit('p:result', resultPayload(g, p, order, standings));
  }
  toHost(g, 'host:reveal', revealPayload(g));
}

function endGame(g) {
  g.state = 'ended';
  g.endedAt = Date.now();
  const order = ranked(g);
  const standings = teamStandings(g);
  for (const p of g.players.values()) {
    if (p.socketId) io.to(p.socketId).emit('p:final', playerFinal(g, p, order, standings));
  }
  toHost(g, 'host:final', finalPayload(g));
  saveGameReport(g, order, standings);
}

// Keeps the finished game in the teacher's account: who came where, what each player answered, how each question went
function saveGameReport(g, order, standings) {
  if (!order.length) return;
  const report = {
    questions: g.quiz.questions.map((q, i) => ({
      text: q.text, type: q.type, options: q.options, correct: q.correct, answers: q.answers, points: q.points,
      // "right" is how many players got it right; "correct" above is which option is the right one
      counts: g.stats[i] ? g.stats[i].counts : q.options.map(() => 0),
      right: g.stats[i] ? g.stats[i].correct : 0,
      answered: g.stats[i] ? g.stats[i].answered : 0,
    })),
    players: order.map((p, i) => ({ rank: i + 1, name: p.name, score: p.score, correct: p.correctCount, team: teamName(g, p), answers: p.history })),
    teams: standings,
  };
  api.saveReport(g.userId, g.quiz.title, order.length, report).catch((e) => console.error('Report was not saved:', e.message));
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
  if (g.state === 'lobby') socket.emit('p:lobby', { name: p.name, title: g.quiz.title, team: teamName(g, p) });
  else if (g.state === 'question') socket.emit('p:question', { ...questionPayload(g), answered: g.answers.has(p.id) });
  else if (g.state === 'reveal') socket.emit('p:result', resultPayload(g, p));
  else socket.emit('p:final', playerFinal(g, p));
}

function syncHost(g, socket) {
  socket.emit('host:players', playerList(g));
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
    const user = socket.data.user;
    if (!user) return ack({ ok: false, error: 'Log in as a teacher to start a game.' });
    const quizId = Number(data && data.quizId) || null;
    let quiz = null;
    try {
      if (data && data.quiz) quiz = rules.cleanQuiz(data.quiz);
      else if (quizId) {
        // The usual way: the teacher page names a saved quiz and the server reads it
        const row = (await auth.store.q('SELECT title, data FROM quizzes WHERE id = ? AND user_id = ?', [quizId, user.id])).rows[0];
        quiz = row && rules.toPlayQuiz({ title: row.title, questions: JSON.parse(row.data) });
      }
    } catch {
      quiz = null;
    }
    if (!quiz) return ack({ ok: false, error: 'This quiz is not complete. Check every question has text, its options or accepted answers, and a correct answer.' });
    const pin = newPin();
    const g = {
      pin,
      hostKey: crypto.randomBytes(16).toString('hex'),
      hostSocket: socket.id,
      userId: user.id,
      quizId,
      quiz,
      players: new Map(),
      answers: new Map(),
      stats: [],
      teams: 0,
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
    ack({ ok: true, pin, hostKey: g.hostKey, joinUrl: g.joinUrl, site: g.site, qr: g.qr, title: quiz.title, teams: 0 });
  });

  socket.on('host:rejoin', (data, ack) => {
    ack = fn(ack);
    const g = games.get(String((data && data.pin) || ''));
    if (!g || g.hostKey !== (data && data.hostKey)) return ack({ ok: false });
    g.hostSocket = socket.id;
    socket.data.hostPin = g.pin;
    ack({ ok: true, pin: g.pin, joinUrl: g.joinUrl, site: g.site, qr: g.qr, title: g.quiz.title, state: g.state, teams: g.teams });
    syncHost(g, socket);
  });

  // Team mode is chosen in the lobby: 0 for none, or 2 to 6 teams. Players are spread evenly.
  socket.on('host:teams', (data) => {
    const g = hostGame();
    const n = Number(data && data.teams);
    if (!g || g.state !== 'lobby' || !(n === 0 || (Number.isInteger(n) && n >= 2 && n <= TEAM_NAMES.length))) return;
    g.teams = n;
    for (const p of g.players.values()) p.team = null;
    for (const p of g.players.values()) {
      if (n) assignTeam(g, p);
      if (p.socketId) io.to(p.socketId).emit('p:lobby', { name: p.name, title: g.quiz.title, team: teamName(g, p) });
    }
    toHost(g, 'host:players', playerList(g));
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
    toHost(g, 'host:players', playerList(g));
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
      const name = rules.str(data && data.name, 20);
      if (!name) return ack({ ok: false, error: 'Please type your name.' });
      if (isRudeName(name)) return ack({ ok: false, error: 'Please use your real name.' });
      if (g.state === 'ended') return ack({ ok: false, error: 'This game is over.' });
      if (g.players.size >= MAX_PLAYERS) return ack({ ok: false, error: 'This game is full.' });
      const taken = [...g.players.values()].some((x) => x.name.toLowerCase() === name.toLowerCase());
      if (taken) return ack({ ok: false, error: 'Someone already has this name. Try another one.' });
      p = { id: crypto.randomBytes(12).toString('hex'), name, score: 0, correctCount: 0, streak: 0, team: null, joined: Date.now(), last: null, history: [] };
      // Someone who joins late has missed the earlier questions
      for (let i = 0; i < g.stats.length; i++) p.history.push({ a: null, ok: g.quiz.questions[i].type === 'poll' ? null : false, pts: 0 });
      g.players.set(p.id, p);
      if (g.teams) assignTeam(g, p);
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
    toHost(g, 'host:players', playerList(g));
  });

  socket.on('player:answer', (data, ack) => {
    ack = fn(ack);
    const g = games.get(socket.data.playerPin);
    const p = g && g.players.get(socket.data.playerId);
    // Answers sent during the "3, 2, 1" are not accepted
    if (!p || g.state !== 'question' || g.answers.has(p.id) || Date.now() < g.qStart) return ack({ ok: false });
    const answer = rules.readAnswer(question(g), data);
    if (!answer) return ack({ ok: false });
    g.answers.set(p.id, { ...answer, at: Date.now() });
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
      toHost(g, 'host:players', playerList(g));
    }
  });
});

// Drop old games so memory does not grow for ever
setInterval(() => {
  const now = Date.now();
  for (const g of [...games.values()]) {
    if (now - g.created > GAME_TTL_MS || (g.endedAt && now - g.endedAt > ENDED_TTL_MS)) closeGame(g);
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
  console.log(`  Teacher: http://localhost:${PORT}/host.html`);
  if (ip) console.log(`  Phones on the same Wi-Fi: http://${ip}:${PORT}`);
}
