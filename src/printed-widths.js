// The width a row was printed for. A CLI breaks what it says into rows as wide as
// the terminal, and in the scrollback they stay as they are when that width changes:
// back from the Chrome panel, beside a document, in a window made larger. Where such
// a row had no room left (broken-address.js) is told by the width it was printed for.
//
// It is noted when the width changes, for each line of text there is by then, and kept
// by xterm's own line, the first one where the text wraps. That goes with its text when
// rows are laid out anew, taken out or put back (repaint.js).

const widths = new WeakMap(); // xterm's line to the columns there were

// The width has just been changed from `cols`. What is above the cursor was printed for
// that one, or for an older one that it has already; the rest is still being written.
function widthChanged(terminal, cols) {
  const { lines, ybase, y } = terminal._core.buffers.normal;
  for (let row = Math.min(ybase + y, lines.length) - 1; row >= 0; row -= 1) {
    const line = lines.get(row);
    if (!line.isWrapped && !widths.has(line)) widths.set(line, cols);
  }
}

// A row that is printed again is of the width there is. A CLI prints its screen from
// the first row, or goes down to a row by a line feed, as to a new one: xterm uses the
// line of the oldest row for that when the scrollback is full.
function watchWidths(terminal) {
  const core = terminal._core;
  terminal.parser.registerCsiHandler({ final: 'H' }, (params) => {
    if ((params[0] || 1) === 1 && (params[1] || 1) === 1) {
      const { lines, ybase } = core.buffer;
      for (let row = ybase; row < lines.length; row += 1) widths.delete(lines.get(row));
    }
    return false; // the terminal's own to carry out
  });
  terminal.onLineFeed(() => { widths.delete(core.buffer.lines.get(core.buffer.ybase + core.buffer.y)); });
}

// The width the line that begins at `row` was printed for, or null: the terminal's.
function printedCols(terminal, row) {
  const cols = widths.get(terminal._core.buffer.lines.get(row));
  return cols && cols !== terminal.cols ? cols : null;
}

// A copy of one of xterm's lines, of the same width.
function cloneLine(line) {
  const copy = line.clone();
  if (widths.has(line)) widths.set(copy, widths.get(line));
  return copy;
}

// For the copy of a terminal, as its links are (panel/links.js): runs of rows of one
// width, counted from the top of the screen.
function widthsIn(terminal, scrollback) {
  const { lines, ybase } = terminal._core.buffer;
  const runs = [];
  for (let y = Math.max(0, ybase - scrollback); y < lines.length; y += 1) {
    const line = lines.get(y);
    const cols = widths.get(line);
    const run = runs[runs.length - 1];
    if (run && run.to === y - ybase && (line.isWrapped || run.cols === cols)) run.to += 1;
    else if (cols && !line.isWrapped) runs.push({ from: y - ybase, to: y - ybase + 1, cols });
  }
  return runs;
}

function putWidths(terminal, runs) {
  const { lines, ybase } = terminal._core.buffer;
  for (const { from, to, cols } of runs) {
    for (let y = Math.max(0, ybase + from); y < Math.min(lines.length, ybase + to); y += 1) widths.set(lines.get(y), cols);
  }
}

module.exports = { cloneLine, printedCols, putWidths, watchWidths, widthChanged, widthsIn };
