// Checks the CSV question import. Run with: node test/csv.js
const assert = require('assert');
const { questionsFromCsv, TEMPLATE } = require('../public/csv.js');

// The template itself must import cleanly
let r = questionsFromCsv(TEMPLATE);
assert.deepStrictEqual(r.errors, []);
assert.strictEqual(r.questions.length, 2);
assert.deepStrictEqual(r.questions[0], { text: 'Which planet is known as the Red Planet?', options: ['Venus', 'Mars', 'Jupiter', 'Saturn'], correct: 1, time: 20 });
assert.deepStrictEqual(r.questions[1], { text: 'What is 2 + 2?', options: ['3', '4', '', ''], correct: 1, time: 10 });

// Quotes, commas and line breaks inside a cell, Windows line ends, a BOM, no header, no time
r = questionsFromCsv('\uFEFF"Say ""hi"", then?","Yes, please","No\nthanks",,,a\r\nSecond?,x,y,z,,3\r\n');
assert.deepStrictEqual(r.errors, []);
assert.strictEqual(r.questions[0].text, 'Say "hi", then?');
assert.deepStrictEqual(r.questions[0].options, ['Yes, please', 'No\nthanks', '', '']);
assert.strictEqual(r.questions[0].correct, 0);
assert.strictEqual(r.questions[0].time, 20);
assert.strictEqual(r.questions[1].correct, 2);

// Semicolons (Excel in many countries) and tabs
assert.strictEqual(questionsFromCsv('Question;A;B;C;D;Correct\nQ1?;a, b;c;;;B').questions[0].options[0], 'a, b');
assert.strictEqual(questionsFromCsv('Q1?\tone\ttwo\t\t\ttwo\t45').questions[0].correct, 1);

// The option's own text wins over a position number
assert.strictEqual(questionsFromCsv('2+2?,3,4,5,6,4').questions[0].correct, 1);
// An odd time goes to the nearest choice
assert.strictEqual(questionsFromCsv('Q?,a,b,,,A,50').questions[0].time, 45);

// Bad rows are left out and explained, good rows still come in
r = questionsFromCsv('question,a,b,c,d,correct\n,a,b,,,A\nOne option?,a,,,,A\nNo answer?,a,b,,,\nWrong answer?,a,b,,,E\nEmpty correct?,a,b,,,D\n\nGood?,a,b,,,b');
assert.strictEqual(r.questions.length, 1);
assert.strictEqual(r.errors.length, 5);
assert.ok(r.errors[0].startsWith('Row 2:') && r.errors[4].startsWith('Row 6:'), r.errors.join(' | '));

// No time: 20 seconds. Covers an empty cell, no time column at all, a header without time, and words instead of a number
for (const csv of ['Q?,a,b,c,d,A,', 'Q?,a,b,c,d,A', 'question,option A,option B,option C,option D,correct\nQ?,a,b,c,d,A', 'Q?,a,b,c,d,A,fast', 'Q?,a,b,c,d,A,0']) {
  assert.strictEqual(questionsFromCsv(csv).questions[0].time, 20, csv);
}
assert.strictEqual(questionsFromCsv('Q?,a,b,c,d,A,30 sec').questions[0].time, 30);

assert.deepStrictEqual(questionsFromCsv(''), { questions: [], errors: [] });
console.log('OK: CSV import');
