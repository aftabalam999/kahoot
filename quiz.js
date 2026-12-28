// The rules of a quiz, shared by live games and homework: what a valid question is,
// whether an answer is right, and how many points it earns.
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const IMAGE_ID = /^[a-f0-9]{32}$/;
const TYPES = ['choice', 'poll', 'text'];

const clampTime = (v) => Math.min(240, Math.max(5, Math.round(Number(v)) || 20));
const cleanPoints = (v) => ([0, 1, 2, 3].includes(Number(v)) ? Number(v) : 1); // 0 none, 1 normal, 2 double, 3 triple
const cleanAnswers = (v) => (Array.isArray(v) ? v : []).map((a) => str(a, 60)).filter(Boolean).slice(0, 10);

// A question ready to be played:
//   choice: 2-4 options, one correct      poll: 2-4 options, nothing is correct, no points
//   text:   the player types; any of the accepted answers is correct
function cleanQuestion(q) {
  if (!q || typeof q !== 'object') return null;
  const type = TYPES.includes(q.type) ? q.type : 'choice';
  const text = str(q.text, 300);
  if (!text) return null;
  const out = { type, text, time: clampTime(q.time), points: type === 'poll' ? 0 : cleanPoints(q.points), image: IMAGE_ID.test(q.image) ? q.image : null, options: [], correct: -1, answers: [] };
  if (type === 'text') {
    out.answers = cleanAnswers(q.answers);
    return out.answers.length ? out : null;
  }
  if (!Array.isArray(q.options)) return null;
  out.options = q.options.map((o) => str(o, 120));
  if (out.options.length < 2 || out.options.length > 4 || out.options.some((o) => !o)) return null;
  if (type === 'choice') {
    out.correct = Number(q.correct);
    if (!Number.isInteger(out.correct) || out.correct < 0 || out.correct >= out.options.length) return null;
  }
  return out;
}

function cleanQuiz(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.questions)) return null;
  if (raw.questions.length < 1 || raw.questions.length > 200) return null;
  const questions = raw.questions.map(cleanQuestion);
  if (questions.some((q) => !q)) return null;
  return { title: str(raw.title, 100) || 'Quiz', questions };
}

// A quiz as the editor keeps it: always four option boxes, some of which may be empty
function cleanStoredQuiz(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.questions)) return null;
  if (raw.questions.length < 1 || raw.questions.length > 200) return null;
  const title = str(raw.title, 100);
  if (!title) return null;
  const questions = [];
  for (const item of raw.questions) {
    if (!item || typeof item !== 'object') return null;
    const correct = Number(item.correct);
    questions.push({
      type: TYPES.includes(item.type) ? item.type : 'choice',
      text: String(item.text ?? '').slice(0, 300),
      options: [0, 1, 2, 3].map((i) => String((Array.isArray(item.options) ? item.options[i] : '') ?? '').slice(0, 120)),
      correct: Number.isInteger(correct) && correct >= 0 && correct <= 3 ? correct : 0,
      answers: cleanAnswers(item.answers),
      time: clampTime(item.time),
      points: cleanPoints(item.points),
      image: IMAGE_ID.test(item.image) ? item.image : null,
    });
  }
  return { title, questions };
}

// Editor form -> playable form. Empty option boxes are dropped, so the correct index is worked out again.
function toPlayQuiz(stored) {
  if (!stored || !Array.isArray(stored.questions)) return null;
  return cleanQuiz({
    title: stored.title,
    questions: stored.questions.map((q) => {
      const kept = (q.options || []).map((o, i) => ({ o: String(o || '').trim(), i })).filter((x) => x.o);
      return { ...q, options: kept.map((x) => x.o), correct: kept.findIndex((x) => x.i === q.correct) };
    }),
  });
}

const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

// `answer` is { choice } or { text }, or null when the player did not answer
function isCorrect(q, answer) {
  if (!answer) return false;
  if (q.type === 'choice') return answer.choice === q.correct;
  if (q.type === 'text') return q.answers.some((a) => norm(a) === norm(answer.text));
  return false;
}

// Turns what a phone sent into an answer, or null when it makes no sense for this question
function readAnswer(q, data) {
  if (!data || typeof data !== 'object') return null;
  if (q.type === 'text') {
    const text = str(data.text, 60);
    return text ? { text } : null;
  }
  const choice = Number(data.choice);
  return Number.isInteger(choice) && choice >= 0 && choice < q.options.length ? { choice } : null;
}

// Points for a correct answer: 1000 for an instant one falling to 500 at the last moment, times the
// question's worth, plus 100 for each correct answer in a row after the first (at most 500).
function score(q, usedFraction, streak) {
  if (!q.points) return { points: 0, bonus: 0 };
  const used = Math.min(1, Math.max(0, usedFraction));
  const bonus = Math.min(Math.max(streak - 1, 0), 5) * 100;
  return { points: Math.round(1000 - 500 * used) * q.points + bonus, bonus };
}

const correctText = (q) => (q.type === 'choice' ? q.options[q.correct] : q.type === 'text' ? q.answers[0] : '');

module.exports = { cleanQuiz, cleanStoredQuiz, toPlayQuiz, isCorrect, readAnswer, score, correctText, str, IMAGE_ID };
