// Where teacher accounts, login sessions and quizzes are kept.
// With DATABASE_URL set it uses Postgres (for hosting); without it, one SQLite file (for your own computer).
const path = require('path');
const fs = require('fs');

// Tables added after the first version. They use text ids made in Node, so both databases share one definition.
function extraTables(blob) {
  return `
    CREATE TABLE IF NOT EXISTS images (
      id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, data ${blob} NOT NULL, created BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, title TEXT NOT NULL, played BIGINT NOT NULL, players INTEGER NOT NULL, data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS reports_user ON reports (user_id, played);
    CREATE TABLE IF NOT EXISTS homework (
      id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, title TEXT NOT NULL, quiz TEXT NOT NULL, deadline BIGINT, created BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS homework_user ON homework (user_id);
    CREATE TABLE IF NOT EXISTS attempts (
      id TEXT PRIMARY KEY, homework_id TEXT NOT NULL, name TEXT NOT NULL, token_hash TEXT NOT NULL, score INTEGER NOT NULL, correct INTEGER NOT NULL,
      cur INTEGER NOT NULL, q_started BIGINT NOT NULL, streak INTEGER NOT NULL, started BIGINT NOT NULL, finished BIGINT, data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS attempts_homework ON attempts (homework_id);
    CREATE INDEX IF NOT EXISTS attempts_token ON attempts (token_hash);
    CREATE TABLE IF NOT EXISTS resets (
      token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires BIGINT NOT NULL
    );
  `;
}

function sqliteStore() {
  const { DatabaseSync } = require('node:sqlite');
  const dir = process.env.DATA_DIR || path.join(__dirname, 'data');
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'quizrush.db'));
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
  db.exec(extraTables('BLOB'));
  const s = {
    userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
    addUser: db.prepare('INSERT INTO users (email, name, pass, created) VALUES (?, ?, ?, ?)'),
    addSession: db.prepare('INSERT INTO sessions (token_hash, user_id, expires) VALUES (?, ?, ?)'),
    session: db.prepare('SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires > ?'),
    dropSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    dropOldSessions: db.prepare('DELETE FROM sessions WHERE expires <= ?'),
    quizzes: db.prepare('SELECT id, title, data FROM quizzes WHERE user_id = ? ORDER BY updated DESC, id DESC'),
    countQuizzes: db.prepare('SELECT COUNT(*) AS n FROM quizzes WHERE user_id = ?'),
    addQuiz: db.prepare('INSERT INTO quizzes (user_id, title, data, updated) VALUES (?, ?, ?, ?)'),
    setQuiz: db.prepare('UPDATE quizzes SET title = ?, data = ?, updated = ? WHERE id = ? AND user_id = ?'),
    dropQuiz: db.prepare('DELETE FROM quizzes WHERE id = ? AND user_id = ?'),
  };
  return {
    kind: 'SQLite file',
    ready: Promise.resolve(),
    // Any other query, written with ? for values. Returns { rows, changes }.
    q: async (sql, args = []) => {
      const st = db.prepare(sql);
      if (/^\s*select/i.test(sql)) return { rows: st.all(...args), changes: 0 };
      return { rows: [], changes: Number(st.run(...args).changes) };
    },
    userByEmail: async (email) => s.userByEmail.get(email) || null,
    addUser: async (email, name, pass) => Number(s.addUser.run(email, name, pass, Date.now()).lastInsertRowid),
    addSession: async (hash, userId, expires) => void s.addSession.run(hash, userId, expires),
    session: async (hash) => s.session.get(hash, Date.now()) || null,
    dropSession: async (hash) => void s.dropSession.run(hash),
    dropOldSessions: async () => void s.dropOldSessions.run(Date.now()),
    quizzes: async (userId) => s.quizzes.all(userId),
    countQuizzes: async (userId) => s.countQuizzes.get(userId).n,
    addQuiz: async (userId, title, data) => Number(s.addQuiz.run(userId, title, data, Date.now()).lastInsertRowid),
    setQuiz: async (id, userId, title, data) => s.setQuiz.run(title, data, Date.now(), id, userId).changes > 0,
    dropQuiz: async (id, userId) => void s.dropQuiz.run(id, userId),
  };
}

function postgresStore(url) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: url, max: 5 });
  pool.on('error', (e) => console.error('Database connection error:', e.message));
  const run = (sql, args) => pool.query(sql, args);
  const ready = run(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, pass TEXT NOT NULL, created BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS quizzes (
      id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL, title TEXT NOT NULL, data TEXT NOT NULL, updated BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS quizzes_user ON quizzes (user_id);
  ` + extraTables('BYTEA'));
  return {
    kind: 'Postgres',
    ready,
    q: async (sql, args = []) => {
      let n = 0;
      const res = await run(sql.replace(/\?/g, () => '$' + ++n), args);
      return { rows: res.rows || [], changes: res.rowCount || 0 };
    },
    userByEmail: async (email) => (await run('SELECT * FROM users WHERE email = $1', [email])).rows[0] || null,
    addUser: async (email, name, pass) =>
      (await run('INSERT INTO users (email, name, pass, created) VALUES ($1, $2, $3, $4) RETURNING id', [email, name, pass, Date.now()])).rows[0].id,
    addSession: async (hash, userId, expires) => void (await run('INSERT INTO sessions (token_hash, user_id, expires) VALUES ($1, $2, $3)', [hash, userId, expires])),
    session: async (hash) =>
      (await run('SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires > $2', [hash, Date.now()])).rows[0] || null,
    dropSession: async (hash) => void (await run('DELETE FROM sessions WHERE token_hash = $1', [hash])),
    dropOldSessions: async () => void (await run('DELETE FROM sessions WHERE expires <= $1', [Date.now()])),
    quizzes: async (userId) => (await run('SELECT id, title, data FROM quizzes WHERE user_id = $1 ORDER BY updated DESC, id DESC', [userId])).rows,
    countQuizzes: async (userId) => Number((await run('SELECT COUNT(*) AS n FROM quizzes WHERE user_id = $1', [userId])).rows[0].n),
    addQuiz: async (userId, title, data) =>
      (await run('INSERT INTO quizzes (user_id, title, data, updated) VALUES ($1, $2, $3, $4) RETURNING id', [userId, title, data, Date.now()])).rows[0].id,
    setQuiz: async (id, userId, title, data) =>
      (await run('UPDATE quizzes SET title = $1, data = $2, updated = $3 WHERE id = $4 AND user_id = $5', [title, data, Date.now(), id, userId])).rowCount > 0,
    dropQuiz: async (id, userId) => void (await run('DELETE FROM quizzes WHERE id = $1 AND user_id = $2', [id, userId])),
  };
}

module.exports = process.env.DATABASE_URL ? postgresStore(process.env.DATABASE_URL) : sqliteStore();
