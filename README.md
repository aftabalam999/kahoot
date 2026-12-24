# QuizRush

A live quiz for a class or a meeting. The presenter makes a quiz and shows it on a big screen. Players join on their phones with a 6-digit PIN or a QR code and answer each question against the clock.

## Run it on your computer

```bash
npm install
npm start
```

- Presenter: open `http://localhost:3000/host.html`
- Players: open the address shown on the lobby screen, or scan the QR code

On your own computer, phones must be on the same Wi-Fi as the computer. To let people join from any network, put the app on a host (see below).

## How a game works

1. The presenter makes a quiz: each question has 2 to 4 options, one marked correct, and a time limit.
2. "Start game" gives a PIN and a QR code. Players type the PIN and a name.
3. Each question shows on the big screen and on every phone. A correct answer earns 500 to 1000 points; faster is more.
4. After each question the big screen shows the correct answer, how many chose each option, and the top 5.
5. At the end there is a full leaderboard, which can be downloaded as a CSV file.

There is no fixed limit on players. `npm test` plays a full game with 70 pretend players against a running server.

## Good to know

- Quizzes are saved in the presenter's browser (no login). Use Export and Import to move a quiz to another computer.
- Games live in the server's memory. If the server restarts, games in progress are lost; saved quizzes are not.
- A player whose phone locks or loses signal is put back into the game when it reconnects.

## Put it on the internet

Any host that runs a Node.js server with WebSockets works (Render, Railway, Fly.io, a VPS).

- Build command: `npm install`
- Start command: `npm start`
- Run one instance only, because games are kept in memory.
- Optional: set `PUBLIC_URL` (for example `https://quiz.example.org`) if the join address on the lobby screen is wrong behind a proxy.
