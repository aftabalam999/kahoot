# QuizRush

A live quiz for a class or a meeting. The presenter makes a quiz and shows it on a big screen. Players join on their phones with a 6-digit PIN or a QR code and answer each question against the clock.

## Run it on your computer

```bash
npm install
npm start
```

- Teacher: open `http://localhost:3000`, choose "I'm a teacher" and create an account
- Players: open the address shown on the lobby screen, or scan the QR code

On your own computer, phones must be on the same Wi-Fi as the computer. To let people join from any network, put the app on a host (see below).

## How a game works

1. The presenter makes a quiz: each question has 2 to 4 options, one marked correct, and a time limit.
2. "Start game" gives a PIN and a QR code. Players type the PIN and a name.
3. Each question shows on the big screen and on every phone. A correct answer earns 500 to 1000 points; faster is more.
4. After each question the big screen shows the correct answer, how many chose each option, and the top 5.
5. At the end there is a full leaderboard, which can be downloaded as a CSV file.

There is no fixed limit on players. `npm test` checks accounts and plays a full game with 70 pretend players against a running server. It creates two test accounts, so point it at a test server.

## Good to know

- The first screen asks "teacher or student". Students only join and play, with no account. A QR code or PIN link always opens as a student.
- Teachers create an account with an email and password. Their quizzes are saved to the account and open on any device. Starting a game needs a login.
- Accounts and quizzes are kept in one SQLite file, `data/quizrush.db`. Back this file up. Passwords are stored hashed (scrypt), never as plain text.
- There is no "forgot password" yet, because that needs an email service.
- Games live in the server's memory. If the server restarts, games in progress are lost; saved quizzes are not.
- Everything is free. There are no ads and no paid plans.
- A player whose phone locks or loses signal is put back into the game when it reconnects.

## Put it on the internet

Any host that runs a Node.js server with WebSockets works (Render, Railway, Fly.io, a VPS).

- Build command: `npm install`
- Start command: `npm start`
- Needs Node.js 22.13 or newer (it uses Node's built-in SQLite).
- Run one instance only, because games are kept in memory.
- Give it a disk that is kept between restarts and set `DATA_DIR` to a folder on it. On a host without one (for example Render's free plan), every teacher account and quiz is lost on each restart or deploy.
- Set `TRUST_PROXY=1` when the host puts a proxy in front of the app, so the limit on login tries counts each visitor separately.
- Optional: set `PUBLIC_URL` (for example `https://quiz.example.org`) if the join address on the lobby screen is wrong behind a proxy.
