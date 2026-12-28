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

## What else it does

- **Question kinds:** multiple choice, true or false, a poll with no right answer, and "type the answer".
- **Pictures:** a question can have one picture. It is made smaller in the browser before it is saved.
- **Points and streaks:** a question can be worth normal, double, triple or no points. Each correct answer in a row after the first adds 100 bonus points, up to 500.
- **Countdown and sound:** a "3, 2, 1" before each question, and short sounds on the big screen with a mute button.
- **Teams:** in the lobby the teacher can split players into 2 to 6 teams. A team's score is the average of its players.
- **Leaderboard on phones:** a podium for the top three, places 4 to 10, and the player's own rank.
- **Reports:** every finished game is saved in the teacher's account, with each player's answers and the hardest questions. The newest 200 are kept.
- **Homework:** a quiz can be given as a link that students play alone, once, before an optional last date. The teacher sees the results.
- **Editor tools:** move questions up and down, duplicate a question, preview it, and copy a whole quiz.
- **Name filter:** rude names are refused when joining. It is a word list, not perfect; the teacher can still remove a player.
- **Hindi and English:** a button on every page switches the language. The Hindi text is in `public/hi.js`.
- **Forgot password:** a reset link by email. This needs an email service; see "Email for password reset" below.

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
- Set `PUBLIC_URL` to the site's address (for example `https://quiz.example.org`). On Render this is not needed: Render's own address is used. It is the address put into password-reset emails.

## Email for password reset

"Forgot your password?" only works when the server can send email. It uses [Resend](https://resend.com), which has a free plan.

1. Create a Resend account and an API key, and verify the address or domain you will send from.
2. On the host, set `RESEND_API_KEY` to the key and `MAIL_FROM` to the sender, for example `QuizRush <quiz@your-domain.org>`.

Without these two settings the reset form tells the teacher that it is not set up. For local work, `MAIL_DEBUG=1` prints the email in the server log instead of sending it. Never set `MAIL_DEBUG` on the live site: reset links would be written to the log.

## Tests

`npm test` starts its own server with an empty database and no countdown, then runs:

- `test/quiztext.js`: reading questions from PDF text
- `test/features.js`: pictures, question kinds, streaks, teams, the name filter, reports, homework and password reset
- `test/load.js`: accounts and a full game with 70 pretend players
