// Checks the newer features against a running test server: streaks, polls, typed answers, teams,
// the name filter, pictures, saved reports, homework and password reset.
// Run through `npm test`, which starts the server with an empty database.
const { io } = require('socket.io-client');
const assert = require('assert');
const fs = require('fs');

const URL = process.env.URL || 'http://localhost:3000';
const emit = (s, ev, data) => new Promise((res) => s.emit(ev, data, res));
const once = (s, ev) => new Promise((res) => s.once(ev, res));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const connect = (cookie) => new Promise((res) => { const s = io(URL, { transports: ['websocket'], extraHeaders: cookie ? { cookie } : {} }); s.on('connect', () => res(s)); });
const call = async (method, path, body, cookie, raw) => {
  const headers = { ...(cookie ? { cookie } : {}), 'Content-Type': raw ? 'image/jpeg' : 'application/json' };
  const res = await fetch(URL + path, { method, headers, body: raw || (body ? JSON.stringify(body) : undefined) });
  const set = res.headers.getSetCookie()[0];
  return { status: res.status, data: await res.json().catch(() => ({})), cookie: set ? set.split(';')[0] : null };
};

(async () => {
  const email = `feat-${Date.now()}@example.test`;
  const password = 'test-' + Math.random().toString(36).slice(2) + '-pw';
  const cookie = (await call('POST', '/api/signup', { name: 'Feature Teacher', email, password })).cookie;
  const stranger = (await call('POST', '/api/signup', { name: 'Other', email: 'o-' + email, password })).cookie;

  // ----- pictures -----
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
  assert.strictEqual((await call('POST', '/api/images', null, null, jpeg)).status, 401, 'pictures need a login');
  assert.strictEqual((await call('POST', '/api/images', null, cookie, Buffer.from('<html>not a picture, just text that is long enough to pass the size check............................................</html>'))).status, 400, 'only real JPEGs');
  assert.strictEqual((await call('POST', '/api/images', null, cookie, Buffer.concat([jpeg, Buffer.alloc(500 * 1024)]))).status, 413, 'big pictures refused');
  const img = (await call('POST', '/api/images', null, cookie, jpeg)).data.id;
  assert.match(img, /^[a-f0-9]{32}$/);
  const shown = await fetch(`${URL}/img/${img}`);
  assert.strictEqual(shown.headers.get('content-type'), 'image/jpeg');
  assert.strictEqual(Buffer.from(await shown.arrayBuffer()).length, jpeg.length);
  assert.strictEqual((await fetch(`${URL}/img/${'0'.repeat(32)}`)).status, 404);

  // ----- a saved quiz with every question type -----
  const stored = {
    title: 'Feature quiz',
    questions: [
      { type: 'choice', text: 'Q1 choice', options: ['a', 'b', '', ''], correct: 1, time: 10, points: 1, image: img },
      { type: 'choice', text: 'Q2 choice', options: ['a', 'b', 'c', ''], correct: 0, time: 10, points: 1 },
      { type: 'poll', text: 'Q3 poll', options: ['Tea', 'Coffee', '', ''], correct: 0, time: 10, points: 3 },
      { type: 'text', text: 'Q4 capital of France?', options: ['', '', '', ''], answers: ['Paris', 'paris city'], time: 10, points: 2 },
    ],
  };
  const quiz = (await call('POST', '/api/quizzes', stored, cookie)).data.quiz;
  assert.strictEqual(quiz.questions[0].image, img, 'the picture is kept on the question');
  assert.deepStrictEqual(quiz.questions[3].answers, ['Paris', 'paris city']);

  // ----- live game: teams, name filter, streak, poll, typed answer -----
  const host = await connect(cookie);
  assert.strictEqual((await emit(await connect(stranger), 'host:create', { quizId: quiz.id, origin: URL })).ok, false, "another teacher cannot start someone's quiz");
  const game = await emit(host, 'host:create', { quizId: quiz.id, origin: URL });
  assert.ok(game.ok, game.error);

  const rude = await connect();
  for (const name of ['F.u.c.k', 'sh1t head', 'Chutiya']) assert.strictEqual((await emit(rude, 'player:join', { pin: game.pin, name })).ok, false, `${name} refused`);
  rude.disconnect();

  const players = [];
  for (const name of ['Asha', 'Brandi', 'Chodhary', 'Dev']) {
    const s = await connect();
    const lobby = once(s, 'p:lobby');
    const r = await emit(s, 'player:join', { pin: game.pin, name });
    assert.ok(r.ok, `${name}: ${r.error}`); // ordinary names that contain a rude-looking piece are allowed
    await lobby;
    players.push({ s, name, results: [] });
    s.on('p:result', (x) => players[players.length - 1] && players.find((p) => p.s === s).results.push(x));
  }
  // Earlier "players" messages from the joins may still be on their way, so wait for the one that has teams
  const hp = new Promise((res) => { const on = (m) => { if (m.teams === 2) { host.off('host:players', on); res(m); } }; host.on('host:players', on); });
  await sleep(50);
  const lobbies = players.map((p) => once(p.s, 'p:lobby'));
  host.emit('host:teams', { teams: 2 });
  const withTeams = await hp;
  assert.strictEqual(withTeams.teams, 2);
  assert.deepStrictEqual(withTeams.players.map((p) => p.team), ['Red', 'Blue', 'Red', 'Blue'], 'teams are filled evenly');
  assert.strictEqual((await lobbies[1]).team, 'Blue', 'each phone is told its team');

  const play = async (answers) => {
    const reveal = once(host, 'host:reveal');
    const got = Promise.all(players.map((p) => once(p.s, 'p:question')));
    host.emit(game.started ? 'host:next' : 'host:start');
    game.started = true;
    const qs = await got;
    await sleep(30);
    for (let i = 0; i < players.length; i++) if (answers[i] !== null) assert.ok((await emit(players[i].s, 'player:answer', answers[i])).ok, `answer ${i}`);
    if (answers.includes(null)) host.emit('host:skip');
    const r = await reveal;
    await sleep(50);
    return { q: qs[0], reveal: r };
  };

  // Q1: Asha and Brandi right, Chodhary wrong, Dev silent
  let round = await play([{ choice: 1 }, { choice: 1 }, { choice: 0 }, null]);
  assert.strictEqual(round.q.image, img, 'phones get the picture');
  assert.strictEqual(round.q.correct, undefined);
  assert.strictEqual(round.q.answers, undefined, 'accepted answers are never sent to phones');
  assert.deepStrictEqual(round.reveal.counts, [1, 2]);
  assert.strictEqual(players[0].results[0].streak, 1);
  assert.strictEqual(players[0].results[0].bonus, 0);
  assert.strictEqual(players[0].results[0].team.name, 'Red');
  assert.ok(round.reveal.teams.length === 2 && round.reveal.teams[0].score >= round.reveal.teams[1].score);

  // Q2: Asha right again (streak 2, +100), Brandi wrong (streak back to 0)
  round = await play([{ choice: 0 }, { choice: 2 }, { choice: 0 }, { choice: 0 }]);
  assert.deepStrictEqual([players[0].results[1].streak, players[0].results[1].bonus], [2, 100]);
  assert.ok(players[0].results[1].points > 600 && players[0].results[1].points <= 1100);
  assert.deepStrictEqual([players[1].results[1].streak, players[1].results[1].correct], [0, false]);
  assert.strictEqual(players[2].results[1].streak, 1);

  // Q3 poll: nobody is right or wrong, no points, streaks stay as they were
  const before = players.map((p) => p.results[1].score);
  round = await play([{ choice: 0 }, { choice: 1 }, { choice: 1 }, { choice: 1 }]);
  assert.strictEqual(round.q.type, 'poll');
  assert.strictEqual(round.q.points, 0, 'a poll never has points');
  assert.deepStrictEqual(round.reveal.counts, [1, 3]);
  assert.deepStrictEqual(players.map((p) => p.results[2].score), before);
  assert.strictEqual(players[0].results[2].streak, 2);

  // Q4 typed answer, double points: case and spaces do not matter
  round = await play([{ text: '  PARIS ' }, { text: 'London' }, { text: 'paris  city' }, { text: 'Parris' }]);
  assert.strictEqual(round.q.type, 'text');
  assert.deepStrictEqual(round.q.options, []);
  assert.deepStrictEqual(players.map((p) => p.results[3].correct), [true, false, true, false]);
  assert.deepStrictEqual([players[0].results[3].streak, players[0].results[3].bonus], [3, 200]);
  assert.ok(players[0].results[3].points > 1200 && players[0].results[3].points <= 2200, 'double points plus streak bonus');
  assert.strictEqual(players[1].results[3].correctText, 'Paris');
  assert.strictEqual(round.reveal.correctCount, 2);
  assert.ok(round.reveal.isLast);

  const finalHost = once(host, 'host:final');
  const finalPlayer = once(players[0].s, 'p:final');
  host.emit('host:next');
  const f = await finalHost;
  assert.strictEqual(f.total, 3, 'the poll is not counted as a question to get right');
  assert.strictEqual(f.leaderboard[0].name, 'Asha');
  assert.strictEqual(f.leaderboard[0].team, 'Red');
  assert.strictEqual(f.teams.length, 2);
  assert.strictEqual((await finalPlayer).team.name, 'Red');

  // ----- the game is saved as a report -----
  await sleep(200);
  const list = (await call('GET', '/api/reports', null, cookie)).data.reports;
  assert.strictEqual(list.length, 1);
  assert.deepStrictEqual([list[0].title, list[0].players], ['Feature quiz', 4]);
  const report = (await call('GET', `/api/reports/${list[0].id}`, null, cookie)).data.report;
  assert.strictEqual(report.players[0].name, 'Asha');
  assert.deepStrictEqual(report.players[0].answers.map((a) => a.ok), [true, true, null, true]);
  assert.strictEqual(report.players.find((p) => p.name === 'Dev').answers[0].a, null, 'a missed question is recorded');
  assert.deepStrictEqual([report.questions[0].correct, report.questions[0].right, report.questions[3].right, report.questions[3].answered], [1, 2, 2, 4]);
  assert.strictEqual((await call('GET', `/api/reports/${list[0].id}`, null, stranger)).status, 404, 'reports are private');
  assert.strictEqual((await call('GET', '/api/reports', null, stranger)).data.reports.length, 0);
  await call('DELETE', `/api/reports/${list[0].id}`, null, stranger);
  assert.strictEqual((await call('GET', '/api/reports', null, cookie)).data.reports.length, 1);
  await call('DELETE', `/api/reports/${list[0].id}`, null, cookie);
  assert.strictEqual((await call('GET', '/api/reports', null, cookie)).data.reports.length, 0);

  // ----- homework -----
  assert.strictEqual((await call('POST', '/api/homework', { quizId: quiz.id }, stranger)).status, 400, "another teacher cannot share someone's quiz");
  const hw = (await call('POST', '/api/homework', { quizId: quiz.id, deadline: Date.now() + 3600e3 }, cookie)).data.homework;
  assert.match(hw.id, /^[a-z0-9]{8}$/);
  const info = (await call('GET', `/api/hw/${hw.id}`)).data;
  assert.deepStrictEqual([info.title, info.total, info.closed], ['Feature quiz', 4, false]);
  assert.strictEqual((await call('POST', `/api/hw/${hw.id}/start`, { name: 'sh1t' })).status, 400, 'rude names refused');
  const token = (await call('POST', `/api/hw/${hw.id}/start`, { name: 'Meera' })).data.token;
  assert.strictEqual((await call('POST', `/api/hw/${hw.id}/start`, { name: 'meera' })).status, 409, 'one try per name');
  assert.strictEqual((await call('POST', '/api/hw/answer', { token, choice: 1 })).status, 409, 'cannot answer before seeing the question');

  let q = (await call('POST', '/api/hw/next', { token })).data;
  assert.deepStrictEqual([q.index, q.total, q.type, q.image], [0, 4, 'choice', img]);
  assert.ok(q.correct === undefined && q.answers === undefined, 'homework never sends the answer');
  const again = (await call('POST', '/api/hw/next', { token })).data;
  assert.ok(again.index === 0 && again.remaining <= q.remaining, 'a refresh gives the same question');
  let a = (await call('POST', '/api/hw/answer', { token, choice: 1 })).data;
  assert.deepStrictEqual([a.correct, a.streak, a.bonus], [true, 1, 0]);
  assert.ok(a.points > 900);
  assert.strictEqual((await call('POST', '/api/hw/answer', { token, choice: 1 })).status, 409, 'one answer per question');

  q = (await call('POST', '/api/hw/next', { token })).data;
  a = (await call('POST', '/api/hw/answer', { token, choice: 0 })).data;
  assert.deepStrictEqual([q.index, a.correct, a.streak, a.bonus], [1, true, 2, 100]);
  q = (await call('POST', '/api/hw/next', { token })).data;
  a = (await call('POST', '/api/hw/answer', { token, choice: 1 })).data;
  assert.deepStrictEqual([q.type, a.points, a.streak], ['poll', 0, 2]);
  q = (await call('POST', '/api/hw/next', { token })).data;
  assert.strictEqual((await call('POST', '/api/hw/answer', { token, text: '' })).status, 400);
  a = (await call('POST', '/api/hw/answer', { token, text: 'Rome' })).data;
  assert.deepStrictEqual([a.correct, a.correctText, a.streak, a.isLast], [false, 'Paris', 0, true]);
  const done = (await call('POST', '/api/hw/next', { token })).data;
  assert.deepStrictEqual([done.done, done.correct, done.total, done.rank, done.of, done.top[0].name], [true, 2, 3, 1, 1, 'Meera']);
  assert.ok(done.score > 1900 && done.score <= 2100);

  const results = (await call('GET', `/api/homework/${hw.id}`, null, cookie)).data.homework;
  assert.deepStrictEqual([results.attempts.length, results.attempts[0].name, results.attempts[0].correct], [1, 'Meera', 2]);
  assert.deepStrictEqual(results.attempts[0].answers.map((x) => x.ok), [true, true, null, false]);
  assert.strictEqual((await call('GET', `/api/homework/${hw.id}`, null, stranger)).status, 404, 'homework results are private');
  const hwList = (await call('GET', '/api/homework', null, cookie)).data.homework;
  assert.deepStrictEqual([hwList.length, hwList[0].started, hwList[0].finished], [1, 1, 1]);
  await call('DELETE', `/api/homework/${hw.id}`, null, cookie);
  assert.strictEqual((await call('GET', `/api/hw/${hw.id}`)).status, 404);
  assert.strictEqual((await call('POST', '/api/hw/next', { token })).status, 404);

  // ----- forgot password -----
  assert.strictEqual((await call('GET', '/api/config')).data.mail, true);
  assert.strictEqual((await call('POST', '/api/forgot', { email: 'nobody@example.test' })).status, 200, 'unknown emails get the same answer');
  assert.strictEqual((await call('POST', '/api/forgot', { email })).status, 200);
  const mails = fs.readFileSync(process.env.MAIL_DEBUG_FILE, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.strictEqual(mails.length, 1, 'only the real account gets an email');
  assert.strictEqual(mails[0].to, email);
  const resetToken = /reset=([a-f0-9]{64})/.exec(mails[0].body)[1];
  const newPassword = 'new-' + Math.random().toString(36).slice(2) + '-pw';
  assert.strictEqual((await call('POST', '/api/reset', { token: 'f'.repeat(64), password: newPassword })).status, 400, 'a made-up link is refused');
  assert.strictEqual((await call('POST', '/api/reset', { token: resetToken, password: 'short' })).status, 400);
  assert.strictEqual((await call('POST', '/api/reset', { token: resetToken, password: newPassword })).status, 200);
  assert.strictEqual((await call('POST', '/api/reset', { token: resetToken, password: newPassword })).status, 400, 'a link works once');
  assert.strictEqual((await call('GET', '/api/me', null, cookie)).status, 401, 'old logins are ended');
  assert.strictEqual((await call('POST', '/api/login', { email, password })).status, 401, 'the old password stops working');
  assert.strictEqual((await call('POST', '/api/login', { email, password: newPassword })).status, 200);

  console.log('OK: pictures, question types, streaks, teams, name filter, reports, homework, password reset');
  process.exit(0);
})().catch((e) => { console.error('FAILED:', e.stack || e.message); process.exit(1); });
