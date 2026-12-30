// The addresses behind the links a CLI marks (OSC 8), which the serialized copy
// of a terminal leaves out. Without them a link that the CLI broke over two
// rows is two halves of an address. They are read from the cells of the one
// terminal and put on the same cells of the other, so a row written over loses
// its link as any other does.
//
// Rows are counted from the top of the screen, back into the scrollback.

const { markedUri } = require('../marked-links');
const { printedCols } = require('../printed-widths');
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
//
// Claude Code marks all the rows of a link as one. Codex (0.180) marks each row
// by itself, and part of a row that it draws again once more, so what one mark
// covers is any part of the link. It goes on in the next row where the same
// address is marked with nothing else between, or in the same column (a table),
// and is not spelled out from its start again.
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
    // The runs of this address on a row, in order.
    const runsOn = (y) => {
      const runs = [];
      for (let x = 0; x < terminal.cols; x += 1) {
        const its = idAt(y, x);
        if (!its || (its !== id && (service.getLinkData(its) || {}).uri !== marked.uri)) continue;
        const run = runs[runs.length - 1];
        if (run && run.to === x) { run.to = x + 1; run.ids.add(its); }
        else runs.push({ ids: new Set([its]), row: y, from: x, to: x + 1 });
      }
      return runs;
    };
    const text = (y, from, to) => buffer.getLine(y).translateToString(false, from, to);
    const goesOn = (above, below) => [...below.ids].some((its) => above.ids.has(its))
      || (!/^https?:\/\//i.test(text(below.row, below.from, below.to))
        && (above.from === below.from
          || (/^[\s│]*$/.test(text(above.row, above.to)) && /^[\s│]*$/.test(text(below.row, 0, below.from)))));
    const here = runsOn(row).find((run) => run.from <= col && col < run.to);
    const cells = [here];
    for (let y = row - 1; y >= 0; y -= 1) {
      const above = runsOn(y).filter((run) => goesOn(run, cells[0]));
      if (!above.length) break;
      cells.unshift(...above);
    }
    for (let y = row + 1; y < buffer.length; y += 1) {
      const below = runsOn(y).filter((run) => goesOn(cells[cells.length - 1], run));
      if (!below.length) break;
      cells.push(...below);
    }
    return { uri: marked.uri, cells: cells.map(({ row: y, from, to }) => ({ row: y, from, to })) };
  }
  const known = { uriAt: (y, x) => markedUri(terminal, y, x), colsAt: (y) => printedCols(terminal, y) };
  for (const { entry, segments } of rendererWrappedTargetsAt(buffer, bufferLogicalLineStart(buffer, row), known)) {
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
