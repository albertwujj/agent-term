// What is picked out in a terminal: its range, the word under a cell, and the
// passage a comment on it goes out with. For the window's terminal and the
// Chrome panel's, which both let a selection run over rows xterm does not show
// itself (terminal-dock.js, chrome-panel/surface.js), so it reads the buffer
// alone.

const { bufferLogicalLineStart, readBufferLogicalLine } = require('./viewer-history');

// xterm's selection as { start, end } of { row, column }, the end exclusive.
function normalizeTerminalSelectionRange(range) {
  if (!range || !range.start || !range.end) return null;
  const start = {
    row: Number.isFinite(range.start.y) ? range.start.y : 0,
    column: Number.isFinite(range.start.x) ? range.start.x : 0,
  };
  const end = {
    row: Number.isFinite(range.end.y) ? range.end.y : start.row,
    column: Number.isFinite(range.end.x) ? range.end.x : start.column,
  };
  if (end.row < start.row || (end.row === start.row && end.column < start.column)) {
    return { start: end, end: start };
  }
  return { start, end };
}

function getSelectionEndRow(range) {
  if (!range) return null;
  return range.end.column === 0 && range.end.row > range.start.row
    ? range.end.row - 1
    : range.end.row;
}

function getSelectionEndColumn(range, cols) {
  if (!range) return 0;
  if (range.end.column === 0 && range.end.row > range.start.row) {
    return cols;
  }
  return range.end.column;
}

function getLogicalLineOffset(buffer, logicalStart, bufferRow, col) {
  let offset = 0;
  for (let row = logicalStart; row < bufferRow; row++) {
    const line = buffer.getLine(row);
    if (!line) break;
    offset += line.translateToString().length;
  }
  return offset + Math.max(0, col);
}

function logicalLines(buffer, startLogicalRow, endLogicalRow) {
  const lines = [];
  let row = startLogicalRow;
  while (row <= endLogicalRow && row < buffer.length) {
    const logical = readBufferLogicalLine(buffer, row);
    const endRow = logical ? logical.endRow : row;
    lines.push({ row, endRow, text: (logical ? logical.text : '').replace(/\s+$/g, '') });
    row = Math.max(row + 1, endRow + 1);
  }
  return lines;
}

// What a comment on the selection is about (terminal-annotations.js), or null.
function selectionCommentContext(terminal) {
  if (!terminal.hasSelection()) return null;
  const selectedText = terminal.getSelection();
  const range = normalizeTerminalSelectionRange(terminal.getSelectionPosition());
  return selectedText && range ? passageCommentContext(terminal, selectedText, range) : null;
}

// The same for a passage that is not selected.
function passageCommentContext(terminal, selectedText, range) {
  const buffer = terminal.buffer.active;
  const selectedEndRow = getSelectionEndRow(range);
  const startLogicalRow = bufferLogicalLineStart(buffer, range.start.row);
  const endLogicalRow = bufferLogicalLineStart(buffer, selectedEndRow);
  return {
    kind: 'selection',
    selectedText,
    selection: {
      start: {
        row: startLogicalRow,
        column: getLogicalLineOffset(buffer, startLogicalRow, range.start.row, range.start.column),
      },
      end: {
        row: endLogicalRow,
        column: getLogicalLineOffset(buffer, endLogicalRow, selectedEndRow, getSelectionEndColumn(range, terminal.cols)),
      },
    },
    contextLines: logicalLines(buffer, startLogicalRow, endLogicalRow),
    targetRow: startLogicalRow,
    // Visual (wrapped-row) buffer coords, unlike `selection` above which is
    // logical: the cell-exact highlight needs what was on screen.
    visualRange: range,
  };
}

// From one cell to another, both included, whichever comes first.
function selectTerminalRange(terminal, start, end) {
  if (!start || !end) return;
  let rangeStart = start;
  let rangeEnd = end;
  if (
    rangeEnd.bufferRow < rangeStart.bufferRow ||
    (rangeEnd.bufferRow === rangeStart.bufferRow && rangeEnd.col < rangeStart.col)
  ) {
    rangeStart = end;
    rangeEnd = start;
  }

  const length = Math.max(
    1,
    (rangeEnd.bufferRow - rangeStart.bufferRow) * terminal.cols + (rangeEnd.col - rangeStart.col) + 1,
  );
  terminal.select(rangeStart.col, rangeStart.bufferRow, length);
}

// The word under a cell, as cells of its row: what is between two blanks.
function wordCellsAt(terminal, bufferRow, col) {
  const line = terminal.buffer.active.getLine(bufferRow);
  if (!line) return null;
  const blank = (x) => { const cell = line.getCell(x); return !cell || !cell.getChars().trim(); };
  if (blank(col)) return null;
  let start = col;
  let end = col;
  while (start > 0 && !blank(start - 1)) start -= 1;
  while (end < terminal.cols - 1 && !blank(end + 1)) end += 1;
  return { start, end };
}
module.exports = {
  normalizeTerminalSelectionRange,
  getSelectionEndRow,
  getSelectionEndColumn,
  getLogicalLineOffset,
  selectionCommentContext,
  passageCommentContext,
  selectTerminalRange,
  wordCellsAt,
};
