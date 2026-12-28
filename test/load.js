// Plays one whole game with 70 pretend players against a running server.
// Usage: start the server, then `npm test` (or URL=https://your-site npm test).
const { io } = require('socket.io-client');
const assert = require('assert');

const URL = process.env.URL || 'http://localhost:3000';
const N = Number(process.env.PLAYERS) || 70;
const quiz = {
  title: 'Load test',
  questions: [
    { text: '2 + 2?', options: ['3', '4', '5', '6'], correct: 1, time: 10, points: 2 },
    { text: 'Capital of India?', options: ['Mumbai', 'New Delhi'], correct: 1, time: 10, points: 0 },
    { text: 'Nobody answers this one', options: ['a', 'b', 'c'], correct: 2, time: 5 },
  ],
};
const emit = (s, ev, data) => new Promise((res) => s.emit(ev, data, res));
const once = (s, ev) => new Promise((res) => s.once(ev, res));
const connect = () => new Promise((res) => { const s = io(URL, { transports: ['websocket'] }); s.on('connect', () => res(s)); });

const call = async (method, path, body, cookie) => {
  const res = await fetch(URL + path, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const set = res.headers.getSetCookie()[0];
  return { status: res.status, data: await res.json(), cookie: set ? set.split(';')[0] : null };
};

(async () => {
  // Accounts: sign up, log in, and quizzes that only their owner can touch
  const email = `load-${Date.now()}@example.test`;
  const password = 'test-' + Math.random().toString(36).slice(2) + '-pw';
  assert.strictEqual((await call('GET', '/api/quizzes')).status, 401, 'quizzes need a login');
  assert.strictEqual((await call('POST', '/api/signup', { name: 'T', email, password: 'short' })).status, 400, 'short password refused');
  const up = await call('POST', '/api/signup', { name: 'Test Teacher', email, password });
  assert.strictEqual(up.status, 200);
  assert.strictEqual((await call('POST', '/api/signup', { name: 'T', email, password })).status, 409, 'same email refused');
  assert.strictEqual((await call('POST', '/api/login', { email, password: password + 'x' })).status, 401, 'wrong password refused');
  const login = await call('POST', '/api/login', { email, password });
  assert.ok(login.cookie, 'login gives a session');
  const stored = { title: 'Saved quiz', questions: [{ text: 'Q', options: ['a', 'b', '', ''], correct: 0, time: 20 }] };
  const made = await call('POST', '/api/quizzes', stored, login.cookie);
  assert.strictEqual(made.status, 200);
  const other = await call('POST', '/api/signup', { name: 'Other', email: 'o-' + email, password });
  assert.strictEqual((await call('PUT', `/api/quizzes/${made.data.quiz.id}`, stored, other.cookie)).status, 404, "another teacher cannot change it");
  await call('DELETE', `/api/quizzes/${made.data.quiz.id}`, null, other.cookie);
  assert.strictEqual((await call('GET', '/api/quizzes', null, login.cookie)).data.quizzes.length, 1, "another teacher cannot delete it");
  assert.strictEqual((await call('GET', '/api/quizzes', null, other.cookie)).data.quizzes.length, 0, "another teacher cannot see it");
  await call('POST', '/api/logout', null, other.cookie);
  assert.strictEqual((await call('GET', '/api/me', null, other.cookie)).status, 401, 'logout ends the session');

  const anon = await connect();
  assert.strictEqual((await emit(anon, 'host:create', { quiz, origin: URL })).ok, false, 'starting a game needs a login');
  anon.disconnect();
  const host = await new Promise((res) => { const s = io(URL, { transports: ['websocket'], extraHeaders: { cookie: login.cookie } }); s.on('connect', () => res(s)); });
  assert.strictEqual((await emit(host, 'host:create', { quiz: { title: 'x', questions: [] }, origin: URL })).ok, false, 'empty quiz refused');
  const game = await emit(host, 'host:create', { quiz, origin: URL });
  assert.ok(game.ok && /^\d{6}$/.test(game.pin) && game.qr.startsWith('data:image/png'));
  console.log('game', game.pin, game.joinUrl);

  const players = [];
  for (let i = 0; i < N; i++) {
    const s = await connect();
    const r = await emit(s, 'player:join', { pin: game.pin, name: `Player ${i + 1}` });
    assert.ok(r.ok, r.error);
    players.push({ s, id: r.playerId, results: [] });
    s.on('p:result', (res) => players[i].results.push(res));
  }
  const extra = await connect();
  assert.strictEqual((await emit(extra, 'player:join', { pin: game.pin, name: 'player 1' })).ok, false, 'same name refused');
  assert.strictEqual((await emit(extra, 'player:join', { pin: '000000', name: 'x' })).ok, false, 'wrong PIN refused');
  // A player cannot run the game
  players[0].s.emit('host:start');
  await new Promise((r) => setTimeout(r, 200));

  // Question 1: everyone answers, even players correct, so the question ends early
  let reveal = once(host, 'host:reveal');
  let qs = Promise.all(players.map((p) => once(p.s, 'p:question')));
  host.emit('host:start');
  const q1 = (await qs)[0];
  assert.strictEqual(q1.correct, undefined, 'the answer is never sent to phones');
  const t0 = Date.now();
  await Promise.all(players.map((p, i) => emit(p.s, 'player:answer', { choice: i % 2 })));
  assert.strictEqual((await emit(players[0].s, 'player:answer', { choice: 1 })).ok, false, 'second answer refused');
  let r = await reveal;
  assert.ok(Date.now() - t0 < 3000, 'ended early when all answered');
  assert.deepStrictEqual(r.counts, [N / 2, N / 2, 0, 0]);
  assert.strictEqual(r.correct, 1);

  // Question 2: one player drops and comes back in the middle
  reveal = once(host, 'host:reveal');
  qs = Promise.all(players.map((p) => once(p.s, 'p:question')));
  host.emit('host:next');
  await qs;
  players[0].s.disconnect();
  const back = await connect();
  const again = once(back, 'p:question');
  assert.ok((await emit(back, 'player:join', { pin: game.pin, playerId: players[0].id })).ok, 'rejoin works');
  await again;
  players[0].s = back;
  back.on('p:result', (res) => players[0].results.push(res));
  await Promise.all(players.map((p) => emit(p.s, 'player:answer', { choice: 1 })));
  r = await reveal;
  assert.deepStrictEqual(r.counts, [0, N]);

  // Question 3: nobody answers, the presenter ends it
  reveal = once(host, 'host:reveal');
  host.emit('host:next');
  await once(host, 'host:question');
  host.emit('host:skip');
  r = await reveal;
  assert.ok(r.isLast);

  const final = once(host, 'host:final');
  const pf = once(players[1].s, 'p:final');
  host.emit('host:next');
  const f = await final;
  await pf;
  assert.strictEqual(f.leaderboard.length, N);
  assert.strictEqual(f.leaderboard[0].correct, 2);
  // Question 1 was worth double and question 2 nothing, so the best score is one doubled answer
  assert.ok(f.leaderboard[0].score > 1000 && f.leaderboard[0].score <= 2000 && f.leaderboard[0].score % 2 === 0);
  assert.strictEqual(q1.points, 2, 'phones are told a question is worth double');
  assert.deepStrictEqual([players[1].results[0].worth, players[1].results[1].worth, players[1].results[1].points], [2, 0, 0]);
  assert.strictEqual(players[1].results[1].correct, true, 'a no-points answer still counts as correct');
  assert.strictEqual(f.leaderboard[N - 1].correct, 1);
  await new Promise((res) => setTimeout(res, 200));
  assert.strictEqual(players[1].results.length, 3);
  // Every phone gets the top ten, best first, and it agrees with that player's own rank
  for (const res of players[1].results) {
    assert.strictEqual(res.top.length, 10);
    assert.ok(res.top.every((t, i) => i === 0 || res.top[i - 1].score >= t.score), 'top ten is sorted');
    assert.deepStrictEqual(Object.keys(res.top[0]).sort(), ['name', 'score']);
    if (res.rank <= 10) assert.strictEqual(res.top[res.rank - 1].score, res.score);
  }
  assert.strictEqual((await pf).top.length, 10, 'final screen gets the top ten too');
  assert.strictEqual(players[0].results.length, 3, 'rejoined player kept getting results');

  // Deleting a quiz ends the game that is running from it, and nobody can get back in
  const q2 = (await call('POST', '/api/quizzes', stored, login.cookie)).data.quiz;
  const g2 = await emit(host, 'host:create', { quiz, quizId: q2.id, origin: URL });
  const p2 = await connect();
  const j2 = await emit(p2, 'player:join', { pin: g2.pin, name: 'Late' });
  const closedForPlayer = once(p2, 'p:closed');
  const closedForHost = once(host, 'host:closed');
  await call('DELETE', `/api/quizzes/${q2.id}`, null, login.cookie);
  await Promise.all([closedForPlayer, closedForHost]);
  assert.strictEqual((await emit(p2, 'player:join', { pin: g2.pin, playerId: j2.playerId })).ok, false, 'a closed game cannot be rejoined');

  console.log(`OK: ${N} players, 3 questions. Winner: ${f.leaderboard[0].name} with ${f.leaderboard[0].score}`);
  process.exit(0);
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
