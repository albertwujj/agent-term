// The addresses behind the links a CLI marks (OSC 8), which the serialized copy
// of a terminal leaves out. Without them a link that the CLI broke over two
// rows is two halves of an address. They are read from the cells of the one
// terminal and put on the same cells of the other, so a row written over loses
// its link as any other does.
//
// Rows are counted from the top of the screen, back into the scrollback.

const LONGEST = 4000; // characters in an address; a page has no longer one
const HAS_EXTENDED = 0x10000000; // xterm's flag on a cell whose link is still its own

const linesOf = (terminal) => terminal._core.buffer.lines;

function linksIn(terminal, scrollback) {
  const found = [];
  const service = terminal._core._oscLinkService;
  const lines = linesOf(terminal);
  const { baseY } = terminal.buffer.active;
  for (let y = Math.max(0, baseY - scrollback); y < lines.length; y += 1) {
    const marked = lines.get(y)._extendedAttrs;
    let run = null;
    for (const key of Object.keys(marked)) { // in the order of the columns
      const x = Number(key);
      const id = marked[x] && marked[x].urlId;
      if (!id || !(lines.get(y).getBg(x) & HAS_EXTENDED)) continue; // left by a cell written over
      if (run && run.id === id && run.to === x) { run.to = x + 1; continue; }
      const link = service.getLinkData(id);
      if (!link || link.uri.length > LONGEST) continue;
      run = { id, row: y - baseY, from: x, to: x + 1, uri: link.uri };
      found.push(run);
    }
  }
  return found;
}

function putLinks(terminal, links) {
  const service = terminal._core._oscLinkService;
  const lines = linesOf(terminal);
  const { baseY } = terminal.buffer.active;
  const ids = new Map(); // the same link on both of its rows
  for (const { id, row, from, to, uri } of links) {
    const y = baseY + row;
    const line = lines.get(y);
    if (!line) continue;
    if (!ids.has(id)) ids.set(id, service.registerLink({ id: `copied-${id}`, uri }));
    service.addLineToLink(ids.get(id), y);
    for (let x = from; x < Math.min(to, terminal.cols); x += 1) {
      const cell = line.loadCell(x, terminal.buffer.active.getNullCell());
      cell.extended = cell.extended.clone();
      cell.extended.urlId = ids.get(id);
      cell.updateExtended();
      line.setCell(x, cell);
    }
  }
}

module.exports = { linksIn, putLinks };
