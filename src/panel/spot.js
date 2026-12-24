// A cell of the terminal, as the Chrome panel and the window tell it to each
// other. What a click means there (a file, a thread's reference, a line of a
// diff) is the window's to say: it has the same text (page.js), the folders and
// the viewers.
//
// The two buffers are the same rows of one output, but the panel has less of the
// scrollback, and it holds output back while its user reads. So a row is told
// from the end, with its text, and looked for upwards from there.

const FAR = 5000; // rows that may have come meanwhile

const textOf = (buffer, row) => {
  const line = buffer.getLine(row);
  return line ? line.translateToString(true).trimEnd() : null;
};

function spotAt(terminal, row, col) {
  const buffer = terminal.buffer.active;
  return { up: buffer.length - 1 - row, col, text: textOf(buffer, row) || '' };
}

// The buffer row of a spot, or null when its row is gone.
function rowOfSpot(terminal, spot) {
  const { up, col, text } = spot || {};
  if (![up, col].every((n) => Number.isInteger(n) && n >= 0) || typeof text !== 'string' || !text) return null;
  const buffer = terminal.buffer.active;
  const from = buffer.length - 1 - up;
  for (let row = from; row >= Math.max(0, from - FAR); row -= 1) {
    if (textOf(buffer, row) === text) return row;
  }
  return null;
}

module.exports = { spotAt, rowOfSpot };
