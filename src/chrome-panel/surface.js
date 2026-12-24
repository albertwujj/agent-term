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

const SCROLL_MS = 50; // a row at a time while a drag is past the text's edge
const IDLE_MS = 4000; // output is let go under a selection nothing is done with

// send(text, { toPrompt }) gives a promise of { success, error }.
// waitingChanged(say): what say() gives, the comments not sent, is other now.
export function createSurface({ terminal, room, cellSize, isLive, darwin, openLink, hold, release, isHeld, send, waitingChanged, redraw }) {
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
  const linkUnder = (event) => {
    const cell = cellAt(event);
    return cell && linkAt(terminal, cell.bufferRow, cell.col);
  };
  let over = null; // where the pointer rests on the text
  room.addEventListener('mousemove', (event) => {
    over = !event.buttons && isText(event) ? { clientX: event.clientX, clientY: event.clientY } : null;
    pick(over && linkUnder(over));
  });
  room.addEventListener('mouseleave', () => { over = null; pick(null); });

  // ---- picking out ----

  function snapToWords() {
    const range = terminal.hasSelection() && normalizeTerminalSelectionRange(terminal.getSelectionPosition());
    const snapped = range && snapTerminalSelection(terminal.buffer.active, terminal.cols, range);
    if (snapped) selectTerminalRange(terminal, snapped.start, snapped.end);
  }

  room.addEventListener('mousedown', (event) => {
    if (!isText(event)) return;
    if (event.button !== 0 || (darwin && event.ctrlKey)) return; // the menu's
    event.preventDefault();
    event.stopPropagation();
    over = null;
    pick(null);
    comments.disarm();
    terminal.focus();
    const here = cellAt(event);
    const link = event.detail === 1 && !event.shiftKey ? linkAt(terminal, here.bufferRow, here.col) : null;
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
    rowBox,
    textBox: () => room.getBoundingClientRect(),
    top: () => room.getBoundingClientRect().top,
    beside: () => false,
    drawsMore: () => true,
    blocked: () => !isLive(),
    raise: () => {},
    holdForWriting: hold,
    release,
    // Held output is let go once nothing is done with what is picked out. While
    // comments wait it stays, as in the window, until it is asked for.
    engaged() {
      clearTimeout(idle);
      if (!isHeld() || comments.isWriting() || comments.waiting()) return;
      if (terminal.hasSelection()) idle = setTimeout(release, IDLE_MS); else release();
    },
    changed: () => { waitingChanged(comments.say); redraw(); },
    marksChanged: redraw,
    send,
    sendWithOthers: async () => false,
    othersWaiting: () => 0,
    toast,
  });

  window.addEventListener('keydown', (event) => {
    if (!isLive()) return;
    if (event.key === 'Escape') {
      if (comments.isWriting()) return; // the composer's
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

  return {
    letGo,
    // What is picked out or has a comment, for the rows drawn above xterm's.
    marks(from, to) {
      const rows = new Map();
      const add = (row, start, end) => {
        if (row >= from && row <= to) rows.set(row, [...(rows.get(row) || []), { start, end, cls: 'sel' }]);
      };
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
      if (over) pick(linkUnder(over));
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
