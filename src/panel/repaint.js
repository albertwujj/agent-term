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

// Where in `old` the text of `fresh` from its row `skip` on begins, as a row of
// the old copy, given that it runs to the end of what is old; -1 where not.
function matchFrom(old, fresh, skip, start) {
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
    const row = old.rowOf[at];
    return old.starts.get(row) === at ? row : row + 1; // a row that begins with text of its own is kept
  }
  return -1;
}

// A copy with less text than that: of a list of numbers, a few rows. What makes
// it one is that its rows were on the screen when the width changed, which is
// what a CLI prints again: `was` is the first row that was. Rows are compared
// whole, and where more than one number of them fits (a row said twice), the
// least is taken, since a row too many is better than one lost.
function shortCopy(buffer, was, start) {
  const rowsOf = (from, to) => {
    const rows = [];
    for (let y = from; y < to; y += 1) {
      const line = buffer.getLine(y);
      const text = line ? line.translateToString(true).trimEnd() : '';
      if (text) rows.push({ y, text });
    }
    return rows;
  };
  const old = rowsOf(was, start);
  const fresh = rowsOf(start, buffer.length);
  for (let count = 1; count <= Math.min(old.length, fresh.length); count += 1) {
    const from = old.length - count;
    if (old.slice(from).every(({ text }, i) => text === fresh[i].text)) return { from: old[from].y, to: start };
  }
  return null;
}

// The rows of the old copy, [from, to), where what was printed again begins at
// row `start`; null where there is none to be sure of. `was` is for shortCopy,
// and -1 where the CLI is not known to have printed its screen again.
//
// It may begin with rows drawn differently for each width (Claude Code's
// banner, while the session is short): then what follows them is matched, and
// the rows right above that are the old ones of the same thing where they begin
// with the same characters.
function staleRows(buffer, start, was = -1) {
  return longCopy(buffer, start) || (was === -1 ? null : shortCopy(buffer, was, start));
}

function longCopy(buffer, start) {
  const old = textOf(buffer, Math.max(0, start - LOOK_BACK), start);
  const fresh = textOf(buffer, start, buffer.length);
  if (old.text.length < LEAST_TEXT || fresh.text.length < LEAST_TEXT) return null;
  for (let skip = 0; skip <= HEAD_ROWS; skip += 1) {
    let from = matchFrom(old, fresh, start + skip, start);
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
// kept by one (a comment, a reference) stays with its row.
function dropRows(terminal, { from, to }) {
  const buffer = terminal._core && terminal._core.buffer;
  if (!buffer || !buffer.lines || typeof buffer.lines.splice !== 'function') return 0;
  const count = Math.min(to, buffer.ybase) - from;
  if (count <= 0) return 0;
  buffer.lines.splice(from, count);
  buffer.ybase -= count;
  buffer.ydisp = Math.max(0, Math.min(buffer.ybase, buffer.ydisp - (buffer.ydisp >= from ? count : 0)));
  return count;
}

function dropStale(terminal, start, was) {
  if (terminal.buffer.active.type !== 'normal') return 0;
  const rows = staleRows(terminal.buffer.active, start, was);
  return rows ? dropRows(terminal, rows) : 0;
}

module.exports = { dropStale, staleRows };
