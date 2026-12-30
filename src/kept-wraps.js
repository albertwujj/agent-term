// A command that zsh shows over several rows, as the one line it is.
//
// zsh writes to the end of a row, has the terminal wrap by a space, goes back over it
// and clears the new row: "b \r\x1b[Ke". xterm takes a row that is cleared from its
// first cell for one that begins there (measured with zsh 5.9 and xterm 6.0), and the
// command would be a line for each row: an address in it is cut where the row ends,
// and a wider terminal leaves it broken. Such a row has nothing but the space, so that
// is what is cleared here, and it goes on from the one above.
function keepWraps(terminal) {
  terminal.parser.registerCsiHandler({ final: 'K' }, (params) => {
    const { active } = terminal.buffer;
    if (params[0] || active.cursorX) return false;
    const line = active.getLine(active.baseY + active.cursorY);
    // The space has the colour that the row would be cleared to.
    if (!line || !line.isWrapped || !line.getCell(0).isBgDefault() || line.translateToString(true).trim()) return false;
    const { buffer } = terminal._core;
    buffer.lines.get(buffer.ybase + buffer.y).replaceCells(0, line.length, buffer.getNullCell());
    return true;
  });
}

module.exports = { keepWraps };
