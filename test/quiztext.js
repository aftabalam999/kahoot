// Checks how questions are found in text taken from a PDF. Run with: node test/quiztext.js
const assert = require('assert');
const { questionsFromText } = require('../public/quiztext.js');
const q = (text) => questionsFromText(text);

// The plain format, with a title, a page number, a time and an answer per question
let r = q(`Science quiz
Class 8

1. Which planet is known as the Red Planet?
A) Venus
B) Mars
C) Jupiter
D) Saturn
Answer: B
Time: 30

Page 1 of 2
2) Water boils at 100 degrees Celsius
at sea level.
(a) True
(b) False
Ans: (a)
Explanation: a) this line and the next are not options
b) neither is this
`);
assert.deepStrictEqual(r.errors, []);
assert.strictEqual(r.unanswered, 0);
assert.deepStrictEqual(r.questions[0], { text: 'Which planet is known as the Red Planet?', options: ['Venus', 'Mars', 'Jupiter', 'Saturn'], correct: 1, time: 30, points: 1 });
assert.deepStrictEqual(r.questions[1], { text: 'Water boils at 100 degrees Celsius at sea level.', options: ['True', 'False', '', ''], correct: 0, time: 20, points: 1 });

// No time anywhere: every question gets 20 seconds. Odd times go to the nearest choice; minutes work.
assert.strictEqual(q('1. Q?\nA) x\nB) y\nAnswer: A').questions[0].time, 20);
assert.strictEqual(q('1. Q?\nA) x\nB) y\nAnswer: A\nTime: 50 seconds').questions[0].time, 45);
assert.strictEqual(q('1. Q?\nA) x\nB) y\nAnswer: A\nTime limit - 1 min').questions[0].time, 60);

// Points: double, triple, none; anything else is normal
for (const [line, want] of [['Points: double', 2], ['Points: 2x', 2], ['Points - Triple', 3], ['Points: 3', 3], ['Points: none', 0], ['Points: 0', 0], ['Marks: 4', 1], ['Points: normal', 1]]) {
  assert.strictEqual(q('1. Q?\nA) x\nB) y\nAnswer: A\n' + line).questions[0].points, want, line);
}
assert.strictEqual(q('1. Q?\nA) x\nB) y\nAnswer: A').questions[0].points, 1);

// Options side by side, as in a two-column layout; Q-style numbers; answer given as the option's text
r = q('Q1. Largest ocean?\nA. Atlantic   B. Indian\nC. Arctic   D. Pacific\nCorrect answer: pacific\nQuestion 2: 12 x 8 = ?\na) 86 b) 96 c) 98 d) 108\nAnswer is b');
assert.deepStrictEqual(r.questions[0].options, ['Atlantic', 'Indian', 'Arctic', 'Pacific']);
assert.strictEqual(r.questions[0].correct, 3);
assert.deepStrictEqual(r.questions[1].options, ['86', '96', '98', '108']);
assert.strictEqual(r.questions[1].correct, 1);

// The right option marked with a star, a tick or (correct)
assert.strictEqual(q('1. Q?\nA) x\n*B) y\nC) z').questions[0].correct, 1);
assert.strictEqual(q('1. Q?\nA) x\nB) y\nC) z ✓').questions[0].correct, 2);
r = q('1. Q?\nA) x (correct)\nB) y');
assert.strictEqual(r.questions[0].correct, 0);
assert.strictEqual(r.questions[0].options[0], 'x');

// An answer key at the end, in two common shapes
r = q('1. One?\nA) a\nB) b\n2. Two?\nA) a\nB) b\nC) c\n3. Three?\nA) a\nB) b\nAnswer Key\n1. B\n2. C\n3. A');
assert.deepStrictEqual(r.questions.map((x) => x.correct), [1, 2, 0]);
assert.strictEqual(r.questions.length, 3, 'key lines are not read as questions');
r = q('1. One?\nA) a\nB) b\n2. Two?\nA) a\nB) b\nAnswers: 1-B, 2 (a)');
assert.deepStrictEqual(r.questions.map((x) => x.correct), [1, 0]);

// No answer found: the question still comes in, flagged for the teacher to choose
r = q('1. One?\nA) a\nB) b\n2. Two?\nA) a\nB) b\nAnswer: D');
assert.strictEqual(r.unanswered, 2);
assert.ok(r.questions[0].check && r.questions[1].check);

// Things that look like markers but are not
r = q('1. The value 3.5 metres is closest to?\nA) 3 m\nB) 4 m\nE. coli is a bacterium, said the note\nAnswer: B');
assert.strictEqual(r.questions.length, 1);
assert.strictEqual(r.questions[0].options[1], '4 m E. coli is a bacterium, said the note');
r = q('1. A long option?\nA) first part\n3.5 metres more\nB) second\nAnswer: A');
assert.strictEqual(r.questions[0].options[0], 'first part 3.5 metres more');

// Problems are explained and the good questions still come in
r = q('1. Only one option?\nA) a\n2. Five options?\nA) a\nB) b\nC) c\nD) d\nE) e\n3. Good?\nA) a\nB) b\nAnswer: A');
assert.strictEqual(r.questions.length, 1);
assert.strictEqual(r.errors.length, 2);
assert.ok(r.errors[0].startsWith('Question 1:') && r.errors[1].startsWith('Question 2:'));

assert.deepStrictEqual(q('Just a paragraph of text with no questions.'), { questions: [], errors: [], unanswered: 0 });
console.log('OK: questions from PDF text');
