// Where a passage of the output is, said so that it can be found again in
// another terminal that has the same output, at another width: a comment that
// waits goes along when the terminal moves to the Chrome panel or back.
//
// Rows are of no use there, and neither are line breaks, which a CLI puts in for
// each width by itself. So a passage is its text without blanks and rules, with
// a little of what is around it to tell it from the same words said elsewhere.

const NOT_TEXT = /[\s\u2500-\u257f]/g;
const AROUND = 80;
const MOST_MATCHES = 1000;

const textIn = (value) => String(value || '').replace(NOT_TEXT, '');

// All the text of a buffer, and where each row's begins in it.
function readBuffer(buffer) {
  const starts = [];
  const rows = [];
  let length = 0;
  for (let y = 0; y < buffer.length; y += 1) {
    starts.push(length);
    const line = buffer.getLine(y);
    const text = line ? textIn(line.translateToString(true)) : '';
    rows.push(text);
    length += text.length;
  }
  return { text: rows.join(''), starts };
}

// The last row that begins at or before `at`: an empty one begins where the
// next does, and so is not it.
function rowOf({ starts }, at) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (starts[middle] <= at) low = middle; else high = middle - 1;
  }
  return low;
}

// The cells of the character at `at`: { row, from, to }.
function cellsOf(terminal, read, at) {
  const row = rowOf(read, at);
  const line = terminal.buffer.active.getLine(row);
  let left = at - read.starts[row];
  for (let x = 0; x < terminal.cols; x += 1) {
    const cell = line.getCell(x);
    const length = cell ? textIn(cell.getChars()).length : 0;
    if (length && left < length) return { row, from: x, to: x + Math.max(1, cell.getWidth()) };
    left -= length;
  }
  return null;
}

function matchesOf(words, text) {
  const found = [];
  for (let at = text.indexOf(words); at !== -1 && found.length < MOST_MATCHES; at = text.indexOf(words, at + 1)) found.push(at);
  return found;
}

// The passage `text` at buffer row `row`, or null for one of blanks.
function describePassage(terminal, { text, row }, read = readBuffer(terminal.buffer.active)) {
  const words = textIn(text);
  if (!words) return null;
  const found = matchesOf(words, read.text);
  let at = -1;
  let far = Infinity;
  for (const one of found) {
    const off = Math.abs(rowOf(read, one) - row);
    if (off < far) { far = off; at = one; }
  }
  if (at === -1) return { words, before: '', after: '', later: 0 };
  return {
    words,
    before: read.text.slice(Math.max(0, at - AROUND), at),
    after: read.text.slice(at + words.length, at + words.length + AROUND),
    later: found.length - 1 - found.indexOf(at), // how often it is said again below
  };
}

function alike(a, b, fromEnd) {
  const most = Math.min(a.length, b.length);
  let same = 0;
  while (same < most && (fromEnd ? a[a.length - 1 - same] === b[b.length - 1 - same] : a[same] === b[same])) same += 1;
  return same;
}

// The described passage in this terminal, as { start, end } of { row, column },
// the end exclusive; null where it is not.
function findPassage(terminal, place, read = readBuffer(terminal.buffer.active)) {
  if (!place || !place.words) return null;
  const { words, before = '', after = '', later = 0 } = place;
  const found = matchesOf(words, read.text);
  let best = null;
  found.forEach((at, index) => {
    const around = alike(before, read.text.slice(Math.max(0, at - AROUND), at), true)
      + alike(after, read.text.slice(at + words.length, at + words.length + AROUND), false);
    const off = Math.abs(found.length - 1 - index - later);
    if (!best || around > best.around || (around === best.around && off < best.off)) best = { at, around, off };
  });
  if (!best) return null;
  const first = cellsOf(terminal, read, best.at);
  const last = cellsOf(terminal, read, best.at + words.length - 1);
  return first && last ? { start: { row: first.row, column: first.from }, end: { row: last.row, column: last.to } } : null;
}

module.exports = { describePassage, findPassage, readBuffer };
