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
// their last few rows, those last rows go too. So do a few rows between two parts
// that match: a CLI cuts a tool's output to a few rows of each width, and says how
// much it left out. Text laid out anew (a table that became a list) does not
// match, and stays.
//
// What is printed again may begin inside a row of the old copy. That row is kept
// up to there: a word left in both would be where the next search, for the next
// change of width, stops matching.
//
// Output that says the same thing over and over looks like a copy of itself. So
// the text is remembered before the width changes, and no row is taken out that
// would leave less of what it says than there was.

const LOOK_BACK = 1200; // rows of scrollback the old copy is looked for in
const LEAST_TEXT = 24; // less than this in common is chance, but for shortCopy
const LEAST_ABOVE = 120; // the same where nothing below bears it out
const FRAME_ROWS = 9;
const CUT_ROWS = 10; // a tool's command and output, as far as they are shown
const HEAD_ROWS = 10; // of a banner
const HEAD_SIGN = 6;
// Output that says one thing over and over has a place to weigh at every step.
// After this many characters read for it, some 20 ms, it is left as it is.
const MOST_WORK = 2e7;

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

// Tells whether `length` characters of `old` from `at` on were printed twice: with
// the rows from there on gone, they are still said as often as in `before`, the
// times that overlap included. They are the first ones of `head`, which `fresh`
// ends with, and `same` is repeats(head, old.text), so how often a text says them
// is read off one pass over it.
function weigh(old, fresh, head, before, same, work) {
  let counts = null;
  const timesIn = (z) => { // by length
    const times = new Int32Array(head.length + 1);
    for (const length of z) times[length] += 1;
    for (let length = head.length - 1; length >= 0; length -= 1) times[length] += times[length + 1];
    return times;
  };
  return (at, length) => {
    counts = counts || { before: timesIn(repeats(head, before)), fresh: timesIn(repeats(head, fresh.text)), goesOn: repeats(fresh.text, head) };
    let more = counts.before[length] - counts.fresh[length];
    if (more <= 0) return true;
    work.left -= at;
    if (work.left < 0) return false;
    for (let from = at - 1; from >= 0; from -= 1) {
      const own = at - from; // the rest would be read on in what was printed again
      if (own >= length ? same[from] >= length : same[from] >= own && counts.goesOn[own] >= length - own) more -= 1;
      if (!more) return true;
    }
    return false;
  };
}

// Tells whether two copies that are the same up to `oldEnds` and `freshEnds` are
// so to the end of what is old, but for the CLI's frame.
function runsOut(old, fresh, oldEnds, freshEnds, start) {
  if (oldEnds === old.text.length) return true;
  const last = fresh.rowOf[fresh.rowOf.length - 1];
  return start - old.rowOf[oldEnds] <= FRAME_ROWS
    && (freshEnds === fresh.text.length || last - fresh.rowOf[freshEnds] < FRAME_ROWS);
}

// Tells whether the old copy ends inside the block it parts in at `oldEnds`, since
// the screen began there. The text from `at` on up to there was printed twice, and
// is all there is to go by, so it is to be more, and no less than the rest.
function endsInside(old, at, oldEnds, start) {
  const first = old.rowOf[oldEnds];
  if (start - first > CUT_ROWS || oldEnds - at < Math.max(LEAST_ABOVE, old.text.length - oldEnds)) return false;
  for (let row = first; row < start; row += 1) {
    const next = row + 1 < start ? old.starts.get(row + 1) : old.text.length;
    if (old.starts.get(row) === next) return false; // a blank row: another block is below it
  }
  return true;
}

// Tells whether two copies that are the same from `at` on and part at `oldEnds`
// and `freshEnds` are so again from a row close below, and so on to the end of
// what is old.
function goesOnBelow(old, fresh, before, at, oldEnds, freshEnds, start, work) {
  // Where the next rows start, down to the first one below a blank row: what is
  // cut for a width is one block, and another is not to go with it.
  const rowsFrom = ({ text, rowOf, starts }, at) => {
    const places = [];
    const first = rowOf[at];
    for (let row = first; row <= first + CUT_ROWS; row += 1) {
      const place = starts.get(row);
      if (place === undefined || place >= text.length) break;
      if (place < at || place === starts.get(row + 1)) continue; // it began above, or is blank
      places.push(place);
      if (row > first && place === starts.get(row - 1)) break;
    }
    return places;
  };
  while (work.left > 0) {
    if (runsOut(old, fresh, oldEnds, freshEnds, start)) return true;
    if (freshEnds >= fresh.text.length) return false;
    let next = null;
    const [olds, news] = [rowsFrom(old, oldEnds), rowsFrom(fresh, freshEnds)];
    for (let sum = 0; !next && sum < olds.length + news.length - 1; sum += 1) { // the closest first
      for (let i = Math.max(0, sum - news.length + 1); !next && i <= Math.min(sum, olds.length - 1); i += 1) {
        const [from, to] = [olds[i], news[sum - i]];
        let length = 0;
        while (from + length < old.text.length && old.text[from + length] === fresh.text[to + length]) length += 1;
        work.left -= length + 1;
        if (length >= LEAST_TEXT || (length && from + length === old.text.length)) next = { from, to, length };
      }
    }
    if (!next) return endsInside(old, at, oldEnds, start);
    const { from, to, length } = next;
    const head = fresh.text.slice(to);
    work.left -= old.text.length + before.length;
    if (!weigh(old, fresh, head, before, repeats(head, old.text), work)(from, length)) return false;
    [oldEnds, freshEnds] = [from + length, to + length];
  }
  return false;
}

// Where in `old` the text of `fresh` from its row `skip` on begins, given that it
// runs to the end of what is old: the first row that is the old copy's alone, and
// how much of the row above it is kept, where it begins inside that one. null
// where it is not there.
//
// parted: it may differ for a few rows at a time, each time after text that was
// printed twice.
function matchFrom(old, fresh, before, skip, start, work, parted) {
  const begins = fresh.starts.get(skip);
  if (begins === undefined || fresh.text.length - begins < LEAST_TEXT) return null;
  const head = fresh.text.slice(begins);
  if (!old.text.includes(head.slice(0, LEAST_TEXT))) return null;
  const same = repeats(head, old.text);
  const saidTwice = weigh(old, fresh, head, before, same, work);
  for (let at = 0; at < old.text.length; at += 1) {
    const length = same[at];
    if (length < LEAST_TEXT) continue;
    // Where it does not go on, it is the first copy of a text that was said twice.
    const goesOn = runsOut(old, fresh, at + length, begins + length, start)
      || (parted && goesOnBelow(old, fresh, before, at, at + length, begins + length, start, work));
    if (!goesOn || !saidTwice(at, length)) continue;
    const row = old.rowOf[at];
    const own = at - old.starts.get(row);
    return own ? { from: row + 1, keep: own } : { from: row, keep: 0 };
  }
  return null;
}

// A copy with less text than that: of a list of numbers, a few rows. Rows are
// compared whole. What is printed again may begin inside a block that is cut for
// each width, and so be the same from the next one on.
function shortCopy(buffer, old, fresh, before, start, work) {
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
  const opens = (rows, i) => i === 0 || rows[i].y > rows[i - 1].y + 1; // below a blank row
  const next = below.findIndex((row, i) => i > 0 && opens(below, i));
  for (const skip of next > 0 && next <= CUT_ROWS ? [0, next] : [0]) {
    const head = fresh.text.slice(fresh.starts.get(below[skip] && below[skip].y));
    const saidTwice = weigh(old, fresh, head, before, repeats(head, old.text), work);
    for (let count = Math.min(above.length, below.length - skip); count > 0; count -= 1) {
      const from = above.length - count;
      if (skip && !opens(above, from)) continue;
      if (!above.slice(from).every(({ text }, i) => text === below[skip + i].text)) continue;
      const row = above[from].y;
      const at = old.starts.get(row);
      if (at < old.text.length && saidTwice(at, old.text.length - at)) return { from: row, to: start, keep: 0 };
    }
  }
  return null;
}

// The rows of the old copy, [from, to), and with `keep` how much text the row
// above them keeps, where what was printed again begins at row `start`; null
// where there is none to be sure of. `before`: what the rows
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
  const work = { left: MOST_WORK };
  return longCopy(old, fresh, before, start, work, again)
    || (again ? shortCopy(buffer, old, fresh, before, start, work) : null);
}

function longCopy(old, fresh, before, start, work, again) {
  if (old.text.length < LEAST_TEXT || fresh.text.length < LEAST_TEXT) return null;
  // The copy with the most of it counts: from a later row on, a line that is like
  // one further up is found too.
  for (let skip = 0; skip <= HEAD_ROWS && work.left > 0; skip += 1) {
    let parted = false;
    let match = matchFrom(old, fresh, before, start + skip, start, work, false);
    if (!match && again) {
      parted = true;
      match = matchFrom(old, fresh, before, start + skip, start, work, true);
    }
    if (!match) continue;
    let { from, keep } = match;
    if (skip && !parted) {
      const sign = fresh.text.slice(0, HEAD_SIGN);
      for (let row = from - 1; row >= Math.max(0, from - 2 * HEAD_ROWS); row -= 1) {
        const at = old.starts.get(row);
        if (at !== undefined && old.text.startsWith(sign, at)) { from = row; keep = 0; break; }
      }
    }
    return from < start || keep ? { from, to: start, keep } : null;
  }
  return null;
}

// Leaves a row its first `keep` characters, blanks not counted. Gives it with
// what it was, for putBack.
function cutRow(terminal, row, keep) {
  const { buffer } = terminal._core;
  const line = buffer.lines.get(row);
  const cells = terminal.buffer.active.getLine(row);
  const was = line.clone();
  let kept = 0;
  let x = 0;
  for (; x < cells.length; x += 1) {
    const text = [...cells.getCell(x).getChars()].filter((ch) => !BLANK.test(ch)).join('');
    if (text && kept >= keep) break;
    kept += text.length;
  }
  line.replaceCells(x, line.length, buffer.getNullCell());
  return { line, was };
}

// xterm's scrollbar keeps a height and a place of its own, and hears of a scroll
// and a resize only. Where it is not told, the wheel moves the bar alone until it
// is down to the rows there are.
function tellScrollbar(terminal) {
  const viewport = terminal._core._viewport; // none before the terminal is on a page
  if (viewport) viewport._sync();
}

// Takes rows out of the scrollback, and the end of the row above them. The buffer
// tells its markers, so what is kept by one (a comment, a reference) stays with
// its row. Gives what it took, for putBack, or null.
function dropRows(terminal, { from, to, keep }) {
  const buffer = terminal._core && terminal._core.buffer;
  if (!buffer || !buffer.lines || typeof buffer.lines.splice !== 'function') return null;
  const count = Math.min(to, buffer.ybase) - from;
  if (count < 0 || (!count && !keep)) return null;
  const cut = keep ? cutRow(terminal, from - 1, keep) : null;
  const lines = Array.from({ length: count }, (_, i) => buffer.lines.get(from + i));
  if (count) buffer.lines.splice(from, count);
  buffer.ybase -= count;
  if (buffer.ydisp > from) buffer.ydisp = Math.max(from, buffer.ydisp - count); // what is read stays where it is
  buffer.ydisp = Math.max(0, Math.min(buffer.ybase, buffer.ydisp));
  tellScrollbar(terminal);
  return { lines, cut };
}

// Has what was taken out in the scrollback again, above row `at`. drops: what
// dropStale gave, the last one first.
function putBack(terminal, at, drops, before) {
  const { buffer } = terminal._core;
  const first = before.base.line === at;
  const lines = drops.flatMap((drop) => drop.lines);
  for (const { cut } of drops) if (cut) cut.line.copyFrom(cut.was);
  buffer.lines.splice(at, 0, ...lines);
  buffer.ybase += lines.length;
  if (buffer.ydisp >= at) buffer.ydisp += lines.length;
  tellScrollbar(terminal);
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

// Takes out the old copy of what is printed from row `start` on, and gives it,
// for putBack, or null. `before` is from remember. found(): there is one, and it
// goes now.
function dropStale(terminal, start, before, again = false, found = () => {}) {
  const buffer = terminal.buffer.active;
  if (buffer.type !== 'normal' || !before || before.base.isDisposed) return null;
  const rows = staleRows(buffer, { start, base: before.base.line, before: before.text, again });
  if (rows) found();
  const drop = rows && dropRows(terminal, rows);
  if (drop && before.base.isDisposed) before.base = markRow(terminal, rows.from) || before.base; // it began at the first of them
  return drop;
}

module.exports = { dropStale, putBack, remember };
