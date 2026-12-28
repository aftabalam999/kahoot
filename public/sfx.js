// Short sounds for the big screen, made in the browser so there are no sound files to load.
// Browsers only allow sound after the teacher has clicked something, which starting a game always does.
const Sfx = (() => {
  let ctx = null;
  let on = localStorage.getItem('quizrush.sound') !== 'off';

  function tone(freq, start, length, type = 'sine', volume = 0.15) {
    if (!on) return;
    try {
      ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state === 'suspended') ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.value = freq;
      const t0 = ctx.currentTime + start;
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(volume, t0 + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + length);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + length + 0.05);
    } catch {} // no sound is never a reason to break the game
  }
  const notes = (list, step, length, type) => list.forEach((f, i) => tone(f, i * step, length, type));

  return {
    isOn: () => on,
    set(value) {
      on = value;
      localStorage.setItem('quizrush.sound', on ? 'on' : 'off');
    },
    count: () => tone(440, 0, 0.18, 'square', 0.08), // each of 3, 2, 1
    go: () => tone(880, 0, 0.35, 'square', 0.1), // the question opens
    tick: () => tone(660, 0, 0.06, 'square', 0.05), // the last five seconds
    reveal: () => notes([523, 659, 784], 0.11, 0.3, 'triangle'), // the answer is shown
    fanfare: () => notes([523, 659, 784, 1047, 784, 1047], 0.14, 0.4, 'triangle'), // final results
  };
})();
