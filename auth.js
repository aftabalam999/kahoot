// Teacher accounts, login sessions and saved quizzes, kept in one SQLite file.
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { promisify } = require('util');
const { DatabaseSync } = require('node:sqlite');

const scrypt = promisify(crypto.scrypt);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const COOKIE = 'qr_session';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'quizrush.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, pass TEXT NOT NULL, created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS quizzes (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, title TEXT NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS quizzes_user ON quizzes (user_id);
`);

const q = {
  userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
  addUser: db.prepare('INSERT INTO users (email, name, pass, created) VALUES (?, ?, ?, ?)'),
  addSession: db.prepare('INSERT INTO sessions (token_hash, user_id, expires) VALUES (?, ?, ?)'),
  session: db.prepare('SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires > ?'),
  dropSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
  dropOldSessions: db.prepare('DELETE FROM sessions WHERE expires <= ?'),
  quizzes: db.prepare('SELECT id, title, data FROM quizzes WHERE user_id = ? ORDER BY updated DESC'),
  countQuizzes: db.prepare('SELECT COUNT(*) AS n FROM quizzes WHERE user_id = ?'),
  addQuiz: db.prepare('INSERT INTO quizzes (user_id, title, data, updated) VALUES (?, ?, ?, ?)'),
  setQuiz: db.prepare('UPDATE quizzes SET title = ?, data = ?, updated = ? WHERE id = ? AND user_id = ?'),
  dropQuiz: db.prepare('DELETE FROM quizzes WHERE id = ? AND user_id = ?'),
};
setInterval(() => q.dropOldSessions.run(Date.now()), 60 * 60 * 1000).unref();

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
function userFromCookie(cookieHeader) {
  const token = tokenFrom(cookieHeader);
  return (token && q.session.get(sha(token), Date.now())) || null;
}
function startSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  q.addSession.run(sha(token), userId, Date.now() + SESSION_MS);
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
    questions.push({ text: String(item.text ?? '').slice(0, 300), options, correct, time });
  }
  return { title, questions };
}
const quizOut = (row) => ({ id: row.id, title: row.title, questions: JSON.parse(row.data) });

// ---------- routes ----------

const router = express.Router();
router.use(express.json({ limit: '1mb' }));
router.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  req.user = userFromCookie(req.headers.cookie);
  next();
});
const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
  console.error(e);
  res.status(500).json({ error: 'Something went wrong. Try again.' });
});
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
  if (q.userByEmail.get(email)) return res.status(409).json({ error: 'An account with this email already exists. Log in instead.' });
  const info = q.addUser.run(email, name, await hashPassword(password), Date.now());
  startSession(req, res, Number(info.lastInsertRowid));
  res.json({ user: { name, email } });
}));

router.post('/login', wrap(async (req, res) => {
  const email = text(req.body.email).trim().toLowerCase();
  const password = text(req.body.password).slice(0, 200);
  if (tooMany(`login|${req.ip}|${email}`, 10, 15 * 60 * 1000)) return res.status(429).json({ error: 'Too many tries. Wait 15 minutes and try again.' });
  const user = q.userByEmail.get(email);
  const ok = await checkPassword(password, user ? user.pass : DUMMY);
  if (!user || !ok) return res.status(401).json({ error: 'The email or password is wrong.' });
  startSession(req, res, user.id);
  res.json({ user: { name: user.name, email: user.email } });
}));

router.post('/logout', (req, res) => {
  const token = tokenFrom(req.headers.cookie);
  if (token) q.dropSession.run(sha(token));
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  res.json({ ok: true });
});

router.get('/me', needUser, (req, res) => res.json({ user: { name: req.user.name, email: req.user.email } }));

router.get('/quizzes', needUser, (req, res) => res.json({ quizzes: q.quizzes.all(req.user.id).map(quizOut) }));

router.post('/quizzes', needUser, (req, res) => {
  const quiz = cleanStoredQuiz(req.body);
  if (!quiz) return res.status(400).json({ error: 'This quiz could not be saved. Check the title and questions.' });
  if (q.countQuizzes.get(req.user.id).n >= 500) return res.status(400).json({ error: 'You have reached 500 quizzes. Delete one first.' });
  const info = q.addQuiz.run(req.user.id, quiz.title, JSON.stringify(quiz.questions), Date.now());
  res.json({ quiz: { id: Number(info.lastInsertRowid), ...quiz } });
});

router.put('/quizzes/:id', needUser, (req, res) => {
  const quiz = cleanStoredQuiz(req.body);
  if (!quiz) return res.status(400).json({ error: 'This quiz could not be saved. Check the title and questions.' });
  const info = q.setQuiz.run(quiz.title, JSON.stringify(quiz.questions), Date.now(), Number(req.params.id) || 0, req.user.id);
  if (!info.changes) return res.status(404).json({ error: 'This quiz no longer exists.' });
  res.json({ quiz: { id: Number(req.params.id), ...quiz } });
});

router.delete('/quizzes/:id', needUser, (req, res) => {
  q.dropQuiz.run(Number(req.params.id) || 0, req.user.id);
  res.json({ ok: true });
});

module.exports = { router, userFromCookie };
