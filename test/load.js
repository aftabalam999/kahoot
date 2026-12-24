// Plays one whole game with 70 pretend players against a running server.
// Usage: start the server, then `npm test` (or URL=https://your-site npm test).
const { io } = require('socket.io-client');
const assert = require('assert');

const URL = process.env.URL || 'http://localhost:3000';
const N = Number(process.env.PLAYERS) || 70;
const quiz = {
  title: 'Load test',
  questions: [
    { text: '2 + 2?', options: ['3', '4', '5', '6'], correct: 1, time: 10 },
    { text: 'Capital of India?', options: ['Mumbai', 'New Delhi'], correct: 1, time: 10 },
    { text: 'Nobody answers this one', options: ['a', 'b', 'c'], correct: 2, time: 5 },
  ],
};
const emit = (s, ev, data) => new Promise((res) => s.emit(ev, data, res));
const once = (s, ev) => new Promise((res) => s.once(ev, res));
const connect = () => new Promise((res) => { const s = io(URL, { transports: ['websocket'] }); s.on('connect', () => res(s)); });

(async () => {
  const host = await connect();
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
  assert.ok(f.leaderboard[0].score > 1000 && f.leaderboard[0].score <= 2000);
  assert.strictEqual(f.leaderboard[N - 1].correct, 1);
  await new Promise((res) => setTimeout(res, 200));
  assert.strictEqual(players[1].results.length, 3);
  assert.strictEqual(players[0].results.length, 3, 'rejoined player kept getting results');

  console.log(`OK: ${N} players, 3 questions. Winner: ${f.leaderboard[0].name} with ${f.leaderboard[0].score}`);
  process.exit(0);
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
