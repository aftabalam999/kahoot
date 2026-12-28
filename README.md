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

1. The presenter makes a quiz: each question has 2 to 4 options, one marked correct, a time limit, and how much it is worth (normal, double, triple or no points).
   Many questions can be added at once from a PDF. Number each question (1. 2. 3.), start each option with A) B) C) D), and add a line like "Answer: B" after it, or an answer key at the end. "Time: 30" is optional: without it a question gets 20 seconds. "Points: double" (or triple, or none) is optional too. The PDF is read in the teacher's browser and must contain real text; a scanned page cannot be read. The editor has a sample PDF to download.
2. "Start game" gives a PIN and a QR code. Players type the PIN and a name.
3. Each question shows on the big screen and on every phone. A correct answer earns 500 to 1000 points; faster is more.
4. After each question the big screen shows the correct answer, how many chose each option, and the top 5.
5. At the end there is a full leaderboard, which can be downloaded as a CSV file.

There is no fixed limit on players. `npm test` starts its own server with an empty test database, checks accounts and plays a full game with 70 pretend players. It does not touch your real data.

## Good to know

- The first screen asks "teacher or student". Students only join and play, with no account. A QR code or PIN link always opens as a student.
- Teachers create an account with an email and password. Their quizzes are saved to the account and open on any device. Starting a game needs a login.
- On your own computer, accounts and quizzes are kept in one SQLite file, `data/quizrush.db`. When hosted they are kept in Postgres. Passwords are stored hashed (scrypt), never as plain text.
- There is no "forgot password" yet, because that needs an email service.
- Games live in the server's memory. If the server restarts, games in progress are lost; saved quizzes are not.
- Everything is free. There are no ads and no paid plans.
- A player whose phone locks or loses signal is put back into the game when it reconnects.

## Put it on the internet for free (Render + Neon)

The app runs on Render's free plan. Teacher accounts and quizzes go in a free Neon Postgres database, so they are kept when the server restarts.

1. In Neon, create a project and copy its connection string (it starts with `postgresql://`).
2. In Render, choose New > Blueprint and pick this GitHub repo. Render reads `render.yaml`.
3. When Render asks for `DATABASE_URL`, paste the Neon connection string. Then apply.
4. Open the address Render gives you. Every push to `main` is deployed again.

Good to know about hosting:

- Treat the connection string like a password. Keep it out of the code and out of chat.
- The free Render server sleeps after about 15 minutes without visitors. The next visit takes up to a minute to wake it, so open the site a few minutes before class.
- Run one instance only, because games are kept in memory.
- Without `DATABASE_URL` the app uses the SQLite file instead; set `DATA_DIR` to choose its folder. That needs Node.js 22.13 or newer.
- `TRUST_PROXY=1` (already in `render.yaml`) lets the limit on login tries count each visitor separately behind Render's proxy.
- Optional: set `PUBLIC_URL` (for example `https://quiz.example.org`) if the join address on the lobby screen is wrong.
