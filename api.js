// Everything a teacher's account holds besides quizzes: pictures, game reports and homework,
// plus the pages students use to do homework and the "forgot password" flow.
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const { store, needUser, wrap, hashPassword, tooMany, sha } = require('./auth');
const quizRules = require('./quiz');
const { isRudeName } = require('./names');

const router = express.Router();
const id16 = () => crypto.randomBytes(16).toString('hex');
const num = (v) => (v == null ? null : Number(v)); // Postgres returns big numbers as text
const text = (v) => (typeof v === 'string' ? v : '');

// ---------- pictures ----------

router.post('/images', needUser, express.raw({ type: 'image/jpeg', limit: '400kb' }), wrap(async (req, res) => {
  const b = req.body;
  // The editor always sends a JPEG it made itself; anything else is refused
  if (!Buffer.isBuffer(b) || b.length < 100 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return res.status(400).json({ error: 'This picture could not be used. Try another one.' });
  const { rows } = await store.q('SELECT COUNT(*) AS n FROM images WHERE user_id = ?', [req.user.id]);
  if (Number(rows[0].n) >= 2000) return res.status(400).json({ error: 'You have reached the limit of 2000 pictures.' });
  const id = id16();
  await store.q('INSERT INTO images (id, user_id, data, created) VALUES (?, ?, ?, ?)', [id, req.user.id, b, Date.now()]);
  res.json({ id });
}));

// Pictures are public so phones without a login can show them; the id is random and cannot be guessed
async function sendImage(req, res) {
  if (!quizRules.IMAGE_ID.test(req.params.id)) return res.status(404).end();
  const { rows } = await store.q('SELECT data FROM images WHERE id = ?', [req.params.id]);
  if (!rows[0]) return res.status(404).end();
  res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
  res.send(Buffer.from(rows[0].data));
}

// ---------- game reports ----------

async function saveReport(userId, title, players, data) {
  await store.q('INSERT INTO reports (id, user_id, title, played, players, data) VALUES (?, ?, ?, ?, ?, ?)', [id16(), userId, title, Date.now(), players, JSON.stringify(data)]);
  // Keep the newest 200 per teacher
  await store.q('DELETE FROM reports WHERE user_id = ? AND id NOT IN (SELECT id FROM reports WHERE user_id = ? ORDER BY played DESC LIMIT 200)', [userId, userId]);
}

router.get('/reports', needUser, wrap(async (req, res) => {
  const { rows } = await store.q('SELECT id, title, played, players FROM reports WHERE user_id = ? ORDER BY played DESC', [req.user.id]);
  res.json({ reports: rows.map((r) => ({ id: r.id, title: r.title, played: num(r.played), players: num(r.players) })) });
}));

router.get('/reports/:id', needUser, wrap(async (req, res) => {
  const { rows } = await store.q('SELECT id, title, played, data FROM reports WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!rows[0]) return res.status(404).json({ error: 'This report no longer exists.' });
  res.json({ report: { id: rows[0].id, title: rows[0].title, played: num(rows[0].played), ...JSON.parse(rows[0].data) } });
}));

router.delete('/reports/:id', needUser, wrap(async (req, res) => {
  await store.q('DELETE FROM reports WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  res.json({ ok: true });
}));

// ---------- homework: the teacher's side ----------

const CODE_LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789'; // no l, i, o, 0 or 1, which are easy to mix up
const newCode = () => Array.from(crypto.randomBytes(8), (b) => CODE_LETTERS[b % CODE_LETTERS.length]).join('');

router.post('/homework', needUser, wrap(async (req, res) => {
  const { rows } = await store.q('SELECT title, data FROM quizzes WHERE id = ? AND user_id = ?', [Number.parseInt(req.body.quizId, 10) || 0, req.user.id]);
  const quiz = rows[0] && quizRules.toPlayQuiz({ title: rows[0].title, questions: JSON.parse(rows[0].data) });
  if (!quiz) return res.status(400).json({ error: 'This quiz is not complete, so it cannot be given as homework yet.' });
  const deadline = Number(req.body.deadline) > Date.now() ? Math.round(Number(req.body.deadline)) : null;
  const count = await store.q('SELECT COUNT(*) AS n FROM homework WHERE user_id = ?', [req.user.id]);
  if (Number(count.rows[0].n) >= 200) return res.status(400).json({ error: 'You have 200 homework links. Delete an old one first.' });
  const id = newCode();
  await store.q('INSERT INTO homework (id, user_id, title, quiz, deadline, created) VALUES (?, ?, ?, ?, ?, ?)', [id, req.user.id, quiz.title, JSON.stringify(quiz), deadline, Date.now()]);
  res.json({ homework: { id, title: quiz.title, deadline, created: Date.now(), started: 0, finished: 0 } });
}));

router.get('/homework', needUser, wrap(async (req, res) => {
  const { rows } = await store.q(
    `SELECT h.id, h.title, h.deadline, h.created,
       (SELECT COUNT(*) FROM attempts a WHERE a.homework_id = h.id) AS started,
       (SELECT COUNT(*) FROM attempts a WHERE a.homework_id = h.id AND a.finished IS NOT NULL) AS finished
     FROM homework h WHERE h.user_id = ? ORDER BY h.created DESC`,
    [req.user.id]
  );
  res.json({ homework: rows.map((h) => ({ id: h.id, title: h.title, deadline: num(h.deadline), created: num(h.created), started: num(h.started), finished: num(h.finished) })) });
}));

router.get('/homework/:id', needUser, wrap(async (req, res) => {
  const hw = (await store.q('SELECT id, title, quiz, deadline FROM homework WHERE id = ? AND user_id = ?', [req.params.id, req.user.id])).rows[0];
  if (!hw) return res.status(404).json({ error: 'This homework no longer exists.' });
  const quiz = JSON.parse(hw.quiz);
  const { rows } = await store.q('SELECT name, score, correct, cur, started, finished, data FROM attempts WHERE homework_id = ? ORDER BY score DESC, finished ASC', [hw.id]);
  res.json({
    homework: {
      id: hw.id,
      title: hw.title,
      deadline: num(hw.deadline),
      questions: quiz.questions.map((q) => ({ text: q.text, type: q.type, options: q.options, correct: q.correct, answers: q.answers, points: q.points })),
      attempts: rows.map((a) => ({ name: a.name, score: num(a.score), correct: num(a.correct), done: num(a.cur), started: num(a.started), finished: num(a.finished), answers: JSON.parse(a.data) })),
    },
  });
}));

router.delete('/homework/:id', needUser, wrap(async (req, res) => {
  const { changes } = await store.q('DELETE FROM homework WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (changes) await store.q('DELETE FROM attempts WHERE homework_id = ?', [req.params.id]);
  res.json({ ok: true });
}));

// ---------- homework: the student's side (no login; a secret token marks each attempt) ----------

const GRACE_MS = 1500; // slack for a slow connection when an answer arrives right at the end

async function loadAttempt(token) {
  if (!token) return null;
  const att = (await store.q('SELECT * FROM attempts WHERE token_hash = ?', [sha(token)])).rows[0];
  if (!att) return null;
  const hw = (await store.q('SELECT id, title, quiz FROM homework WHERE id = ?', [att.homework_id])).rows[0];
  if (!hw) return null;
  for (const k of ['score', 'correct', 'cur', 'q_started', 'streak', 'started', 'finished']) att[k] = num(att[k]);
  att.answers = JSON.parse(att.data);
  return { att, quiz: JSON.parse(hw.quiz), hw };
}

const saveAttempt = (att) =>
  store.q('UPDATE attempts SET score = ?, correct = ?, cur = ?, q_started = ?, streak = ?, finished = ?, data = ? WHERE id = ?', [att.score, att.correct, att.cur, att.q_started, att.streak, att.finished, JSON.stringify(att.answers), att.id]);

// A question that was shown but never answered in time counts as missed
function missIfExpired(att, quiz) {
  const q = quiz.questions[att.cur];
  if (!q || !att.q_started || Date.now() <= att.q_started + q.time * 1000 + GRACE_MS) return false;
  att.answers.push({ a: null, ok: q.type === 'poll' ? null : false, pts: 0 });
  if (q.type !== 'poll') att.streak = 0;
  att.cur++;
  att.q_started = 0;
  return true;
}

async function summary(att, quiz, hw) {
  const { rows } = await store.q('SELECT id, name, score FROM attempts WHERE homework_id = ? AND finished IS NOT NULL ORDER BY score DESC, finished ASC', [hw.id]);
  return {
    done: true,
    title: hw.title,
    name: att.name,
    score: att.score,
    correct: att.correct,
    total: quiz.questions.filter((q) => q.type !== 'poll').length,
    rank: rows.findIndex((r) => r.id === att.id) + 1,
    of: rows.length,
    top: rows.slice(0, 10).map((r) => ({ name: r.name, score: num(r.score) })),
  };
}

router.get('/hw/:id', wrap(async (req, res) => {
  const hw = (await store.q('SELECT id, title, quiz, deadline FROM homework WHERE id = ?', [text(req.params.id).toLowerCase()])).rows[0];
  if (!hw) return res.status(404).json({ error: 'This homework link does not work. Check it with your teacher.' });
  const deadline = num(hw.deadline);
  res.json({ title: hw.title, total: JSON.parse(hw.quiz).questions.length, deadline, closed: !!deadline && Date.now() > deadline });
}));

router.post('/hw/:id/start', wrap(async (req, res) => {
  if (tooMany('hw|' + req.ip, 400, 60 * 60 * 1000)) return res.status(429).json({ error: 'Too many tries. Wait a while and try again.' });
  const hw = (await store.q('SELECT id, deadline FROM homework WHERE id = ?', [text(req.params.id).toLowerCase()])).rows[0];
  if (!hw) return res.status(404).json({ error: 'This homework link does not work. Check it with your teacher.' });
  if (hw.deadline && Date.now() > num(hw.deadline)) return res.status(400).json({ error: 'The time for this homework is over.' });
  const name = quizRules.str(req.body.name, 20);
  if (!name) return res.status(400).json({ error: 'Please type your name.' });
  if (isRudeName(name)) return res.status(400).json({ error: 'Please use your real name.' });
  const others = (await store.q('SELECT name FROM attempts WHERE homework_id = ?', [hw.id])).rows;
  if (others.length >= 1000) return res.status(400).json({ error: 'This homework is full.' });
  if (others.some((o) => o.name.toLowerCase() === name.toLowerCase())) return res.status(409).json({ error: 'Someone has already done this homework with this name. Add your surname, or ask your teacher.' });
  const token = crypto.randomBytes(24).toString('hex');
  await store.q('INSERT INTO attempts (id, homework_id, name, token_hash, score, correct, cur, q_started, streak, started, finished, data) VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, ?, NULL, ?)', [id16(), hw.id, name, sha(token), Date.now(), '[]']);
  res.json({ token, name });
}));

// Gives the question the student is on. Asking again (after a refresh) returns the same question with less time left.
router.post('/hw/next', wrap(async (req, res) => {
  const found = await loadAttempt(text(req.body.token));
  if (!found) return res.status(404).json({ error: 'This homework could not be found. Start again from the link.' });
  const { att, quiz, hw } = found;
  if (att.finished) return res.json(await summary(att, quiz, hw));
  missIfExpired(att, quiz);
  if (att.cur >= quiz.questions.length) {
    att.finished = Date.now();
    await saveAttempt(att);
    return res.json(await summary(att, quiz, hw));
  }
  if (!att.q_started) att.q_started = Date.now();
  await saveAttempt(att);
  const q = quiz.questions[att.cur];
  res.json({
    done: false,
    index: att.cur,
    total: quiz.questions.length,
    type: q.type,
    text: q.text,
    options: q.options,
    image: q.image,
    points: q.points,
    duration: q.time * 1000,
    remaining: Math.max(0, att.q_started + q.time * 1000 - Date.now()),
    score: att.score,
  });
}));

router.post('/hw/answer', wrap(async (req, res) => {
  const found = await loadAttempt(text(req.body.token));
  if (!found) return res.status(404).json({ error: 'This homework could not be found. Start again from the link.' });
  const { att, quiz } = found;
  const q = quiz.questions[att.cur];
  if (att.finished || !q || !att.q_started) return res.status(409).json({ error: 'This question is not open. Go to the next one.' });
  const reply = { type: q.type, worth: q.points, correctText: quizRules.correctText(q), answered: true, correct: false, points: 0, bonus: 0 };
  if (missIfExpired(att, quiz)) {
    reply.answered = false;
  } else {
    const answer = quizRules.readAnswer(q, req.body);
    if (!answer) return res.status(400).json({ error: 'Choose or type an answer first.' });
    const given = q.type === 'text' ? answer.text : answer.choice;
    if (q.type === 'poll') {
      att.answers.push({ a: given, ok: null, pts: 0 });
    } else {
      reply.correct = quizRules.isCorrect(q, answer);
      att.streak = reply.correct ? att.streak + 1 : 0;
      if (reply.correct) {
        Object.assign(reply, quizRules.score(q, (Date.now() - att.q_started) / (q.time * 1000), att.streak));
        att.correct++;
        att.score += reply.points;
      }
      att.answers.push({ a: given, ok: reply.correct, pts: reply.points });
    }
    att.cur++;
    att.q_started = 0;
  }
  await saveAttempt(att);
  res.json({ ...reply, streak: att.streak, score: att.score, isLast: att.cur >= quiz.questions.length });
}));

// ---------- forgot password ----------
// Needs an email sender: set RESEND_API_KEY and MAIL_FROM. Without them the feature is switched off.

const mailReady = () => !!(process.env.RESEND_API_KEY && process.env.MAIL_FROM) || !!process.env.MAIL_DEBUG;
// The address in the email must not come from the request, or someone could make the link point to their own site
const siteUrl = () => (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, '');

async function sendMail(to, subject, body) {
  if (process.env.MAIL_DEBUG) {
    // For tests and local work only: the message is written out instead of being sent
    if (process.env.MAIL_DEBUG_FILE) fs.appendFileSync(process.env.MAIL_DEBUG_FILE, JSON.stringify({ to, subject, body }) + '\n');
    else console.log(`[mail to ${to}] ${subject}\n${body}`);
    return;
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.MAIL_FROM, to: [to], subject, text: body }),
  });
  if (!res.ok) throw new Error(`Email was not sent (${res.status})`);
}

router.get('/config', (req, res) => res.json({ mail: mailReady() }));

router.post('/forgot', wrap(async (req, res) => {
  const email = text(req.body.email).trim().toLowerCase();
  if (!mailReady()) return res.status(503).json({ error: 'Password reset by email is not set up on this site yet. Ask the person who runs it.' });
  if (tooMany(`forgot|${req.ip}|${email}`, 5, 60 * 60 * 1000)) return res.status(429).json({ error: 'Too many tries. Wait an hour and try again.' });
  const user = await store.userByEmail(email);
  if (user) {
    const token = crypto.randomBytes(32).toString('hex');
    await store.q('DELETE FROM resets WHERE user_id = ? OR expires < ?', [user.id, Date.now()]);
    await store.q('INSERT INTO resets (token_hash, user_id, expires) VALUES (?, ?, ?)', [sha(token), user.id, Date.now() + 60 * 60 * 1000]);
    const link = `${siteUrl()}/host.html?reset=${token}`;
    await sendMail(user.email, 'Reset your QuizRush password', `Hello ${user.name},\n\nOpen this link to choose a new password. It works for one hour.\n\n${link}\n\nIf you did not ask for this, you can ignore this email.`).catch((e) => console.error(e.message));
  }
  // The same answer whether or not the email has an account, so nobody can use this to find out who is registered
  res.json({ ok: true });
}));

router.post('/reset', wrap(async (req, res) => {
  if (tooMany('reset|' + req.ip, 20, 60 * 60 * 1000)) return res.status(429).json({ error: 'Too many tries. Wait a while and try again.' });
  const password = text(req.body.password);
  if (password.length < 8 || password.length > 200) return res.status(400).json({ error: 'The password needs at least 8 characters.' });
  const hash = sha(text(req.body.token));
  const row = (await store.q('SELECT user_id FROM resets WHERE token_hash = ? AND expires > ?', [hash, Date.now()])).rows[0];
  if (!row) return res.status(400).json({ error: 'This reset link is old or has been used. Ask for a new one.' });
  await store.q('UPDATE users SET pass = ? WHERE id = ?', [await hashPassword(password), row.user_id]);
  await store.q('DELETE FROM resets WHERE user_id = ?', [row.user_id]);
  await store.q('DELETE FROM sessions WHERE user_id = ?', [row.user_id]); // log out everywhere
  res.json({ ok: true });
}));

// Problems thrown before a route runs, such as a picture that is too big
router.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  res.status(err.status === 413 ? 413 : 400).json({ error: err.status === 413 ? 'This is too big to upload.' : 'This request could not be read.' });
});

module.exports = { router, saveReport, sendImage: wrap(sendImage) };
