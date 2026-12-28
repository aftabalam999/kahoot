// Stops rude names from reaching the big screen. It is a simple word list, not a perfect filter:
// the teacher can still remove a player by clicking their name in the lobby.

// Matched anywhere inside the name, so only words that do not hide inside ordinary names go here
const ANYWHERE = [
  'fuck', 'shit', 'bitch', 'bastard', 'asshole', 'dickhead', 'pussy', 'slut', 'whore', 'nigger', 'nigga', 'faggot', 'retard', 'wanker', 'motherf', 'penis', 'vagina', 'porn',
  'chutiya', 'chutiye', 'chutia', 'chootiya', 'chootia', 'bhosdi', 'bhosad', 'madarchod', 'maderchod', 'behenchod', 'bhenchod', 'benchod', 'gandu', 'gaandu', 'harami', 'haramzad', 'kamina', 'kamine', 'lavde', 'lawde', 'laude', 'lodu', 'jhant',
];
// Matched only as a whole word, because they are short or sit inside real names and words
const WHOLE_WORD = ['ass', 'dick', 'cock', 'cum', 'sex', 'sexy', 'fag', 'hoe', 'tit', 'tits', 'boob', 'boobs', 'bsdk', 'lund', 'gand', 'gaand', 'randi', 'kutta', 'kutti', 'saala', 'suar'];

const LOOKALIKE = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i' };

function isRudeName(name) {
  const lower = String(name).toLowerCase().replace(/[013457@$!]/g, (c) => LOOKALIKE[c]);
  const squashed = lower.replace(/[^a-z]/g, '').replace(/(.)\1{2,}/g, '$1'); // "f.u.c.k" and "fuuuuck"
  if (ANYWHERE.some((w) => squashed.includes(w))) return true;
  const words = lower.split(/[^a-z]+/).filter(Boolean);
  return words.some((w) => WHOLE_WORD.includes(w));
}

module.exports = { isRudeName };
