// Finds quiz questions in plain text taken from a PDF. Used by the quiz editor, and by the test in Node.
//
// What it understands:
//   1. Question text            also  Q1.  Q2)  Question 3:
//   A) option   B) option       also  (a)  a.  A:   one per line or several on a line
//   Answer: B                   also  Ans: (b)  Correct answer: Mars  or a * in front of the right option
//   Time: 30                    optional; a question without a time gets 20 seconds
//   Points: double              optional; also triple, none, 2x, 3x, 0. Without it a question has normal points
//   Answer key: 1-B, 2-C ...    optional list at the end, used for questions with no answer of their own
(function (root) {
  const DEFAULT_TIME = 20;
  const LETTERS = 'ABCDEF';

  const Q_RE = /^(?:q(?:uestion|ues)?\.?\s*(\d{1,3})\s*[.):\-]?|(\d{1,3})\s*[.)])\s+(\S.*)$/i;
  const OPT_RE = /^[(\[]?([A-Fa-f])[)\].:]\s*(.*)$/;
  const KEY_RE = /^(?:answer\s*key|answers|solutions?)\b\s*[:.\-]?\s*(.*)$/i;
  const ANS_RE = /^(?:ans|answer|correct\s+answer|correct\s+option|right\s+answer|correct|key)\b\s*(?:is\b)?\s*[:.\-–=]*\s*(.+)$/i;
  const TIME_RE = /^(?:time\s*limit|timer|time)\b\s*[:.\-–=]?\s*(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?)?\b/i;
  const POINTS_RE = /^(?:points?|marks?|score)\b\s*[:.\-–=]?\s*(.+)$/i;
  const STOP_RE = /^(?:explanation|solution|hint|reason)\b/i;
  const PAGE_RE = /^(?:page\s*)?\d{1,4}(?:\s*(?:of|\/)\s*\d{1,4})?$/i;
  const MARK_RE = /\s*(?:\*+|✓|✔|\((?:correct|right)(?: answer)?\)|\[(?:correct|right)(?: answer)?\])\s*$/i;

  function nearest(list, n) {
    return list.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a));
  }

  // "B", "(b)", "B) Mars" give the letter; anything else is compared with the option texts
  function answerIndex(value, options) {
    const letter = /^[(\[]?([A-Fa-f])[)\].:]?(?:\s|$)/.exec(value);
    if (letter) return LETTERS.indexOf(letter[1].toUpperCase());
    const v = value.replace(/[.\s]+$/, '').toLowerCase();
    return options.findIndex((o) => o.toLowerCase() === v);
  }

  // Splits "A) one  B) two  C) three" into its options. `rest` is the text after the first marker.
  function splitInline(rest, firstLetter, count) {
    const parts = [];
    const upper = firstLetter === firstLetter.toUpperCase();
    let next = count + 1;
    while (next < LETTERS.length) {
      const l = upper ? LETTERS[next] : LETTERS[next].toLowerCase();
      const m = new RegExp(`\\s[(\\[]?${l}[)\\].:]\\s`).exec(rest);
      if (!m) break;
      parts.push(rest.slice(0, m.index));
      rest = rest.slice(m.index + m[0].length);
      next++;
    }
    parts.push(rest);
    return parts;
  }

  // Returns { questions, errors, unanswered }.
  // A question whose answer was not found comes back with check: true, so the teacher must choose it.
  function questionsFromText(text, times) {
    times = times || [10, 20, 30, 45, 60, 90, 120];
    const lines = String(text)
      .split(/\r?\n/)
      .map((l) => l.replace(/\s+/g, ' ').trim())
      .filter((l) => l && !PAGE_RE.test(l));

    const found = [];
    const key = new Map();
    let cur = null;
    let inKey = false;

    const addOption = (q, raw, starred) => {
      let t = raw.trim();
      if (MARK_RE.test(t)) {
        t = t.replace(MARK_RE, '');
        starred = true;
      }
      if (starred && q.correct < 0) q.correct = q.options.length;
      q.options.push(t);
    };

    for (let line of lines) {
      if (inKey) {
        for (const m of line.matchAll(/(\d{1,3})\s*[.):\-–=]*\s*[(\[]?([A-Fa-f])[)\]]?(?![a-z])/gi)) {
          if (!key.has(Number(m[1]))) key.set(Number(m[1]), LETTERS.indexOf(m[2].toUpperCase()));
        }
        continue;
      }
      let m = KEY_RE.exec(line);
      if (m) {
        inKey = true;
        lines.push(m[1]); // anything after "Answers:" on the same line is read as part of the key
        continue;
      }
      if ((m = Q_RE.exec(line))) {
        cur = { num: Number(m[1] || m[2]), text: m[3], options: [], correct: -1, time: 0, points: 1, closed: false };
        found.push(cur);
        continue;
      }
      if (!cur) continue; // a title or instructions before the first question

      if ((m = ANS_RE.exec(line)) && cur.options.length) {
        const i = answerIndex(m[1].trim(), cur.options);
        if (i >= 0) cur.correct = i;
        cur.closed = true;
        continue;
      }
      if ((m = TIME_RE.exec(line))) {
        cur.time = Number(m[1]) * (m[2] ? 60 : 1);
        cur.closed = true;
        continue;
      }
      if ((m = POINTS_RE.exec(line)) && cur.options.length) {
        const v = m[1].trim().toLowerCase();
        cur.points = /^(0|no|none|zero|nil)\b/.test(v) ? 0 : /^(triple|3\s*x|x\s*3|3\b)/.test(v) ? 3 : /^(double|2\s*x|x\s*2|2\b)/.test(v) ? 2 : 1;
        cur.closed = true;
        continue;
      }
      if (STOP_RE.test(line)) {
        cur.closed = true;
        continue;
      }
      if (cur.closed) continue;

      const starred = /^[*✓✔]\s*/.test(line);
      if (starred) line = line.replace(/^[*✓✔]+\s*/, '');
      m = OPT_RE.exec(line);
      // Options must come in order (A, then B...), so "E. coli" in the middle of a text is not taken for one
      if (m && LETTERS.indexOf(m[1].toUpperCase()) === cur.options.length) {
        const parts = splitInline(m[2], m[1], cur.options.length);
        parts.forEach((p, i) => addOption(cur, p, starred && i === 0));
      } else if (cur.options.length) {
        cur.options[cur.options.length - 1] += ' ' + line; // an option that runs onto the next line
      } else {
        cur.text += ' ' + line; // a question that runs onto the next line
      }
    }

    const questions = [];
    const errors = [];
    let unanswered = 0;
    for (const q of found) {
      const name = `Question ${q.num}`;
      const options = q.options.map((o) => o.trim().slice(0, 120)).filter(Boolean);
      if (options.length !== q.options.length) q.correct = -1; // an empty option shifts the letters; ask the teacher
      if (!q.text.trim()) errors.push(`${name}: no question text was found.`);
      else if (options.length < 2) errors.push(`${name}: fewer than two options were found.`);
      else if (options.length > 4) errors.push(`${name}: it has ${options.length} options; a question can have 4 at most.`);
      else {
        let correct = q.correct >= 0 ? q.correct : key.has(q.num) ? key.get(q.num) : -1;
        const out = { text: q.text.trim().slice(0, 300), options: [0, 1, 2, 3].map((i) => options[i] || ''), correct: 0, time: q.time > 0 ? nearest(times, q.time) : DEFAULT_TIME, points: q.points };
        if (correct >= 0 && correct < options.length) out.correct = correct;
        else {
          out.check = true;
          unanswered++;
        }
        questions.push(out);
      }
    }
    return { questions, errors, unanswered };
  }

  const api = { questionsFromText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.QuizText = api;
})(typeof window !== 'undefined' ? window : globalThis);
