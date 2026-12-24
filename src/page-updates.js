// The line an agent prints once it has changed a web page the user may have
// open, a review it commented on say:
//
//   Page updated: https://…
//
// It says what happened and AgentTerm does the rest: the Chrome panel loads the
// tab that has the page again (chrome-panel/panel.js). It is a line of its own,
// so a page that is only mentioned, or the line quoted in a sentence, is none.
// The agent learns of it from the user's own guide (docs/chrome-panel.md).

const { linkAt } = require('./panel/links');

const SAID_RE = /^\s*(?:[⏺●•*-]\s+)?Page updated:\s*/i;
const REST_RE = /^[\s.]*$/;
// In the stream the words may have cursor moves between them, so one is enough
// to have the rows read.
const HINT_RE = /updated:/i;
const HINT_TAIL = 'updated:'.length - 1;

// Whether output may hold such a line, over the pieces it comes in.
function createHint() {
  let tail = '';
  return (data) => {
    const text = tail + data;
    tail = text.slice(-HINT_TAIL);
    return HINT_RE.test(text);
  };
}

// The column at which a row's text has run for `length` characters.
function columnAt(line, length) {
  let read = 0;
  let col = 0;
  while (col < line.length && read < length) {
    const cell = line.getCell(col);
    read += cell.getChars().length || (cell.getWidth() ? 1 : 0);
    col += Math.max(1, cell.getWidth());
  }
  return col;
}

// The lines in the buffer from row `start` on, as { key, row }, the key being
// the page's address.
function updatedPagesIn(terminal, start = 0) {
  const buffer = terminal.buffer.active;
  const found = [];
  for (let row = start; row < buffer.length; row += 1) {
    const line = buffer.getLine(row);
    if (!line || line.isWrapped) continue;
    const text = line.translateToString(true);
    const said = SAID_RE.exec(text);
    if (!said) continue;
    // An address that does not fit beside the words is on the row below.
    let at = { row, col: columnAt(line, said[0].length) };
    if (said[0].length >= text.length) {
      const below = buffer.getLine(row + 1);
      const indent = below ? below.translateToString(true).search(/\S/) : -1;
      if (indent < 0) continue;
      at = { row: row + 1, col: indent };
    }
    const link = linkAt(terminal, at.row, at.col);
    if (!link || link.cells[0].row !== at.row || link.cells[0].from !== at.col) continue;
    const end = link.cells[link.cells.length - 1];
    if (!REST_RE.test(buffer.getLine(end.row).translateToString(true, end.to))) continue;
    found.push({ key: link.uri, row });
  }
  return found;
}

module.exports = { createHint, updatedPagesIn };
