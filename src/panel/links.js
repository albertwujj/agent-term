// The addresses behind the links a CLI marks (OSC 8), which the serialized copy
// of a terminal leaves out. Without them a link that the CLI broke over two
// rows is two halves of an address. They are read from the cells of the one
// terminal and put on the same cells of the other, so a row written over loses
// its link as any other does.
//
// Rows are counted from the top of the screen, back into the scrollback.

const { markedUri } = require('../marked-links');
const { logicalCells } = require('../terminal-word-snap');
const { bufferLogicalLineStart, rendererWrappedTargetsAt } = require('../viewer-history');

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

// The web link at a cell of the buffer, { uri, cells: [{ row, from, to }] }, or
// null: one the CLI marked, on every row it runs over, or an address in the
// text, whole or broken over rows by the terminal or the CLI.
const ADDRESS = /https?:\/\/[^\s<>"'`]+[^\s<>"'`.,;:!?)\]}]/gi;
function linkAt(terminal, row, col) {
  const buffer = terminal.buffer.active;
  const service = terminal._core._oscLinkService;
  const lines = linesOf(terminal);
  const idAt = (y, x) => {
    const line = lines.get(y);
    if (!line || !(line.getBg(x) & HAS_EXTENDED)) return 0;
    const marked = line._extendedAttrs[x];
    return (marked && marked.urlId) || 0;
  };
  const id = idAt(row, col);
  const marked = id && service.getLinkData(id);
  if (marked) {
    if (!/^https?:\/\//i.test(marked.uri)) return null;
    const cells = [];
    const collect = (y) => {
      const before = cells.length;
      for (let x = 0; x < terminal.cols; x += 1) {
        if (idAt(y, x) !== id) continue;
        const run = cells[cells.length - 1];
        if (run && run.row === y && run.to === x) run.to = x + 1;
        else cells.push({ row: y, from: x, to: x + 1 });
      }
      return cells.length > before;
    };
    let first = row;
    while (first > 0 && collect(first - 1)) first -= 1;
    cells.length = 0;
    for (let y = first; y < buffer.length && collect(y); y += 1);
    return { uri: marked.uri, cells };
  }
  for (const { entry, segments } of rendererWrappedTargetsAt(buffer, bufferLogicalLineStart(buffer, row), (y, x) => markedUri(terminal, y, x))) {
    if (entry.kind !== 'url' || !/^https?:/i.test(entry.key)) continue;
    const cells = segments.map(({ row: y, start, end }) => {
      const units = logicalCells(buffer, y).cells.filter((unit) => unit.row === y);
      return { row: y, from: units[start].col, to: units[end - 1].col + units[end - 1].width };
    });
    if (cells.some((run) => run.row === row && run.from <= col && col < run.to)) return { uri: entry.key, cells };
  }
  const { text, cells: units } = logicalCells(buffer, row);
  for (const match of text.matchAll(ADDRESS)) {
    const under = units.slice(match.index, match.index + match[0].length);
    if (!under.some((unit) => unit.row === row && unit.col <= col && col < unit.col + unit.width)) continue;
    const cells = [];
    for (const unit of under) {
      const run = cells[cells.length - 1];
      if (run && run.row === unit.row) run.to = unit.col + unit.width;
      else cells.push({ row: unit.row, from: unit.col, to: unit.col + unit.width });
    }
    return { uri: match[0], cells };
  }
  return null;
}

module.exports = { linksIn, linkAt, putLinks };
