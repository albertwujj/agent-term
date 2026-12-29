// A table as a CLI draws it, read the same at every width. Claude Code draws a grid
// where its cells fit in a few lines each,
//
//   ┌───────┬───────────────┐
//   │ Plant │ Where it grows│
//   ├───────┼───────────────┤
//   │ Fern  │ In the shade, │
//   │       │ near water    │
//   └───────┴───────────────┘
//
// and a list where they do not: "Plant: Fern", "Where it grows: In the shade, near
// water", and a line between two rows of the table. The list says all of it, so a row
// of a grid is read as it would stand there. Blanks and lines are left out of both.

const BLANKS = /[\s\u2500-\u257f]+/g;
const BORDER = /^[├└][─┼┴]*[┤┘]?$/;
const WIDE = /[\u1100-\uffff]/; // may be two columns, so how many a text has is not known
const FAR = 4000; // how far on the rest of a row may be: it is as long as its cells

// The line that begins at row y, over the rows the terminal wrapped it to. isCut: it
// goes on below `to`.
function lineAt(buffer, y, to) {
  let text = '';
  let end = y;
  do { text += buffer.getLine(end).translateToString(false); end += 1; } while (end < to && buffer.getLine(end) && buffer.getLine(end).isWrapped);
  const next = end === to ? buffer.getLine(to) : null;
  return { text: text.trim(), end, isCut: !!(next && next.isWrapped) };
}

const cellsOf = (line) => line.text.split('│').slice(1, line.isCut ? undefined : -1);
const said = (cell) => cell.replace(BLANKS, '');

// The grid that begins at row y, or goes on there below a line of it: its rows, the
// first of them its names unless those are further up. null where it is no grid.
function gridAt(buffer, y, to) {
  const top = lineAt(buffer, y, to);
  const hasNames = top.text[0] === '┌';
  if (top.isCut || !(hasNames ? /^┌[─┬]*┐$/ : BORDER).test(top.text)) return null;
  const widths = top.text.slice(1, -1).split(/[┬┼]/).map((line) => line.length);
  const isOwn = (cells, isCut) => (isCut ? cells.length <= widths.length : cells.length === widths.length)
    && cells.every((cell, i) => cell.length === widths[i] || WIDE.test(cell) || (isCut && i === cells.length - 1 && cell.length < widths[i]));
  const rows = [];
  let row = null;
  let at = top.end;
  let isDone = top.text[0] === '└';
  let isOver = false;
  while (at < to && !isDone && !isOver) {
    const line = lineAt(buffer, at, to);
    if (line.text[0] === '│') {
      // What it went on in below `to` may have been printed over since.
      line.isCut = line.isCut || (line.end === to && line.text.split('│').length < widths.length + 2);
      const cells = cellsOf(line);
      isOver = !isOwn(cells, line.isCut); // of the same table, printed for another width
      if (isOver) break;
      row = row || { from: at, cells: Array(widths.length).fill('') };
      cells.forEach((cell, i) => { row.cells[i] += said(cell); });
      row.end = line.end;
    } else if (BORDER.test(line.text)) {
      if (row) rows.push(row);
      row = null;
      isDone = line.text[0] === '└';
    } else isOver = true;
    if (!isOver) at = line.end;
  }
  const isOpen = !isDone && !isOver;
  if (row && !isOpen) rows.push(row);
  return { end: at, hasNames, rows, row: isOpen ? row : null, isOpen };
}

// What is between two lines of a grid from row y on, by cell, and where it ends; null
// where it is not of a grid.
function cellsAt(buffer, y, to) {
  let cells = null;
  let at = y;
  while (at < to) {
    const line = lineAt(buffer, at, to);
    if (line.text[0] !== '│') break;
    const parts = cellsOf(line);
    cells = cells || Array(parts.length).fill('');
    if (line.isCut || parts.length < 2 || parts.length !== cells.length) return null;
    parts.forEach((cell, i) => { cells[i] += said(cell); });
    at = line.end;
  }
  return cells && { cells, end: at };
}

// The rest of a row of a table, that the CLI's print for another width began with: it
// is right below that row, which has the end of each of its cells. Gives where the rest
// ends, or null.
function restAt(buffer, y, to, above) {
  const rest = cellsAt(buffer, y, to);
  return rest && rest.cells.length === above.cells.length && rest.cells.every((cell, i) => above.cells[i].endsWith(cell)) ? rest.end : null;
}

// The row of a table that a list says from row y on: its names, and its cells.
function listRowAt(buffer, y, to) {
  const names = [];
  const cells = [];
  const indentOf = (row) => buffer.getLine(row).translateToString(true).search(/\S/);
  const indent = indentOf(y);
  for (let at = y; at < to;) {
    const line = lineAt(buffer, at, to);
    if (!said(line.text)) break; // blank, or the next line of the list
    const colon = indentOf(at) === indent ? line.text.indexOf(':') : -1;
    if (colon >= 0) names.push(said(line.text.slice(0, colon)));
    if (colon >= 0) cells.push(said(line.text.slice(colon + 1)));
    else if (cells.length) cells[cells.length - 1] += said(line.text);
    at = line.end;
  }
  return { names, cells };
}

// The same for the last row of a list above row y, where the CLI's print began inside a
// grid. A blank row or a line may be left between them.
function listRowAbove(buffer, y, from) {
  const isText = (row) => row >= from && (buffer.getLine(row).isWrapped || !!said(buffer.getLine(row).translateToString(true)));
  let end = y;
  while (end > from && !isText(end - 1)) end -= 1;
  let at = end;
  while (isText(at - 1)) at -= 1;
  return at < end && !buffer.getLine(at).isWrapped ? listRowAt(buffer, at, end) : null;
}

const isListLine = (text) => /^\s+─+$/.test(text);

const namedCells = (names, cells) => cells.map((cell, i) => `${names[i]}:${cell}`);

// The tables in rows [from, to): what each row of one says, in `texts` by the first of
// the rows it is drawn on, { end, text }. `names` are those of each table, and `open` the
// cells, as far as they are there, of a row that goes on below `to`. `tops`: where a grid with
// names begins, by the first row below them.
//
// known: { names, text } of another copy, for a grid whose names are above `from`.
function drawnTables(buffer, from, to, known = null) {
  const texts = new Map();
  const names = [];
  const tops = new Map();
  let open = null;
  let last = null; // the table right above, that ended without its last line
  for (let y = from; y < to; y += 1) {
    const line = buffer.getLine(y);
    if (!line || line.isWrapped) continue;
    const start = line.translateToString(true).trimEnd();
    if (isListLine(start) && y + 1 < to) names.push(listRowAt(buffer, y + 1, to).names);
    if (/^\s*│/.test(start)) {
      const above = listRowAbove(buffer, y, from);
      const rest = above && restAt(buffer, y, to, above);
      if (rest) texts.set(y, { end: rest, text: '' });
      const head = rest ? null : cellsAt(buffer, y, to); // or the names, without the line above them
      if (!rest && !head) continue;
      last = rest ? { end: rest, names: above.names } : { from: y, end: head.end, names: head.cells };
      y = last.end - 1;
    }
    if (!/^\s*[┌├]/.test(start)) continue;
    const grid = gridAt(buffer, y, to);
    if (!grid) continue;
    const { rows, row, isOpen } = grid;
    let own = null;
    if (grid.hasNames) {
      const head = rows.shift() || row;
      if (!head || (!rows.length && !isOpen)) { y = grid.end - 1; continue; } // nothing but names
      own = head.cells;
      texts.set(head.from, { end: head.end, text: '' }); // each row says them
      names.push(own);
      if (rows.length) tops.set(rows[0].from, y);
      if (!rows.length && (head === row || !row)) open = { from: head.from, cells: own };
      else if (row) open = { from: row.from, cells: namedCells(own, row.cells) };
    } else {
      const [first] = rows;
      const above = last && last.end === y ? last : listRowAbove(buffer, y, from);
      const isLast = above && first && above.names.length === first.cells.length;
      const isHead = isLast && above.from !== undefined;
      own = (isLast && !isHead && above.names)
        || (first && known && known.names.find((one) => one.length === first.cells.length && known.text.includes(namedCells(one, first.cells).join(''))))
        || (isHead && above.names);
      if (isHead && own && own.join() === above.names.join()) {
        texts.set(above.from, { end: y, text: '' });
        tops.set(first.from, above.from);
        names.push(own);
      }
      if (own && row) open = { from: row.from, cells: namedCells(own, row.cells) };
    }
    last = null;
    let next = grid.end;
    if (own) {
      for (const { from: at, end, cells } of rows) texts.set(at, { end, text: namedCells(own, cells).join('') });
      if (row) texts.set(row.from, { end: row.end, text: '' });
      let at = next; // the whole table may be there, and the rest of its last row below it
      while (at < to && !isOpen && !lineAt(buffer, at, to).text) at += 1;
      const rest = !isOpen && rows.length && at < to ? restAt(buffer, at, to, rows[rows.length - 1]) : null;
      if (rest) texts.set(at, { end: rest, text: '' });
      next = rest || next;
      last = { end: next, names: own };
    }
    y = next - 1;
  }
  return { texts, names, tops, open };
}

// Whether `text` says from `at` on what is there of an open row, each cell to be
// longer there.
function saysOpen(text, at, { cells }) {
  let from = at;
  for (const [i, cell] of cells.entries()) {
    const place = i ? text.slice(from, at + FAR).indexOf(cell) : (text.startsWith(cell, at) ? 0 : -1);
    if (place < 0) return false;
    from += place + cell.length;
  }
  return true;
}

// Where the first row of the list ends that begins at `row`, or null where there is a row
// of it above.
function firstOfList(buffer, row, to) {
  if (row && isListLine(buffer.getLine(row - 1).translateToString(true).trimEnd())) return null;
  let y = row;
  while (y < to && said(buffer.getLine(y).translateToString(true))) y += 1;
  return y < to && isListLine(buffer.getLine(y).translateToString(true).trimEnd()) ? y : null;
}

const isInGrid = (line) => /^\s*[┌│├└]/.test(line.translateToString(true));

module.exports = { drawnTables, firstOfList, isInGrid, saysOpen };
