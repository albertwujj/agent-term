// Windows: after a change of size ConPTY prints its screen again, over the
// terminal's. It has no scrollback, so its first row stays the first, and rows
// go off the top only where the text no longer fits. xterm fills a screen that
// has room (a wider one joins the rows a line was wrapped over, a taller one has
// more) with rows from its scrollback, and what ConPTY prints would then be
// over those: they would be gone. So xterm's screen is put where ConPTY's is.
//
// A CLI that draws inline prints a whole screen of its own after that, with what
// xterm has brought down in it. With one of those running nothing is done here
// (`applies`), or it would be there twice.

const width = (line, cols, next) => {
  // A wide character that did not fit went to the next row, and left a cell.
  if (next && !line.hasContent(cols - 1) && line.getWidth(cols - 1) === 1 && next.getWidth(0) === 2) return cols - 1;
  return next ? cols : line.getTrimmedLength();
};
const goesOn = (lines, row) => row + 1 < lines.length && lines.get(row + 1).isWrapped;

// The screen's first row, as a place in its line, which a new width lays out on
// other rows: a mark on the line's first row, and how many cells are above.
function markTop(buffer) {
  const { lines, ybase } = buffer;
  const cols = lines.get(ybase).length;
  let row = ybase;
  while (row > 0 && lines.get(row).isWrapped) row -= 1;
  let cells = 0;
  for (let y = row; y < ybase; y += 1) cells += width(lines.get(y), cols, lines.get(y + 1));
  return { mark: buffer.addMarker(row), cells, cursor: cursorLine(buffer), atEnd: buffer.ydisp === ybase };
}

// The line the cursor is on, a shell's prompt: how many rows it has, and how many
// cells up to its end or the cursor.
function cursorLine({ lines, ybase, y, x }) {
  const cols = lines.get(ybase + y).length;
  let from = ybase + y;
  while (from > 0 && lines.get(from).isWrapped) from -= 1;
  let to = ybase + y;
  while (goesOn(lines, to)) to += 1;
  const before = (to - from) * cols;
  return { rows: to - from + 1, cells: before + Math.max(lines.get(to).getTrimmedLength(), to === ybase + y ? Math.min(x, cols) : 0) };
}

// The row that place is on now. Where it is inside a row, the line is parted
// there, as ConPTY has it: what is above is no longer on its screen.
function rowOfTop(buffer, cols, { mark, cells }) {
  const { lines } = buffer;
  let row = mark.line;
  let left = cells;
  while (left > 0) {
    const next = goesOn(lines, row) ? lines.get(row + 1) : null;
    const wide = width(lines.get(row), cols, next);
    if (left < wide) break;
    left -= wide;
    row += 1;
    if (!next) break;
  }
  if (left <= 0) return row;
  let end = row;
  while (goesOn(lines, end)) end += 1;
  const cursor = buffer.ybase + buffer.y;
  if (cursor >= row && cursor <= end) return row; // xterm leaves the cursor's line to the program

  const blank = buffer.getNullCell();
  const parted = [];
  let into = null;
  let at = 0;
  for (let y = row; y <= end; y += 1) {
    const line = lines.get(y);
    const wide = width(line, cols, y < end ? lines.get(y + 1) : null);
    for (let from = y === row ? left : 0; from < wide;) {
      if (!into || at >= cols || (at === cols - 1 && line.getWidth(from) === 2)) {
        into = buffer.getBlankLine(blank, parted.length > 0);
        parted.push(into);
        at = 0;
      }
      const count = Math.max(1, line.getWidth(from));
      into.copyCellsFrom(line, from, at, count, false);
      from += count;
      at += count;
    }
  }
  const more = parted.length - (end - row);
  lines.get(row).replaceCells(left, cols, blank);
  if (more > 0) {
    lines.splice(end + 1, 0, ...parted.slice(-more));
    if (cursor > end) buffer.y += more; // off the screen, perhaps, until it is placed
  }
  for (let i = 0; i < end - row; i += 1) lines.set(row + 1 + i, parted[i]);
  return row + 1;
}

function placeTop(buffer, cols, rows, top) {
  const { lines } = buffer;
  if (top.mark.isDisposed) return; // its line has left the scrollback
  const first = rowOfTop(buffer, cols, top);
  let cursor = buffer.ybase + buffer.y;
  let last = lines.length - 1;
  while (last > cursor && !lines.get(last).getTrimmedLength()) last -= 1;
  // xterm leaves the cursor's line on the rows it had, for the program to print
  // again. ConPTY lays it out for the new width, and goes by the rows that takes.
  const { rows: had, cells } = top.cursor;
  const more = Math.max(1, Math.ceil(cells / cols)) - had;
  let base = Math.max(first, last + more - rows + 1);
  while (lines.length > base + rows) lines.pop();
  while (lines.length < base + rows) {
    if (lines.isFull) { base -= 1; cursor -= 1; } // the scrollback's first row goes
    lines.push(buffer.getBlankLine(buffer.getNullCell()));
  }
  buffer.ybase = base;
  buffer.y = Math.max(0, Math.min(rows - 1, cursor - base));
  buffer.ydisp = top.atEnd ? base : Math.min(buffer.ydisp, base);
}

// Works on xterm's own buffers, where a change of size is made before anyone is
// told of it.
function keepConptyScreen(terminal, applies = () => true) {
  const buffers = terminal._core && terminal._core.buffers;
  if (!buffers || typeof buffers.resize !== 'function') return;
  const resize = buffers.resize.bind(buffers);
  buffers.resize = (cols, rows) => {
    const buffer = buffers.normal;
    const top = buffers.active === buffer && buffer.lines.length && applies() ? markTop(buffer) : null;
    resize(cols, rows);
    if (!top) return;
    try { placeTop(buffer, cols, rows, top); } finally { top.mark.dispose(); }
  };
}

module.exports = { keepConptyScreen };
