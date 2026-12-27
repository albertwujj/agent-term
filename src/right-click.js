// A right-click on the terminal's text types into the prompt, in the window and in
// Chrome's panel. With text selected it types the selection, wherever the click
// lands: the highlight is what you see as chosen, and a drag's word snap
// (terminal-word-snap.js) can leave the pointer just past it. It arrives as the copy
// chord's message text (smart-copy.js), as copy and paste would bring it, and the
// paste clears the selection as a copy does. With nothing selected it types the
// whitespace-delimited token under the pointer: grab a path, branch or identifier
// for the command you're mid-typing. Either way a separating space is added when the
// cursor sits against a half-typed argument. It goes through paste(), so the typing
// rules apply: held output resumes and the viewport snaps back to the prompt.
//
// With nothing to type it lets held output go, and while a comment is being written
// that is all it does: a stray right-click must not type into the shell mid-comment.
// What was written waits, as after any press outside its composer.

const { smartCopyText } = require('./smart-copy');
const { getLogicalLineOffset } = require('./terminal-selection');
const { bufferLogicalLineStart, readBufferLogicalLine } = require('./viewer-history');

// Prose punctuation hugging a token isn't part of it: "path/to/file.js," should
// paste as the path, "word" without its quotes. Trailing sentence punctuation
// always goes; brackets/quotes only when their partner isn't inside the token,
// so "func()" and "[tag]" stay whole. Leading dots are kept (./scripts, .env).
const TOKEN_CLOSERS = { ')': '(', ']': '[', '}': '{', '>': '<' };
const TOKEN_OPENERS = { '(': ')', '[': ']', '{': '}', '<': '>' };
function trimTokenEdges(token) {
  let w = String(token || '');
  for (;;) {
    const last = w[w.length - 1];
    if (!last) break;
    if ('.,;:!?\'"`'.includes(last)) { w = w.slice(0, -1); continue; }
    if (TOKEN_CLOSERS[last] && !w.includes(TOKEN_CLOSERS[last])) { w = w.slice(0, -1); continue; }
    break;
  }
  for (;;) {
    const first = w[0];
    if (!first) break;
    if ('\'"`'.includes(first)) { w = w.slice(1); continue; }
    if (TOKEN_OPENERS[first] && !w.includes(TOKEN_OPENERS[first])) { w = w.slice(1); continue; }
    break;
  }
  return w;
}

// The "long" word at a cell: the whitespace-delimited token on the logical
// (unwrapped) line, edge punctuation trimmed. '' on whitespace or off the text.
function tokenAt(buffer, row, col) {
  const start = bufferLogicalLineStart(buffer, row);
  const logical = readBufferLogicalLine(buffer, start);
  const text = logical ? logical.text : '';
  const offset = getLogicalLineOffset(buffer, start, row, col);
  if (offset >= text.length || /\s/.test(text[offset])) return '';
  let from = offset;
  let to = offset;
  while (from > 0 && !/\s/.test(text[from - 1])) from -= 1;
  while (to < text.length && !/\s/.test(text[to])) to += 1;
  return trimTokenEdges(text.slice(from, to));
}

// The selection as message text: the live one, or the snapshot an armed hint still
// shows where the CLI's mouse capture cleared it. '' with nothing selected.
function selectionText(terminal, armed) {
  let source = armed;
  if (terminal.hasSelection()) {
    const { start } = terminal.getSelectionPosition() || {};
    source = { text: terminal.getSelection(), startColumn: start && Number.isFinite(start.x) ? start.x : 0 };
  }
  return source ? smartCopyText(source.text, { cols: terminal.cols, startColumn: source.startColumn }) : '';
}

// Text pasted mid-prompt needs a separator: when the character just left of the
// cursor is non-space (a half-typed argument), a space first. A fresh prompt ends in
// space ("$ ", "> "), so nothing is added there.
function needsLeadingSpace(terminal) {
  const buffer = terminal.buffer.active;
  if (buffer.cursorX <= 0) return false;
  const line = buffer.getLine(buffer.baseY + buffer.cursorY);
  return !!line && /\S$/.test(line.translateToString(false, 0, buffer.cursorX));
}

// cellAt(event): { bufferRow, col } under the pointer, or null. comments: the
// terminal's (terminal-comments.js). isHeld() and resume(): its output. Gives the
// listener for a contextmenu on the text; one it has no use for goes on.
function createRightClick({ terminal, comments, cellAt, isHeld, resume }) {
  // The press sets the comment being written aside before the menu is asked for.
  let wasWriting = false;
  window.addEventListener('pointerdown', () => { wasWriting = comments.isWriting(); }, true);
  return (event) => {
    const writing = wasWriting || comments.isWriting();
    wasWriting = false;
    let text = '';
    if (!writing) {
      const cell = cellAt(event);
      text = selectionText(terminal, comments.armedSelection()) || (cell ? tokenAt(terminal.buffer.active, cell.bufferRow, cell.col) : '');
    }
    if (!text && !isHeld()) return;
    event.preventDefault();
    event.stopPropagation();
    if (!text) { resume(); return; }
    terminal.paste(needsLeadingSpace(terminal) ? ` ${text}` : text);
    terminal.focus();
  };
}

module.exports = { createRightClick, tokenAt, trimTokenEdges };
