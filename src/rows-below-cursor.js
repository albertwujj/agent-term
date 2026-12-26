// A CLI that draws inline keeps the cursor in its prompt box, with rows of the box
// below it. For a new height xterm takes every row below the cursor for a blank
// one: a lower terminal loses those rows, where another one's first rows would go
// off the top, and a higher one gets blank rows there, where another's would come
// down from the scrollback. The CLI prints its screen again for a terminal like
// the others, so as many rows were lost, or there twice. So where there is text
// below the cursor, xterm is told that the cursor is where that text ends.

// How far that is: the row after the last one with text, as a program that has
// printed its rows leaves it.
function rowsBelow({ lines, ybase, y }, rows) {
  let last = Math.min(lines.length, ybase + rows) - 1;
  while (last > ybase + y && !lines.get(last).getTrimmedLength()) last -= 1;
  return last > ybase + y ? Math.min(last + 1 - ybase, rows - 1) - y : 0;
}

// Works on xterm's own buffers, where a change of size is made before anyone is
// told of it.
function keepRowsBelowCursor(terminal) {
  const buffers = terminal._core && terminal._core.buffers;
  if (!buffers || typeof buffers.resize !== 'function') return;
  const resize = buffers.resize.bind(buffers);
  buffers.resize = (cols, rows) => {
    const buffer = buffers.normal;
    const below = buffers.active === buffer && buffer.lines.length && buffer._rows !== rows ? rowsBelow(buffer, buffer._rows) : 0;
    if (below) {
      buffer.y += below;
      resize(buffer._cols, rows); // the height alone: the width goes by the line the cursor is on
      buffer.y = Math.max(0, buffer.y - below);
    }
    resize(cols, rows);
  };
}

module.exports = { keepRowsBelowCursor };
