// The address of the link a CLI marked (OSC 8) at a cell of the buffer, or null.
// xterm's public cell carries the link's number, and not what it is of.
function markedUri(terminal, row, col) {
  try {
    const cell = terminal.buffer.active.getLine(row).getCell(col);
    return terminal._core._oscLinkService.getLinkData(cell.extended.urlId).uri || null;
  } catch { return null; }
}

module.exports = { markedUri };
