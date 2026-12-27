// The pointer and the keyboard over the panel's text: links, what is picked
// out, and the comments on it (terminal-comments.js, as in the window).
//
// Some of the rows are xterm's and the ones above are drawn from its buffer
// (panel.js, lay), and a reader sees one text. So a press is taken here before
// xterm has it, in either kind of row, and answered by the cell of the buffer
// under it. What it picks out is the terminal's own selection, which a copy and
// a comment take, as beside a document in the window (terminal-dock.js).
//
// While something is picked out or a comment waits, output is held (`hold`), so
// the text stays where it was read.

import { toast } from '../comment-ui';
import { createTerminalComments } from '../terminal-comments';
import { isTerminalProtocol } from '../terminal-input';
import {
  getSelectionEndColumn, getSelectionEndRow, normalizeTerminalSelectionRange, selectTerminalRange, wordCellsAt,
} from '../terminal-selection';
import { snapTerminalSelection } from '../terminal-word-snap';
import { linkAt } from '../panel/links';
import { spotAt } from '../panel/spot';
import { createRightClick } from '../right-click';

const SCROLL_MS = 50; // a row at a time while a drag is past the text's edge
const IDLE_MS = 4000; // output is let go under a selection nothing is done with

// ask(spot, keys) gives a promise of what the window says is under the pointer
// there, and press(spot, { ms, keys }) has it carried out (panel/spot.js);
// pressOff(): that press was the first of a double one, or of a drag. more(mark):
// marks of others in the rows drawn here, by mark(row, { start, end, cls }).
// send(text, { toPrompt }) gives a promise of { success, error }.
// The window sends it, with what waits in its document or review: others() is
// how much, and elsewhere(act) has it shown there or taken back.
// resume(): what the word that output is held does (paused-pill.js).
// waitingChanged(say): what say() gives, the comments not sent, is other now.
export function createSurface({ terminal, room, cellSize, isLive, darwin, openLink, ask, press, pressOff, more, hold, release, resume, isHeld, send, others, elsewhere, waitingChanged, redraw }) {
  let idle = 0;

  const at = document.createElement('div'); // the link under the pointer
  at.id = 'pick';
  room.append(at);

  // ---- cells ----

  const screenBox = () => terminal.element.querySelector('.xterm-screen').getBoundingClientRect();
  function cellAt(event) {
    const box = screenBox();
    const { width, height } = cellSize();
    if (!width || !height) return null;
    const buffer = terminal.buffer.active;
    const row = buffer.viewportY + Math.floor((event.clientY - box.top) / height);
    return {
      bufferRow: Math.max(0, Math.min(buffer.length - 1, row)),
      col: Math.max(0, Math.min(terminal.cols - 1, Math.floor((event.clientX - box.left) / width))),
    };
  }
  // Where a cell is in the room, or null for a row out of sight.
  function placeOf(row, col) {
    const box = screenBox();
    const { width, height } = cellSize();
    const top = box.top - room.getBoundingClientRect().top + (row - terminal.buffer.active.viewportY) * height;
    if (top < -1 || top + height > room.clientHeight + 1) return null;
    return { left: box.left - room.getBoundingClientRect().left + col * width, top, width, height };
  }
  // xterm's own: its scrollbar, and the mouse of a program that asked for it.
  const isXterms = (event) => !!event.target.closest('.scrollbar')
    || (terminal.modes.mouseTrackingMode !== 'none' && !event.shiftKey && event.clientY >= screenBox().top);
  const isText = (event) => isLive() && !!event.target.closest('#above, #grid') && !isXterms(event);

  // ---- links ----

  function pick(link) {
    at.replaceChildren();
    room.classList.toggle('link', !!link);
    if (!link) return;
    for (const { row, from, to } of link.cells) {
      const place = placeOf(row, from);
      if (!place) continue;
      const run = document.createElement('div');
      run.style.cssText = `left:${place.left}px;top:${place.top}px;width:${(to - from) * place.width}px;height:${place.height}px`;
      at.append(run);
    }
  }
  const keysOf = ({ ctrlKey, metaKey, altKey }) => ({ ctrlKey, metaKey, altKey });
  const rowText = (row) => { const line = terminal.buffer.active.getLine(row); return line ? line.translateToString(true) : ''; };
  let over = null; // where the pointer rests on the text
  let asked = ''; // the cell the window was asked about last
  let told = null; // and what it said: { text, row, cells }, of the text of that row
  // A web link is the panel's own to open. The rest is the window's.
  function pickUnder() {
    const cell = over && cellAt(over);
    if (!cell) { pick(null); return; }
    const { bufferRow, col } = cell;
    const link = linkAt(terminal, bufferRow, col);
    if (link) { pick(link); return; }
    const isStill = told && rowText(told.row) === told.text;
    if (isStill && told.cells.some(({ row, from, to }) => row === bufferRow && from <= col && col < to)) { pick(told); return; }
    pick(null);
    const text = rowText(bufferRow);
    const here = `${bufferRow} ${col} ${text}`;
    if (here === asked || !text.trim()) return;
    asked = here;
    ask(spotAt(terminal, bufferRow, col), keysOf(over)).then((cells) => {
      if (here !== asked) return;
      told = { text, row: bufferRow, cells: cells.map(({ by, start, end }) => ({ row: bufferRow + by, from: start, to: end })) };
      if (told.cells.length) pickUnder();
    });
  }
  const offText = () => { over = null; asked = ''; pick(null); };
  room.addEventListener('mousemove', (event) => {
    if (event.buttons || !isText(event)) { offText(); return; }
    over = { clientX: event.clientX, clientY: event.clientY, ...keysOf(event) };
    pickUnder();
  });
  room.addEventListener('mouseleave', offText);

  // ---- picking out ----

  function snapToWords() {
    const range = terminal.hasSelection() && normalizeTerminalSelectionRange(terminal.getSelectionPosition());
    const snapped = range && snapTerminalSelection(terminal.buffer.active, terminal.cols, range);
    if (snapped) selectTerminalRange(terminal, snapped.start, snapped.end);
  }

  room.addEventListener('mousedown', (event) => {
    if (!isText(event)) return;
    if (event.button !== 0 || (darwin && event.ctrlKey)) return; // a right-click (below)
    event.preventDefault();
    event.stopPropagation();
    offText();
    pressOff();
    comments.disarm();
    terminal.focus();
    const here = cellAt(event);
    const single = event.detail === 1 && !event.shiftKey;
    const link = single ? linkAt(terminal, here.bufferRow, here.col) : null;
    const spot = spotAt(terminal, here.bufferRow, here.col); // as it was pressed
    const began = Date.now();
    const before = event.shiftKey && terminal.hasSelection() && normalizeTerminalSelectionRange(terminal.getSelectionPosition());
    const anchor = before ? { bufferRow: before.start.row, col: before.start.column } : here;
    const wasHeld = isHeld(); // for comments that wait
    hold();
    const word = event.detail === 2 ? wordCellsAt(terminal, here.bufferRow, here.col) : null;
    if (word) selectTerminalRange(terminal, { bufferRow: here.bufferRow, col: word.start }, { bufferRow: here.bufferRow, col: word.end });
    else if (event.detail >= 3) selectTerminalRange(terminal, { bufferRow: here.bufferRow, col: 0 }, { bufferRow: here.bufferRow, col: terminal.cols - 1 });
    else if (before) selectTerminalRange(terminal, anchor, here);
    else terminal.clearSelection();

    let moved = false;
    let last = event;
    const reach = () => {
      const next = cellAt(last);
      if (!moved && next.bufferRow === here.bufferRow && next.col === here.col) return;
      moved = true;
      selectTerminalRange(terminal, anchor, next);
    };
    const scrolling = setInterval(() => {
      const box = room.getBoundingClientRect();
      const lines = last.clientY < box.top ? -1 : last.clientY > box.bottom ? 1 : 0;
      if (lines) { terminal.scrollLines(lines); reach(); }
    }, SCROLL_MS);
    const onMove = (move) => { last = move; reach(); };
    const onUp = (up) => {
      if (up.button !== 0) return;
      clearInterval(scrolling);
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('mouseup', onUp, true);
      if (moved) snapToWords();
      if (link && !moved) openLink(link.uri);
      else if (single && !moved) press(spot, { ms: Date.now() - began, keys: keysOf(event) });
      if (terminal.hasSelection()) comments.scheduleHint(); else if (!wasHeld || !comments.waiting()) release();
    };
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('mouseup', onUp, true);
  }, true);

  // ---- comments ----

  // Where a buffer row is on the page, in either kind of row.
  function rowBox(row) {
    const place = placeOf(row, 0);
    if (!place) return null;
    const box = room.getBoundingClientRect();
    return { left: box.left + place.left, top: box.top + place.top, cellWidth: place.width, cellHeight: place.height };
  }
  const comments = createTerminalComments({
    terminal,
    barIn: document.getElementById('rows'),
    rowBox,
    textBox: () => room.getBoundingClientRect(),
    top: () => room.getBoundingClientRect().top,
    beside: () => false,
    countedElsewhere: () => false,
    drawsMore: () => true,
    blocked: () => !isLive(),
    raise: () => {},
    holdForWriting: hold,
    release,
    engaged: () => engaged(),
    changed: () => { waitingChanged(comments.say); redraw(); },
    marksChanged: redraw,
    send,
    others,
    showOthers: () => elsewhere('show'),
    discardOthers: () => elsewhere('discard'),
    toast,
  });

  // Where it has nothing to do, Chrome's menu comes.
  const rightClick = createRightClick({ terminal, comments, cellAt, isHeld, resume });
  room.addEventListener('contextmenu', (event) => { if (isLive() && event.target.closest('#above, #grid')) rightClick(event); }, true);

  window.addEventListener('keydown', (event) => {
    if (!isLive()) return;
    if (event.key === 'Escape') {
      if (comments.isWriting() || event.target.closest('#search-bar')) return; // the composer's, or the search's
      if (!comments.isArmed() && !isHeld()) return; // the CLI's
      event.preventDefault();
      event.stopImmediatePropagation();
      letGo();
      return;
    }
    if (event.target.closest && event.target.closest('button')) return;
    comments.onKeydown(event);
  }, true);
  function letGo() {
    comments.disarm();
    comments.clearSelection();
    release();
  }
  // A key that goes to the CLI ends the picking out, as xterm ends its own, and
  // has the CLI's answer shown.
  terminal.onData((data) => {
    if (isTerminalProtocol(data)) return;
    comments.disarm();
    release();
  });

  // Held output is let go once nothing is done with what is picked out. While
  // comments wait it stays, as in the window, until it is asked for.
  function engaged() {
    clearTimeout(idle);
    if (!isHeld() || comments.isWriting() || comments.waiting()) return;
    if (terminal.hasSelection()) idle = setTimeout(release, IDLE_MS); else release();
  }

  return {
    comments,
    letGo,
    engaged,
    // What is found, picked out or has a comment, for the rows drawn above xterm's.
    marks(from, to) {
      const rows = new Map();
      const mark = (row, one) => {
        if (row >= from && row <= to) rows.set(row, [...(rows.get(row) || []), one]);
      };
      const add = (row, start, end) => mark(row, { start, end, cls: 'sel' });
      more(mark);
      const range = terminal.hasSelection() && normalizeTerminalSelectionRange(terminal.getSelectionPosition());
      if (range) {
        const endRow = getSelectionEndRow(range);
        for (let row = Math.max(from, range.start.row); row <= Math.min(to, endRow); row += 1) {
          add(row, row === range.start.row ? range.start.column : 0, row === endRow ? getSelectionEndColumn(range, terminal.cols) : terminal.cols);
        }
      }
      for (const { marker, startCol, endCol } of comments.marks.parts) if (!marker.isDisposed) add(marker.line, startCol, endCol);
      return rows.size ? rows : null;
    },
    // The text has moved under what is placed on it.
    moved() {
      if (over) pickUnder();
      if (comments.isArmed()) comments.showHint();
    },
    // The terminal's text is about to be another copy, or is (`done`): the
    // comments that wait, and one being written, are on their passages again.
    renewed(done) {
      if (!done) comments.disarm();
      comments.moving(done);
      if (done && comments.isWriting()) hold();
    },
    accept: comments.accept,
    // The terminal is gone from here, and the window has what waited.
    drop() {
      comments.discard();
      letGo();
    },
  };
}
