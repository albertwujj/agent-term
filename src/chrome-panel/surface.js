// The pointer and the keyboard over the panel's text: links, what is picked
// out, and a comment on it.
//
// Some of the rows are xterm's and the ones above are drawn from its buffer
// (panel.js, lay), and a reader sees one text. So a press is taken here before
// xterm has it, in either kind of row, and answered by the cell of the buffer
// under it. What it picks out is the terminal's own selection, which a copy and
// a comment take, as beside a document in the window (terminal-dock.js).
//
// While something is picked out for a comment, output is held (`hold`), so the
// text stays where it was read.

import { createComposer, isPasteCommentShortcut, toPromptAction } from '../comment-ui';
import { buildTerminalCommentMessage } from '../terminal-annotations';
import {
  getSelectionEndColumn, getSelectionEndRow, normalizeTerminalSelectionRange,
  selectTerminalRange, selectionCommentContext, wordCellsAt,
} from '../terminal-selection';
import { snapTerminalSelection } from '../terminal-word-snap';
import { linkAt } from '../panel/links';

const SCROLL_MS = 50; // a row at a time while a drag is past the text's edge
const IDLE_MS = 4000; // output is let go under a selection nothing is done with

// send(text, { toPrompt }) gives a promise of { ok, error }. draft: what was
// being written, kept by the panel ({ context, comment }, or null).
export function createSurface({ terminal, room, cellSize, isLive, darwin, openLink, hold, release, send, keepDraft }) {
  let armed = null; // what a comment would be on: { context }
  let hint = null;
  let writing = null; // { bubble, composer, context }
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
    if (!writing) { disarm(); terminal.focus(); }
    const here = cellAt(event);
    const link = event.detail === 1 && !event.shiftKey ? linkAt(terminal, here.bufferRow, here.col) : null;
    const before = event.shiftKey && terminal.hasSelection() && normalizeTerminalSelectionRange(terminal.getSelectionPosition());
    const anchor = before ? { bufferRow: before.start.row, col: before.start.column } : here;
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
      if (terminal.hasSelection()) arm(); else if (!writing) release();
    };
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('mouseup', onUp, true);
  }, true);

  // ---- a comment ----

  // Picked out: the next thing typed is a comment on it. With one being
  // written, what is picked out is there to copy.
  function arm() {
    if (writing) return;
    const context = selectionCommentContext(terminal);
    if (!context) { release(); return; }
    armed = { context };
    if (!hint) {
      hint = document.createElement('div');
      hint.id = 'hint';
      hint.textContent = 'Type to comment · esc dismisses';
      room.append(hint);
    }
    placeHint();
    clearTimeout(idle);
    idle = setTimeout(release, IDLE_MS);
  }
  function disarm() {
    clearTimeout(idle);
    armed = null;
    if (hint) hint.remove();
    hint = null;
  }
  function placeHint() {
    const range = armed.context.visualRange;
    const place = placeOf(getSelectionEndRow(range), getSelectionEndColumn(range, terminal.cols));
    hint.hidden = !place;
    if (!place) return;
    hint.style.left = `${Math.max(6, Math.min(room.clientWidth - hint.offsetWidth - 6, place.left - hint.offsetWidth))}px`;
    const under = place.top + place.height + 4;
    hint.style.top = `${under + hint.offsetHeight > room.clientHeight ? Math.max(0, place.top - hint.offsetHeight - 4) : under}px`;
  }

  // Under the passage, or over it where there is no room, or at the foot.
  function placeBubble() {
    const { bubble, context } = writing;
    const range = context.visualRange;
    const height = bubble.offsetHeight;
    const end = placeOf(getSelectionEndRow(range), 0);
    const start = placeOf(range.start.row, 0);
    let top = room.clientHeight - height - 8;
    if (end && end.top + end.height + 6 <= top) top = end.top + end.height + 6;
    else if (start && start.top - height - 6 >= 0) top = start.top - height - 6;
    bubble.style.top = `${Math.max(0, top)}px`;
  }

  function close() {
    writing.bubble.remove();
    writing = null;
    keepDraft(null);
    terminal.clearSelection();
    release();
    terminal.focus();
  }

  function write(context, { seed = '', seedFrom } = {}) {
    disarm();
    hold();
    const bubble = document.createElement('div');
    bubble.id = 'bubble';
    const wrong = document.createElement('p');
    const submit = async (toPrompt) => {
      const comment = composer.textarea.value.trim();
      if (!comment || composer.primaryButton.disabled) return;
      composer.primaryButton.disabled = true;
      wrong.textContent = '';
      const { ok, error } = await send(buildTerminalCommentMessage({ ...context, comment }), { toPrompt });
      if (ok) { close(); return; }
      composer.primaryButton.disabled = false;
      wrong.textContent = error || 'Could not send the comment';
    };
    const composer = createComposer({
      theme: 'dark',
      placeholder: 'Comment...',
      seed,
      seedFrom,
      rows: 3,
      onCancel: close,
      onInput: ({ textarea }) => keepDraft({ context, comment: textarea.value }),
      actions: [
        { label: 'Discard', onClick: close },
        { label: 'Send', primary: true, title: 'Enter', onClick: () => submit(false) },
        toPromptAction(() => submit(true)),
      ],
    });
    composer.textarea.spellcheck = true;
    bubble.append(composer.root, wrong);
    room.append(bubble);
    writing = { bubble, composer, context };
    keepDraft({ context, comment: seed });
    placeBubble();
    composer.focus();
  }

  window.addEventListener('keydown', (event) => {
    if (!armed || writing || !isLive()) return;
    if (event.target.closest && event.target.closest('button')) return;
    const paste = isPasteCommentShortcut(event);
    const typed = event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing;
    if (!paste && !typed && event.key !== 'Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key === 'Escape') {
      disarm();
      terminal.clearSelection();
      release();
    } else if (paste) {
      const { context } = armed;
      navigator.clipboard.readText().catch(() => '').then((text) => { if (!writing) write(context, { seed: text, seedFrom: 'paste' }); });
    } else write(armed.context, { seed: event.key, seedFrom: 'key' });
  }, true);
  // A key that goes to the CLI ends the picking out, as xterm ends its own.
  terminal.onData(() => { if (armed) { disarm(); release(); } });

  return {
    // The rows picked out, for the ones drawn above xterm's.
    marks(from, to) {
      const range = terminal.hasSelection() && normalizeTerminalSelectionRange(terminal.getSelectionPosition());
      if (!range) return null;
      const rows = new Map();
      const endRow = getSelectionEndRow(range);
      for (let row = Math.max(from, range.start.row); row <= Math.min(to, endRow); row += 1) {
        rows.set(row, [{
          start: row === range.start.row ? range.start.column : 0,
          end: row === endRow ? getSelectionEndColumn(range, terminal.cols) : terminal.cols,
          cls: 'sel',
        }]);
      }
      return rows;
    },
    // The text has moved under what is placed on it.
    moved() {
      if (over) pick(linkUnder(over));
      if (armed && hint) placeHint();
    },
    resume(draft) { if (draft && draft.comment.trim() && !writing) write(draft.context, { seed: draft.comment }); },
    // The terminal is another one, or anew: what was picked out in it is gone.
    // A comment being written stays, with the passage it is on.
    reset() { disarm(); if (!writing) release(); },
    drop() { if (writing) { writing.bubble.remove(); writing = null; } disarm(); release(); },
  };
}
