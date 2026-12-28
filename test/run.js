// Runs every test against a fresh server with its own empty database, so no real data is touched.
// Usage: npm test
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quizrush-test-'));
const port = 3400 + Math.floor(Math.random() * 500);
const url = `http://localhost:${port}`;
const run = (file, env = {}) => spawnSync(process.execPath, [path.join(__dirname, file)], { stdio: 'inherit', env: { ...process.env, ...env } }).status === 0;

let ok = run('quiztext.js');
const env = { ...process.env, PORT: String(port), DATA_DIR: dataDir, MAIL_DEBUG: '1', COUNTDOWN_MS: '0', MAIL_DEBUG_FILE: path.join(dataDir, 'mail.log') };
delete env.DATABASE_URL;
const server = spawn(process.execPath, [path.join(root, 'server.js')], { env, stdio: ['ignore', 'ignore', 'inherit'] });

(async () => {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(url + '/healthz')).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  for (const file of fs.readdirSync(__dirname).filter((f) => /^(load|features).*\.js$/.test(f)).sort()) {
    ok = run(file, { URL: url, MAIL_DEBUG_FILE: env.MAIL_DEBUG_FILE }) && ok;
  }
  server.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
  console.log(ok ? 'ALL TESTS PASSED' : 'SOME TESTS FAILED');
  process.exit(ok ? 0 : 1);
})();
