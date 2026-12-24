// Turns a CSV file into quiz questions. Used by the quiz editor, and by the test in Node.
// Columns, in this order: question, option A, option B, option C, option D, correct, time (seconds).
// The time column is optional: a row without a time gets 20 seconds.
(function (root) {
  const TEMPLATE =
    'question,option A,option B,option C,option D,correct,time\n' +
    'Which planet is known as the Red Planet?,Venus,Mars,Jupiter,Saturn,B,20\n' +
    '"What is 2 + 2?",3,4,,,B,10\n';

  // Excel in some countries saves with ; and some tools use tabs, so look at the first line
  function delimiter(text) {
    const line = text.split(/\r?\n/, 1)[0];
    let best = ',';
    for (const d of [';', '\t']) {
      if (line.split(d).length > line.split(best).length) best = d;
    }
    return best;
  }

  // Returns [{ n: row number in the file, cells: [...] }], skipping empty rows
  function parseCsv(text) {
    text = String(text).replace(/^\uFEFF/, '');
    const d = delimiter(text);
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    const endRow = () => {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    };
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c !== '"') cell += c;
        else if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else if (c === '"' && cell.trim() === '') {
        cell = '';
        quoted = true;
      } else if (c === d) {
        row.push(cell);
        cell = '';
      } else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        endRow();
      } else cell += c;
    }
    if (cell !== '' || row.length) endRow();
    return rows.map((cells, i) => ({ n: i + 1, cells: cells.map((x) => x.trim()) })).filter((r) => r.cells.some((x) => x !== ''));
  }

  // The correct column may hold the option's own text, a letter A-D, or a number 1-4.
  // The text is tried first: with options 3, 4, 5, 6 a "4" must mean the option "4", not the fourth one.
  function correctIndex(value, options) {
    const v = value.toLowerCase();
    if (!v) return -1;
    const byText = options.findIndex((o) => o && o.toLowerCase() === v);
    if (byText >= 0) return byText;
    if (/^[a-d]$/.test(v)) return v.charCodeAt(0) - 97;
    if (/^[1-4]$/.test(v)) return Number(v) - 1;
    return -1;
  }

  function nearest(list, n) {
    return list.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a));
  }

  // Returns { questions, errors }. A row with a problem is left out and explained in errors.
  function questionsFromCsv(text, times) {
    times = times || [10, 20, 30, 45, 60, 90, 120];
    const rows = parseCsv(text);
    if (rows.length && /^questions?( text)?$/i.test(rows[0].cells[0])) rows.shift();
    const questions = [];
    const errors = [];
    for (const { n, cells } of rows) {
      const qText = (cells[0] || '').slice(0, 300);
      const options = [1, 2, 3, 4].map((i) => (cells[i] || '').slice(0, 120));
      const correct = correctIndex(cells[5] || '', options);
      const seconds = parseFloat(cells[6]); // empty, missing or not a number: 20 seconds
      if (!qText) errors.push(`Row ${n}: the question is empty.`);
      else if (options.filter(Boolean).length < 2) errors.push(`Row ${n}: needs at least two options.`);
      else if (correct < 0) errors.push(`Row ${n}: the correct column must be A, B, C or D${cells[5] ? ` (found “${cells[5].slice(0, 20)}”)` : ' (it is empty)'}.`);
      else if (!options[correct]) errors.push(`Row ${n}: option ${'ABCD'[correct]} is marked correct but is empty.`);
      else questions.push({ text: qText, options, correct, time: seconds > 0 ? nearest(times, seconds) : 20 });
    }
    return { questions, errors };
  }

  const api = { parseCsv, questionsFromCsv, TEMPLATE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.QuizCsv = api;
})(typeof window !== 'undefined' ? window : globalThis);
