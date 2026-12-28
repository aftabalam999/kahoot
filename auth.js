// Teacher accounts, login sessions and saved quizzes. store.js decides where they are kept.
const express = require('express');
const crypto = require('crypto');
const { promisify } = require('util');
const store = require('./store');
const events = new (require('events').EventEmitter)(); // lets the game server react, e.g. when a quiz is deleted

const scrypt = promisify(crypto.scrypt);
const COOKIE = 'qr_session';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

setInterval(() => store.dropOldSessions().catch(() => {}), 60 * 60 * 1000).unref();

// ---------- passwords and sessions ----------

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}
async function checkPassword(password, stored) {
  const [salt, key] = stored.split(':');
  const got = await scrypt(password, Buffer.from(salt, 'hex'), 64);
  return crypto.timingSafeEqual(got, Buffer.from(key, 'hex'));
}
// Checked when the email is unknown, so a wrong email takes as long as a wrong password
const DUMMY = `${'00'.repeat(16)}:${'00'.repeat(64)}`;

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function tokenFrom(cookieHeader) {
  for (const part of String(cookieHeader || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return v.join('=');
  }
  return null;
}
async function userFromCookie(cookieHeader) {
  const token = tokenFrom(cookieHeader);
  return token ? store.session(sha(token)) : null;
}
async function startSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  await store.addSession(sha(token), userId, Date.now() + SESSION_MS);
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MS / 1000}${secure ? '; Secure' : ''}`);
}

// ---------- limits on guessing ----------

const attempts = new Map();
function tooMany(key, max, windowMs) {
  const now = Date.now();
  let a = attempts.get(key);
  if (!a || a.reset < now) attempts.set(key, (a = { n: 0, reset: now + windowMs }));
  return ++a.n > max;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, a] of attempts) if (a.reset < now) attempts.delete(k);
}, 10 * 60 * 1000).unref();

// ---------- quiz checks ----------

function cleanStoredQuiz(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.questions)) return null;
  if (raw.questions.length < 1 || raw.questions.length > 200) return null;
  const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 100) : '';
  if (!title) return null;
  const questions = [];
  for (const item of raw.questions) {
    if (!item || !Array.isArray(item.options)) return null;
    const options = [0, 1, 2, 3].map((i) => String(item.options[i] ?? '').slice(0, 120));
    const correct = Number(item.correct);
    if (!Number.isInteger(correct) || correct < 0 || correct > 3) return null;
    const time = Math.min(240, Math.max(5, Math.round(Number(item.time)) || 20));
    const points = [0, 1, 2, 3].includes(Number(item.points)) ? Number(item.points) : 1;
    questions.push({ text: String(item.text ?? '').slice(0, 300), options, correct, time, points });
  }
  return { title, questions };
}
const quizOut = (row) => ({ id: row.id, title: row.title, questions: JSON.parse(row.data) });

// ---------- routes ----------

const router = express.Router();
router.use(express.json({ limit: '1mb' }));
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch((e) => {
  console.error(e);
  res.status(500).json({ error: 'Something went wrong. Try again.' });
});
router.use(wrap(async (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  req.user = await userFromCookie(req.headers.cookie);
  next();
}));
const needUser = (req, res, next) => (req.user ? next() : res.status(401).json({ error: 'Please log in.' }));
const text = (v) => (typeof v === 'string' ? v : '');

router.post('/signup', wrap(async (req, res) => {
  if (tooMany('signup|' + req.ip, 20, 60 * 60 * 1000)) return res.status(429).json({ error: 'Too many tries. Wait a while and try again.' });
  const name = text(req.body.name).trim().slice(0, 50);
  const email = text(req.body.email).trim().toLowerCase();
  const password = text(req.body.password);
  if (!name) return res.status(400).json({ error: 'Type your name.' });
  if (email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Type a valid email address.' });
  if (password.length < 8 || password.length > 200) return res.status(400).json({ error: 'The password needs at least 8 characters.' });
  if (await store.userByEmail(email)) return res.status(409).json({ error: 'An account with this email already exists. Log in instead.' });
  const id = await store.addUser(email, name, await hashPassword(password));
  await startSession(req, res, id);
  res.json({ user: { name, email } });
}));

router.post('/login', wrap(async (req, res) => {
  const email = text(req.body.email).trim().toLowerCase();
  const password = text(req.body.password).slice(0, 200);
  if (tooMany(`login|${req.ip}|${email}`, 10, 15 * 60 * 1000)) return res.status(429).json({ error: 'Too many tries. Wait 15 minutes and try again.' });
  const user = await store.userByEmail(email);
  const ok = await checkPassword(password, user ? user.pass : DUMMY);
  if (!user || !ok) return res.status(401).json({ error: 'The email or password is wrong.' });
  await startSession(req, res, user.id);
  res.json({ user: { name: user.name, email: user.email } });
}));

router.post('/logout', wrap(async (req, res) => {
  const token = tokenFrom(req.headers.cookie);
  if (token) await store.dropSession(sha(token));
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  res.json({ ok: true });
}));

router.get('/me', needUser, (req, res) => res.json({ user: { name: req.user.name, email: req.user.email } }));

router.get('/quizzes', needUser, wrap(async (req, res) => res.json({ quizzes: (await store.quizzes(req.user.id)).map(quizOut) })));

router.post('/quizzes', needUser, wrap(async (req, res) => {
  const quiz = cleanStoredQuiz(req.body);
  if (!quiz) return res.status(400).json({ error: 'This quiz could not be saved. Check the title and questions.' });
  if ((await store.countQuizzes(req.user.id)) >= 500) return res.status(400).json({ error: 'You have reached 500 quizzes. Delete one first.' });
  const id = await store.addQuiz(req.user.id, quiz.title, JSON.stringify(quiz.questions));
  res.json({ quiz: { id, ...quiz } });
}));

router.put('/quizzes/:id', needUser, wrap(async (req, res) => {
  const quiz = cleanStoredQuiz(req.body);
  if (!quiz) return res.status(400).json({ error: 'This quiz could not be saved. Check the title and questions.' });
  const id = Number.parseInt(req.params.id, 10) || 0;
  const changed = await store.setQuiz(id, req.user.id, quiz.title, JSON.stringify(quiz.questions));
  if (!changed) return res.status(404).json({ error: 'This quiz no longer exists.' });
  res.json({ quiz: { id, ...quiz } });
}));

router.delete('/quizzes/:id', needUser, wrap(async (req, res) => {
  const quizId = Number.parseInt(req.params.id, 10) || 0;
  await store.dropQuiz(quizId, req.user.id);
  events.emit('quizDeleted', { userId: req.user.id, quizId });
  res.json({ ok: true });
}));

module.exports = { router, userFromCookie, store, events };
