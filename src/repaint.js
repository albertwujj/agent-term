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
// that match, where one of the copies has the … of a cut: a CLI cuts a tool's
// output to a few rows of each width, and says how much it left out. And so does a
// prompt box in the middle, drawn for the old width after the screen was printed
// for the new one. Rows that only the new copy has are no matter. Text laid out
// anew (a table that became a list) does not match, and stays.
//
// What is printed again may begin inside a row of the old copy. That row is kept
// up to there: a word left in both would be where the next search, for the next
// change of width, stops matching.
//
// Output that says the same thing over and over looks like a copy of itself. So
// the text is remembered before the width changes, and no row is taken out that
// would leave less of what it says than there was.
//
// What takes the old copy's place is broken into rows by the CLI, and stays so. The
// rows of a wider terminal are kept for this, and put back where they were once it
// has that width again (keepRows, restoreRows): a look at a document would
// otherwise leave what was said before it narrow for good. Only the scrollback is
// touched, and only where it says the same: what is newer, and the screen, are the
// CLI's.

const LOOK_BACK = 1200; // rows of scrollback the old copy is looked for in
const LEAST_TEXT = 24; // less than this in common is chance, but for shortCopy
const LEAST_ABOVE = 120; // the same where nothing below bears it out
const FRAME_ROWS = 9;
const CUT_ROWS = 10; // a tool's command and output, as far as they are shown, before the terminal wraps them
const HEAD_ROWS = 10; // of a banner
const HEAD_SIGN = 6;
const LEAST_COLS = 20; // of a terminal that rows are kept through
// Output that says one thing over and over has a place to weigh at every step.
// After this many characters read for it, some 20 ms, it is left as it is.
const MOST_WORK = 2e7;

const BLANK = /[\s\u2500-\u257f]/;
const CUT = '\u2026';
const RULE = /^\u2500+$/;

// The text of rows [from, to) with where each character came from, and which rows
// the terminal wrapped from the one above.
function textOf(buffer, from, to) {
  let text = '';
  const rowOf = [];
  const starts = new Map(); // a row to where its text starts
  const wrapped = new Set();
  const rules = new Set(); // what a CLI has above its prompt, and below it
  for (let y = from; y < to; y += 1) {
    const line = buffer.getLine(y);
    if (!line) continue;
    starts.set(y, text.length);
    if (line.isWrapped) wrapped.add(y);
    const said = line.translateToString(true);
    if (RULE.test(said)) rules.add(y);
    for (const ch of said) {
      if (BLANK.test(ch)) continue;
      for (let i = 0; i < ch.length; i += 1) rowOf.push(y);
      text += ch;
    }
  }
  return { text, rowOf, starts, wrapped, rules };
}

// The first row that is more than CUT_ROWS below `row`. A wide row of a tool's
// output is several here once the terminal is narrow, and counts as one.
function beyondCut({ wrapped }, row) {
  let at = row + 1;
  for (let count = 0; count < CUT_ROWS || wrapped.has(at); at += 1) if (!wrapped.has(at)) count += 1;
  return at;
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

// The CLI's prompt box: a rule is right above.
const isFrame = ({ rowOf, rules }, at) => rules.has(rowOf[at] - 1);

// Tells whether two copies that are the same up to `oldEnds` and `freshEnds` are
// so to the end of what is old, but for the CLI's frame, and the row above that says
// what it is at. Where the new copy has a prompt box and the old one has none there,
// its rows are text, which the new one happens to have a line of near its end.
function runsOut(old, fresh, oldEnds, freshEnds, start) {
  if (oldEnds === old.text.length) return true;
  const first = old.rowOf[oldEnds];
  if (start - first > FRAME_ROWS) return false;
  if (isFrame(old, oldEnds)) return true;
  if (fresh.rules.size && ![...old.rules].some((row) => row >= first)) return false;
  return freshEnds === fresh.text.length || fresh.rowOf[fresh.rowOf.length - 1] - fresh.rowOf[freshEnds] < FRAME_ROWS;
}

// Tells whether the old copy ends inside the block it parts in at `oldEnds`, since
// the screen began there. The text from `at` on up to there was printed twice, and
// is all there is to go by, so it is to be more, and no less than the rest.
function endsInside(old, fresh, at, oldEnds, freshEnds, start) {
  const first = old.rowOf[oldEnds];
  if (start >= beyondCut(old, first) || oldEnds - at < Math.max(LEAST_ABOVE, old.text.length - oldEnds)) return false;
  for (let row = first; row < start; row += 1) {
    const next = row + 1 < start ? old.starts.get(row + 1) : old.text.length;
    if (old.starts.get(row) === next) return false; // a blank row: another block is below it
  }
  const below = fresh.starts.get(beyondCut(fresh, fresh.rowOf[freshEnds]));
  return `${old.text.slice(old.starts.get(first))}${fresh.text.slice(fresh.starts.get(fresh.rowOf[freshEnds]), below)}`.includes(CUT);
}

// Where the new copy has more than the old one, which goes on without a row of its
// own in between: all of it is in the new one, however far down. ConPTY prints the
// screen over rows that are in no other place then, before the CLI prints them all.
function furtherDown(old, fresh, oldEnds, freshEnds, work) {
  if (work.left <= 0) return null;
  const rest = old.text.slice(oldEnds);
  work.left -= rest.length + fresh.text.length - freshEnds;
  const same = repeats(rest, fresh.text.slice(freshEnds));
  const length = same.reduce((most, one) => Math.max(most, one), 0); // a log has less of it in many places
  if (!length || (length < LEAST_TEXT && length < rest.length)) return null;
  return { from: oldEnds, to: freshEnds + same.indexOf(length), length };
}

// The same below a prompt box that the old copy has at `oldEnds`: one drawn for the
// old width while the screen was already printed for the new one.
function pastFrame(old, fresh, oldEnds, freshEnds, start, work) {
  if (!isFrame(old, oldEnds)) return null;
  const first = old.rowOf[oldEnds];
  for (let row = first + 1; row < Math.min(start, first + FRAME_ROWS); row += 1) {
    const next = old.starts.get(row) < old.text.length && furtherDown(old, fresh, old.starts.get(row), freshEnds, work);
    if (next) return next;
  }
  return null;
}

// Where the next rows start from `at` on, down to the first one below a blank row:
// what is cut for a width is one block, and another is not to go with it.
function rowsFrom(copy, at) {
  const { text, rowOf, starts } = copy;
  const places = [];
  const first = rowOf[at];
  for (let row = first, end = beyondCut(copy, first); row < end; row += 1) {
    const place = starts.get(row);
    if (place === undefined || place >= text.length) break;
    if (place < at || place === starts.get(row + 1)) continue; // it began above, or is blank
    places.push(place);
    if (row > first && place === starts.get(row - 1)) break;
  }
  return places;
}

// Whether a cut is in what is between two places, counting the row above, which says
// what the rows below it were left out of.
const isCut = (copy, from, to) => copy.text.slice(copy.starts.get(copy.rowOf[from - 1]), to).includes(CUT);

// Tells whether two copies that are the same from `at` on and part at `oldEnds`
// and `freshEnds` are so again from a row close below, and so on to the end of
// what is old.
function goesOnBelow(old, fresh, before, at, oldEnds, freshEnds, start, work) {
  // And the rows of the block just read: a few of another width that were left
  // below it in the old copy have its last ones once more.
  const rowsBack = ({ text, rowOf, starts }, at) => {
    const places = [];
    const last = rowOf[at - 1];
    for (let row = last; row > last - CUT_ROWS; row -= 1) {
      const place = starts.get(row);
      if (place === undefined || place === starts.get(row + 1)) break; // blank
      places.push(place);
    }
    return places;
  };
  while (work.left > 0) {
    if (runsOut(old, fresh, oldEnds, freshEnds, start)) return true;
    if (freshEnds >= fresh.text.length) return false;
    let next = null;
    const news = [
      ...rowsFrom(fresh, freshEnds).map((to, far) => ({ to, far })),
      ...rowsBack(fresh, freshEnds).map((to, far) => ({ to, far: far + 1 })),
    ];
    const pairs = rowsFrom(old, oldEnds).flatMap((from, i) => news.map(({ to, far }) => ({ from, to, far: i + far })));
    for (const { from, to } of pairs.sort((a, b) => a.far - b.far)) { // the closest first
      let length = 0;
      while (from + length < old.text.length && old.text[from + length] === fresh.text[to + length]) length += 1;
      work.left -= length + 1;
      if (length < LEAST_TEXT && (!length || from + length < old.text.length)) continue;
      if (!isCut(old, oldEnds, from) && !isCut(fresh, freshEnds, to)) continue;
      next = { from, to, length };
      break;
    }
    next = next || furtherDown(old, fresh, oldEnds, freshEnds, work) || pastFrame(old, fresh, oldEnds, freshEnds, start, work);
    if (!next && endsInside(old, fresh, at, oldEnds, freshEnds, start)) return true;
    // Or further up: ConPTY's print began at a later row than the CLI's after it,
    // and what is left of it is below the old copy, saying the same lines again.
    next = next || furtherDown(old, fresh, oldEnds, 0, work);
    if (!next) return false;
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
// how much of the row above it is kept, where it begins inside that one, and how
// much text it is. null where it is not there.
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
    return { ...(own ? { from: row + 1, keep: own } : { from: row, keep: 0 }), much: old.text.length - at };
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
      if (at < old.text.length && saidTwice(at, old.text.length - at)) return { from: row, to: start, keep: 0, isTop: !skip };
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
  const rows = longCopy(old, fresh, before, start, work, again)
    || (again ? shortCopy(buffer, old, fresh, before, start, work) : null);
  if (!rows || rows.keep || !rows.isTop) return rows;
  // The blank rows it begins with are there twice as well.
  const isBlank = (row) => !buffer.getLine(row).translateToString(true).trim();
  let { from } = rows;
  for (let row = start; row < fresh.rowOf[0] && isBlank(row) && from > base && isBlank(from - 1); row += 1) from -= 1;
  return { ...rows, from };
}

function longCopy(old, fresh, before, start, work, again) {
  if (old.text.length < LEAST_TEXT || fresh.text.length < LEAST_TEXT) return null;
  // The copy with the most of it counts: from a later row on, a line that is like
  // one further up is found too. One with little text may be chance, where the old
  // copy ends with words that the new one begins with, and so ends no search.
  const tries = Array.from({ length: HEAD_ROWS + 1 }, (_, skip) => (again ? [[skip, false], [skip, true]] : [[skip, false]])).flat();
  let best = null;
  for (const [skip, parted] of tries) {
    if (work.left <= 0 || (best && best.much >= LEAST_ABOVE)) break;
    const match = matchFrom(old, fresh, before, start + skip, start, work, parted);
    if (match && (!best || match.much > best.much)) best = { ...match, skip, parted };
  }
  if (!best) return null;
  const { skip, parted } = best;
  let { from, keep } = best;
  const isTop = fresh.starts.get(start + skip) === 0;
  const sign = fresh.text.slice(0, HEAD_SIGN);
  // A log has rows that begin alike all over; a banner is there once.
  const isBanner = () => [...new Set(fresh.starts.values())].filter((at) => fresh.text.startsWith(sign, at)).length === 1;
  if (skip && !parted && isBanner()) {
    for (let row = from - 1; row >= Math.max(0, from - 2 * HEAD_ROWS); row -= 1) {
      const at = old.starts.get(row);
      if (at !== undefined && old.text.startsWith(sign, at)) { from = row; keep = 0; break; }
    }
  }
  return from < start || keep ? { from, to: start, keep, isTop } : null;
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
  return { from, lines, cut };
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

// Where what is looked at begins.
function firstRow(buffer) {
  let row = Math.max(0, buffer.baseY - LOOK_BACK);
  while (row > 0 && buffer.getLine(row).isWrapped) row -= 1; // a new width would take the mark of a wrapped one
  return row;
}

// What the end of the scrollback and the screen say, taken before the width
// changes, for dropStale after it. null where nothing is to be looked for.
function remember(terminal) {
  const buffer = terminal.buffer.active;
  if (buffer.type !== 'normal') return null;
  const row = firstRow(buffer);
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

// The rows there are at this width, down to the CLI's frame, for restoreRows. null
// where there are none to keep.
function keepRows(terminal) {
  const buffer = terminal.buffer.active;
  const own = terminal._core && terminal._core.buffer;
  if (buffer.type !== 'normal' || !own || !own.lines) return null;
  const first = firstRow(buffer);
  const said = textOf(buffer, first, buffer.length);
  if (said.text.length < LEAST_TEXT) return null;
  const last = said.rowOf[said.rowOf.length - 1];
  const rule = [...said.rules].filter((row) => last - row < FRAME_ROWS).slice(-2)[0];
  const base = markRow(terminal, first);
  if (!base) return null;
  const lines = [];
  for (let row = first; row < (rule === undefined ? last + 1 : rule); row += 1) lines.push(own.lines.get(row).clone());
  return { cols: terminal.cols, base, lines };
}

const sameFrom = (one, i, other, j) => {
  let length = 0;
  while (i + length < one.text.length && j + length < other.text.length && one.text[i + length] === other.text[j + length]) length += 1;
  return length;
};

// Where two layouts of one text go on being the same past a part that was cut to a few
// rows of each width: a place in each, or null. Or past words that only the kept rows
// have still (completeRow), less than a row of them.
function pastCut(was, now, i, j, cols) {
  const pairs = rowsFrom(was, i).flatMap((from, a) => rowsFrom(now, j).map((to, b) => ({ from, to, far: a + b })));
  for (const { from, to } of pairs.sort((a, b) => a.far - b.far)) {
    const length = sameFrom(was, from, now, to);
    if (!length || (length < LEAST_TEXT && from + length < was.text.length && to + length < now.text.length)) continue;
    if (isCut(was, i, from) || isCut(now, j, to)) return [from, to];
  }
  for (let from = i + 1; from < Math.min(i + cols, was.text.length); from += 1) {
    if (sameFrom(was, from, now, j) >= 2 * LEAST_TEXT) return [from, j];
  }
  return null;
}

// Where they begin to be the same: at once, or below a banner, which is drawn anew for
// each width.
function pastBanner(was, now) {
  if (sameFrom(was, 0, now, 0) >= LEAST_TEXT) return [0, 0];
  const heads = ({ starts, text }) => [...new Set(starts.values())].slice(0, HEAD_ROWS).filter((at) => at < text.length);
  for (const from of heads(was)) {
    for (const to of heads(now)) if (sameFrom(was, from, now, to) >= LEAST_ABOVE) return [from, to];
  }
  return null;
}

// Which kept rows, [from, to), stand for which of the scrollback's, `now`, that begin at
// the same row: { from, to, nowFrom, nowTo }, with `keep` how much text the last one
// keeps where the screen begins inside it. `parts` are the stretches that are the
// same. null where there are none. `whole`: no row of `now` goes on below its end, and
// `toScreen`: that is where the screen begins.
function rowsToRestore(was, now, { cols, whole, toScreen }) {
  const begins = pastBanner(was, now);
  if (!begins) return null;
  let [i, j] = begins;
  const parts = [];
  for (;;) {
    const length = sameFrom(was, i, now, j);
    parts.push({ i, j, length });
    [i, j] = [i + length, j + length];
    const next = i < was.text.length && j < now.text.length && pastCut(was, now, i, j, cols);
    if (!next) break;
    [i, j] = next;
  }
  // Both have a row that begins there, or nothing more: what is below is let be.
  const beginsAt = (copy, at) => (at === copy.text.length ? copy === was || whole
    : copy.starts.get(copy.rowOf[at]) === at && !copy.wrapped.has(copy.rowOf[at]));
  const range = { from: was.rowOf[begins[0]], nowFrom: now.rowOf[begins[1]], parts };
  const upTo = (a, b) => ({ ...range, to: was.rowOf[a - 1] + 1, nowTo: now.rowOf[b - 1] + 1, keep: 0 });
  if (whole && toScreen && j === now.text.length) {
    const row = was.rowOf[i - 1];
    return { ...upTo(i, j), keep: was.rowOf[i] === row ? i - was.starts.get(row) : 0 };
  }
  for (const part of parts.reverse()) {
    for (let length = part.length; length > 0; length -= 1) {
      if (beginsAt(was, part.i + length) && beginsAt(now, part.j + length)) return upTo(part.i + length, part.j + length);
    }
  }
  return null;
}

// Puts the kept rows in the place of those that say the same in the scrollback, for a
// terminal that has their width again. The CLI prints its screen again after that, and
// finds its old copy as it was (dropStale). found(): there are some, and they change
// now. Gives the first row that did, `at`, and for completeRow the last one, `cut` where
// the screen began inside it, or null.
function restoreRows(terminal, { cols, base, lines }, found = () => {}) {
  const { active } = terminal.buffer;
  const { buffer } = terminal._core;
  if (active.type !== 'normal' || base.isDisposed || cols !== terminal.cols || !lines.length) return null;
  const first = base.line;
  const end = Math.min(active.baseY, first + lines.length * Math.ceil(cols / LEAST_COLS));
  const was = textOf({ getLine: (y) => lines[y] }, 0, lines.length);
  const now = textOf({ getLine: (y) => active.getLine(first + y) }, 0, end - first);
  const ends = { cols, whole: !active.getLine(end).isWrapped, toScreen: end === active.baseY };
  const rows = now.text.length ? rowsToRestore(was, now, ends) : null;
  if (!rows) return null;
  let { from, nowFrom } = rows;
  const { to, nowTo, keep, parts } = rows;
  // What is as it was stays, and so do the marks on it.
  const isSame = () => {
    const [a, b] = [lines[from], active.getLine(first + nowFrom)];
    return a.isWrapped === b.isWrapped && a.translateToString(true) === b.translateToString(true);
  };
  while (from < to && nowFrom < nowTo && isSame()) { from += 1; nowFrom += 1; }
  const [count, before] = [to - from, nowTo - nowFrom];
  if (!count || count > before) return null; // rows of a wider terminal are fewer
  found();
  // The row that is read stays the first one in sight, by its text.
  const read = buffer.ydisp - first;
  const isRead = read > nowFrom && read < nowTo;
  const place = now.starts.get(read);
  const part = isRead && parts.find(({ j, length }) => place >= j && place < j + length);
  buffer.lines.splice(first + nowFrom, before, ...lines.slice(from, to));
  const cut = keep ? cutRow(terminal, first + nowFrom + count - 1, keep) : null;
  buffer.ybase -= before - count;
  if (read >= nowTo) buffer.ydisp -= before - count;
  else if (isRead) buffer.ydisp = first + nowFrom + (part ? Math.max(0, was.rowOf[part.i + place - part.j] - from) : 0);
  buffer.ydisp = Math.max(0, Math.min(buffer.ybase, buffer.ydisp));
  tellScrollbar(terminal);
  return { at: first + nowFrom, cut, below: was.text.slice(was.starts.get(to)).slice(0, LEAST_TEXT) };
}

// A CLI prints its screen from the start of a row of the new width. The words between
// the narrower screen's start and that are nowhere then: the last row that was put back
// has them. Tells whether what is printed from row `start` on goes on right below it,
// and that row is whole again.
function completeRow(terminal, start, { cut, below }, found = () => {}) {
  const buffer = terminal.buffer.active;
  if (!below || !textOf(buffer, start, buffer.length).text.startsWith(below)) return false;
  found();
  cut.line.copyFrom(cut.was);
  return true;
}

module.exports = { completeRow, dropStale, keepRows, markRow, putBack, remember, restoreRows };
