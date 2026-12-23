// A change of width makes a CLI that draws inline print its last screen again.
// It clears what is on the screen first, but what the old width had there has
// partly gone into the scrollback by then, and is left as a second copy
// (terminal-dock.js has the measurements). Here the old copy is found, by its
// text, and its rows are taken out.
//
// The text is compared without its blanks and rules, since those are what a
// width changes. Only rows whose text is in what was printed again are dropped,
// with one exception: the CLI's own frame (its prompt box and status line) is
// drawn differently for each width, so where both copies run the same until
// their last few rows, those last rows go too. Text laid out anew (a table that
// became a list) does not match, and stays.
//
// Output that says the same thing over and over looks like a copy of itself. So
// the text is remembered before the width changes, and no row is taken out that
// would leave less of what it says than there was.

const LOOK_BACK = 1200; // rows of scrollback the old copy is looked for in
const LEAST_TEXT = 24; // less than this in common is chance, but for shortCopy
const FRAME_ROWS = 9;
const HEAD_ROWS = 10; // of a banner
const HEAD_SIGN = 6;

const BLANK = /[\s\u2500-\u257f]/;

// The text of rows [from, to) with where each character came from.
function textOf(buffer, from, to) {
  let text = '';
  const rowOf = [];
  const starts = new Map(); // a row to where its text starts
  for (let y = from; y < to; y += 1) {
    const line = buffer.getLine(y);
    if (!line) continue;
    starts.set(y, text.length);
    for (const ch of line.translateToString(true)) {
      if (BLANK.test(ch)) continue;
      for (let i = 0; i < ch.length; i += 1) rowOf.push(y);
      text += ch;
    }
  }
  return { text, rowOf, starts };
}

// For each place in `text`, how much of `head` it repeats (the Z function).
function repeats(head, text) {
  const all = `${head}\u0000${text}`;
  const z = new Int32Array(all.length);
  for (let i = 1, l = 0, r = 0; i < all.length; i += 1) {
    if (i < r) z[i] = Math.min(r - i, z[i - l]);
    while (i + z[i] < all.length && all.charCodeAt(z[i]) === all.charCodeAt(i + z[i])) z[i] += 1;
    if (i + z[i] > r) { l = i; r = i + z[i]; }
  }
  return z.subarray(head.length + 1);
}

// How often `text` says `part`, the times that overlap included.
function timesIn(part, text) {
  let times = 0;
  for (const same of repeats(part, text)) if (same >= part.length) times += 1;
  return times;
}

// Whether what `old` says from `at` to `ends` was printed twice: with its rows
// gone, from `at` on, it is still said as often as in `before`.
function saidTwice(old, fresh, before, at, ends) {
  const part = old.text.slice(at, ends);
  return !!part && timesIn(part, old.text.slice(0, at) + fresh.text) >= timesIn(part, before);
}

// Where in `old` the text of `fresh` from its row `skip` on begins, as a row of
// the old copy, given that it runs to the end of what is old; -1 where not.
function matchFrom(old, fresh, before, skip, start) {
  const begins = fresh.starts.get(skip);
  if (begins === undefined || fresh.text.length - begins < LEAST_TEXT) return -1;
  const head = fresh.text.slice(begins);
  const same = repeats(head, old.text);
  const freshEnd = fresh.rowOf[fresh.rowOf.length - 1];
  for (let at = 0; at < old.text.length; at += 1) {
    const length = same[at];
    if (length < LEAST_TEXT) continue;
    const oldEnds = at + length;
    const whole = oldEnds === old.text.length;
    const inFrame = !whole && start - old.rowOf[oldEnds] <= FRAME_ROWS
      && (length === head.length || freshEnd - fresh.rowOf[begins + length] < FRAME_ROWS);
    if (!whole && !inFrame) continue; // the first copy of a text that was said twice
    const row = old.starts.get(old.rowOf[at]) === at ? old.rowOf[at] : old.rowOf[at] + 1; // a row that begins with text of its own is kept
    if (old.starts.has(row) && saidTwice(old, fresh, before, old.starts.get(row), oldEnds)) return row;
  }
  return -1;
}

// A copy with less text than that: of a list of numbers, a few rows. Rows are
// compared whole.
function shortCopy(buffer, old, fresh, before, start) {
  const rowsOf = (from, to) => {
    const rows = [];
    for (let y = from; y < to; y += 1) {
      const line = buffer.getLine(y);
      const text = line ? line.translateToString(true).trimEnd() : '';
      if (text) rows.push({ y, text });
    }
    return rows;
  };
  const above = rowsOf(Math.max(0, start - (buffer.length - start)), start); // a copy is of a screen at most
  const below = rowsOf(start, buffer.length);
  for (let count = Math.min(above.length, below.length); count > 0; count -= 1) {
    const from = above.length - count;
    if (!above.slice(from).every(({ text }, i) => text === below[i].text)) continue;
    const row = above[from].y;
    if (saidTwice(old, fresh, before, old.starts.get(row), old.text.length)) return { from: row, to: start };
  }
  return null;
}

// The rows of the old copy, [from, to), where what was printed again begins at
// row `start`; null where there is none to be sure of. `before`: what the rows
// from `base` on said before the width changed. `again`: the screen is known to
// have been printed again, so a copy may be short.
//
// It may begin with rows drawn differently for each width (Claude Code's
// banner, while the session is short): then what follows them is matched, and
// the rows right above that are the old ones of the same thing where they begin
// with the same characters.
function staleRows(buffer, { start, base, before, again }) {
  const old = textOf(buffer, base, start);
  const fresh = textOf(buffer, start, buffer.length);
  return longCopy(old, fresh, before, start) || (again ? shortCopy(buffer, old, fresh, before, start) : null);
}

function longCopy(old, fresh, before, start) {
  if (old.text.length < LEAST_TEXT || fresh.text.length < LEAST_TEXT) return null;
  for (let skip = 0; skip <= HEAD_ROWS; skip += 1) {
    let from = matchFrom(old, fresh, before, start + skip, start);
    if (from === -1) continue;
    if (skip) {
      const sign = fresh.text.slice(0, HEAD_SIGN);
      for (let row = from - 1; row >= Math.max(0, from - 2 * HEAD_ROWS); row -= 1) {
        const at = old.starts.get(row);
        if (at !== undefined && old.text.startsWith(sign, at)) { from = row; break; }
      }
    }
    return from < start ? { from, to: start } : null;
  }
  return null;
}

// Takes rows out of the scrollback. The buffer tells its markers, so what is
// kept by one (a comment, a reference) stays with its row. Gives the rows, for
// putBack, or null.
function dropRows(terminal, { from, to }) {
  const buffer = terminal._core && terminal._core.buffer;
  if (!buffer || !buffer.lines || typeof buffer.lines.splice !== 'function') return null;
  const count = Math.min(to, buffer.ybase) - from;
  if (count <= 0) return null;
  const lines = Array.from({ length: count }, (_, i) => buffer.lines.get(from + i));
  buffer.lines.splice(from, count);
  buffer.ybase -= count;
  buffer.ydisp = Math.max(0, Math.min(buffer.ybase, buffer.ydisp - (buffer.ydisp >= from ? count : 0)));
  return lines;
}

// Has rows that were taken out in the scrollback again, above row `at`.
function putBack(terminal, at, lines, before) {
  const { buffer } = terminal._core;
  const first = before.base.line === at;
  buffer.lines.splice(at, 0, ...lines);
  buffer.ybase += lines.length;
  if (buffer.ydisp >= at) buffer.ydisp += lines.length;
  if (first) { before.base.dispose(); before.base = markRow(terminal, at); }
}

const markRow = (terminal, row) => {
  const { baseY, cursorY } = terminal.buffer.active;
  return terminal.registerMarker(row - baseY - cursorY);
};

// What the end of the scrollback and the screen say, taken before the width
// changes, for dropStale after it. null where nothing is to be looked for.
function remember(terminal) {
  const buffer = terminal.buffer.active;
  if (buffer.type !== 'normal') return null;
  let row = Math.max(0, buffer.baseY - LOOK_BACK);
  while (row > 0 && buffer.getLine(row).isWrapped) row -= 1; // a new width would take the mark of a wrapped one
  const base = markRow(terminal, row);
  return base ? { base, text: textOf(buffer, row, buffer.length).text } : null;
}

// Takes out the old copy of what is printed from row `start` on, and gives its
// rows, or null. `before` is from remember.
function dropStale(terminal, start, before, again = false) {
  const buffer = terminal.buffer.active;
  if (buffer.type !== 'normal' || !before || before.base.isDisposed) return null;
  const rows = staleRows(buffer, { start, base: before.base.line, before: before.text, again });
  const lines = rows && dropRows(terminal, rows);
  if (lines && before.base.isDisposed) before.base = markRow(terminal, rows.from) || before.base; // it began at the first of them
  return lines;
}

module.exports = { dropStale, putBack, remember };
