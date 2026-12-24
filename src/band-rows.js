// The height a band at the top keeps clear of the terminal, instead of covering
// the rows there. A banner covers them, since what is newest is at the bottom;
// but the strip that starts a CLI (launcher-band.js) and the band of a launch
// line left at the prompt (resume-hint.js) are up while the shell may still be
// empty, and the prompt is then in those very rows.
//
// It is --at-launcher-height on the body, which the terminal and what goes below
// the bands add to their offset. One band may take the place of another: the
// height is that of the tallest, and onChange's listener fits the terminal only
// when it is another.

const kept = new Map(); // whose → px
let height = 0;
let listener = null;

function keepRows(whose, px) {
  if (px) kept.set(whose, px); else kept.delete(whose);
  const next = Math.max(0, ...kept.values());
  if (next === height) return;
  height = next;
  if (height) document.body.style.setProperty('--at-launcher-height', `${height}px`);
  else document.body.style.removeProperty('--at-launcher-height');
  if (listener) listener();
}

module.exports = { keepRows, onChange: (fn) => { listener = fn; } };
