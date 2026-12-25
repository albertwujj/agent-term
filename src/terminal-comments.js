// Comments on terminal output: what is picked out is commented on by typing, a
// comment left for another passage waits, and a Send takes all that wait in one
// message. For the window's terminal (renderer.js) and the Chrome panel's
// (chrome-panel/surface.js), which bring what differs: where a row is, how
// output is held, and the way to the CLI.
//
// A comment on the web page beside the panel waits and goes with them. It has the
// page's text (`page`) in place of a row and a mark, here and wherever they go.

const { createComposer, toPromptAction, isPasteCommentShortcut } = require('./comment-ui');
const { buildTerminalCommentBatchMessage, buildTerminalCommentMessage } = require('./terminal-annotations');
const { createTerminalMarks } = require('./terminal-marks');
const { describePassage, findPassage, readBuffer } = require('./terminal-passage');
const { getSelectionEndColumn, getSelectionEndRow, passageCommentContext, selectionCommentContext } = require('./terminal-selection');

function ensureStyles() {
  if (document.getElementById('terminal-comment-style')) return;
  const style = document.createElement('style');
  style.id = 'terminal-comment-style';
  style.textContent = `
    .terminal-comment-bubble {
      position: fixed;
      z-index: 10000;
      width: min(420px, calc(100vw - 28px));
      background: #202124;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 7px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.44);
      padding: 10px;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      color: #e8eaed;
      -webkit-app-region: no-drag;
    }
    /* Slim grip at the top of the bubble — drag it to move the bubble off
       whatever it covers. CSS-drawn pill (no glyph) so it can't render as tofu. */
    .terminal-comment-drag {
      height: 12px;
      margin: -4px -4px 6px;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: move;
      user-select: none;
    }
    .terminal-comment-drag::before {
      content: '';
      width: 26px;
      height: 3px;
      border-radius: 2px;
      background: rgba(255, 255, 255, 0.22);
    }
    .terminal-comment-drag:hover::before { background: rgba(255, 255, 255, 0.42); }
    /* The composer (textarea + Cancel/Send) is the shared comment-ui widget
       (.cu-composer.cu-dark); the bubble above is the only terminal-local chrome. */
    /* Over the top rows, since what is newest is at the bottom, and below a
       viewer's band (placeBar). In the upper half, the word that output is held goes
       below it (--at-comments-bottom), and so do messages; the picker and a
       list to choose from cover it. */
    .terminal-comment-footer {
      position: fixed;
      left: 50%;
      top: calc(var(--at-chrome-height, 0px) + var(--at-launcher-height, 0px) + 10px);
      transform: translateX(-50%);
      z-index: 9998;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 10px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 7px;
      background: #202124;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.44);
      color: #e8eaed;
      font: 12px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      -webkit-app-region: no-drag;
    }
    /* The count is the way back to unsent work, so it reads as a control rather
       than as a label — but a quieter one than Discard beside it, since it is
       the safe action of the two. */
    .terminal-comment-footer button.terminal-comment-footer-count {
      min-width: 92px;
      color: #c9d1d9;
      background: transparent;
      border: 1px solid transparent;
      border-radius: 5px;
      padding: 4px 8px;
      font: inherit;
      text-align: left;
      cursor: pointer;
    }
    .terminal-comment-footer button.terminal-comment-footer-count:hover:not(:disabled) {
      border-color: rgba(255, 255, 255, 0.14);
      background: rgba(255, 255, 255, 0.06);
    }
    .terminal-comment-footer button.terminal-comment-footer-count:disabled {
      cursor: default;
    }
    /* Send is the one that finishes the work, so it carries the accent while
       Discard stays neutral — the destructive control should never be the
       most inviting thing in the row. */
    .terminal-comment-footer button.terminal-comment-footer-send {
      border-color: rgba(138, 180, 248, 0.55);
      color: #d7e3fc;
    }
    .terminal-comment-footer button.terminal-comment-footer-send:hover:not(:disabled) {
      background: rgba(138, 180, 248, 0.16);
    }
    .terminal-comment-footer button {
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 5px;
      padding: 5px 10px;
      font: inherit;
      color: #e8eaed;
      background: transparent;
      cursor: pointer;
    }
    .terminal-comment-footer button:hover {
      background: rgba(255, 255, 255, 0.08);
    }
    .terminal-output-frozen-pill {
      position: fixed;
      top: max(calc(var(--at-chrome-height, 0px) + var(--at-launcher-height, 0px) + 10px), calc(var(--at-comments-bottom, 0px) + 6px));
      left: 50%;
      transform: translateX(-50%);
      z-index: 10002;
      padding: 6px 12px;
      border-radius: 999px;
      background: rgba(32, 33, 36, 0.96);
      color: #e8eaed;
      border: 1px solid rgba(138, 180, 248, 0.55);
      font: 12px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      cursor: pointer;
      user-select: none;
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.4);
      -webkit-app-region: no-drag;
      box-sizing: border-box;
      width: max-content; /* or it is as wide as half the page */
      max-width: calc(100vw - 16px);
    }
    .terminal-output-frozen-pill:hover {
      background: rgba(48, 49, 52, 0.98);
    }
    .terminal-comment-selection-hint {
      position: fixed;
      z-index: 9999;
      border: 1px solid rgba(138, 180, 248, 0.32);
      border-radius: 5px;
      padding: 4px 8px;
      background: rgba(32, 33, 36, 0.9);
      color: #c9d1d9;
      box-shadow: 0 8px 20px rgba(0, 0, 0, 0.28);
      font: 12px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      pointer-events: none;
      -webkit-app-region: no-drag;
    }
  `;
  document.head.appendChild(style);
}

// The word that output is held, and a way to let it go.
function createPausePill(onResume, how = 'right-click or Esc') {
  let pill = null;
  return {
    show() {
      if (pill) return;
      ensureStyles();
      pill = document.createElement('div');
      pill.className = 'terminal-output-frozen-pill';
      pill.textContent = `❄ Output paused — ${how} to resume`;
      pill.title = 'Resume live output';
      pill.addEventListener('mousedown', (e) => e.stopPropagation());
      pill.addEventListener('click', (e) => { e.stopPropagation(); onResume(); });
      document.body.appendChild(pill);
    },
    hide() {
      if (pill) pill.remove();
      pill = null;
    },
  };
}

// Drag the comment bubble by its grip — it floats over the terminal and may
// cover the line you're commenting on. Overrides placeBubble's
// left/top and clamps to the viewport. The grip's mousedown stays inside the
// bubble, so the outside-click-queues handler doesn't fire.
function makeBubbleDraggable(bubble, handle) {
  handle.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const r = bubble.getBoundingClientRect();
    const dx = e.clientX - r.left;
    const dy = e.clientY - r.top;
    const margin = 6;
    const onMove = (m) => {
      m.preventDefault();
      const left = Math.max(margin, Math.min(m.clientX - dx, window.innerWidth - margin - bubble.offsetWidth));
      const top = Math.max(margin, Math.min(m.clientY - dy, window.innerHeight - margin - bubble.offsetHeight));
      bubble.style.left = `${left}px`;
      bubble.style.top = `${top}px`;
      bubble.style.right = 'auto';
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('mouseup', onUp, true);
    };
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('mouseup', onUp, true);
  });
}

// host:
//   terminal
//   rowBox(row)      { left, top, cellWidth, cellHeight } of a buffer row in the
//                    page's pixels, or null where it is not on the screen
//   textBox()        the box of the terminal's rows
//   top()            nothing is put above this
//   beside()         the terminal is beside a view that has the bar for its
//                    comments: none is shown here
//   drawsMore()      more of the buffer is on the screen than the terminal's own
//                    rows: a passage that is shown stays where the reader has it
//   blocked()        something is over the terminal, and takes the keys
//   raise(el)        over whatever is over the page
//   holdForWriting() output waits while a comment is written, if any comes
//   release(why)     and goes on
//   engaged()        the reader is at it: a hold that would end by itself goes on
//   changed()        what waits is something else now
//   marksChanged()   a mark has come or gone
//   send(text, { toPrompt })  a promise of { success, error }
//   sendWithOthers({ toPrompt })  a promise of whether it is dealt with: what
//                    waits in the view beside goes in the one message
//   othersWaiting()  how many wait there
//   toast(text)
//   barIn            the element that gets the bar as a row, where it is not to
//                    float over the page
function createTerminalComments(host) {
  const { terminal } = host;
  const marks = createTerminalMarks({ terminal, changed: () => host.marksChanged() });
  const queued = [];
  // The comment being written: text() is what is written so far, end() takes away
  // what it is written in, place() puts that where its passage is now.
  let writing = null;
  let openToken = 0;
  let ids = 0;
  let bar = null;
  let hint = null;
  let hintTimer = null;
  // Snapshot of the selection context backing the "Type to comment" pill. Mouse-
  // captured TUIs (alt-screen CLIs like copilot) make this necessary: every mouse
  // event xterm reports to the app counts as user input, and xterm clears the
  // local selection on ANY user input — so the selection behind an armed pill
  // vanishes on the next reported mouse move/click/wheel. The pill (and the
  // comment it opens) works off this snapshot, taken while the selection is real.
  let armed = null;
  // Decoration standing in for the native selection once xterm clears it — keeps
  // "what am I commenting on" visible while the pill is armed off the snapshot.
  let armedHighlight = null;

  function clearSelection() {
    try { terminal.clearSelection(); } catch {}
  }
  function focusTerminal() {
    try { terminal.focus(); } catch {}
  }

  // The snapshot's text and the column its first row began at, which the smart
  // copy measures that row from; null with nothing armed.
  function armedSelection() {
    const text = armed ? armed.selectedText : '';
    if (!text) return null;
    const start = armed.visualRange && armed.visualRange.start;
    return { text, startColumn: start && Number.isFinite(start.column) ? start.column : 0 };
  }

  // ---- the hint ----

  function dropArmedHighlight() {
    if (!armedHighlight) return;
    try { armedHighlight.dispose(); } catch {}
    armedHighlight = null;
  }

  function disarm() {
    clearTimeout(hintTimer);
    hintTimer = null;
    if (hint) hint.remove();
    hint = null;
    armed = null;
    dropArmedHighlight();
  }

  function placeHint(range) {
    const endRow = getSelectionEndRow(range);
    const box = host.rowBox(endRow == null ? range.start.row : endRow);
    if (!box) {
      // Selection scrolled off-screen (e.g. streaming output pushed it past the
      // viewport): hide rather than strand the pill at the terminal's edge.
      disarm();
      return;
    }
    const endColumn = Math.max(0, Math.min(terminal.cols, getSelectionEndColumn(range, terminal.cols)));
    const anchorX = box.left + endColumn * box.cellWidth;
    // Measured, not assumed: the pill's text is no longer a fixed two words, and a
    // hardcoded width would hang its right edge off the selection end.
    const width = hint.offsetWidth || 118;
    const left = Math.min(window.innerWidth - width - 18, Math.max(14, anchorX - width));
    const baseTop = box.top + box.cellHeight + 4;
    hint.style.left = `${left}px`;
    hint.style.top = `${Math.max(14, Math.min(baseTop, window.innerHeight - 42))}px`;
  }

  function showHint() {
    if (host.blocked() || writing) {
      disarm();
      return;
    }
    const live = selectionCommentContext(terminal);
    const context = live || armed;
    if (!context) {
      disarm();
      return;
    }
    armed = context;
    if (live) dropArmedHighlight(); // the native selection is visible again: the stand-in would double it
    else if (!armedHighlight) armedHighlight = marks.highlight(context.visualRange);

    ensureStyles();
    if (!hint) {
      hint = document.createElement('div');
      hint.className = 'terminal-comment-selection-hint';
      // Names its own exit. The pill owns the next printable key, and it outlives
      // the freeze that put it up (the idle thaw leaves the selection alone), so a
      // pill can be sitting armed over settled output while you turn back to the
      // shell to type a command. "Type to comment" announces the capture; without
      // the second clause nothing announces the release. Copy goes unsaid: the
      // copy chord is the copy chord, and it copies agent output as message text
      // (src/smart-copy.js); Shift keeps the terminal layout.
      hint.textContent = 'Type to comment · esc dismisses';
      document.body.appendChild(hint);
      host.raise(hint);
    }
    placeHint(context.visualRange);
  }

  function scheduleHint() {
    host.engaged(); // selecting text is engagement — push back the idle thaw
    // Snapshot NOW, not at debounce time: under app mouse capture the selection
    // can be cleared (report → user input → clearSelection) before the debounced
    // show runs, and the pill would never arm.
    const live = selectionCommentContext(terminal);
    if (live) armed = live;
    // A pill that's already up must track its selection synchronously. Streaming
    // output fires onScroll faster than the debounce interval, so a debounced-only
    // refresh keeps getting reset and never runs — stranding the pill at a stale
    // pixel while its text scrolls out from under it (and never hiding it once the
    // selection scrolls off-screen). The debounce only guards first appearance, so
    // the pill doesn't flicker up mid-drag before the selection settles.
    clearTimeout(hintTimer);
    hintTimer = null;
    if (hint) {
      showHint();
      return;
    }
    hintTimer = setTimeout(() => {
      hintTimer = null;
      showHint();
    }, 120);
  }

  // Focus-based on purpose — never gated on what happens to be visible. An open
  // search bar must not block typing aimed at the terminal: selecting a search
  // hit and typing IS the comment flow. Keys typed into the search field target
  // the INPUT itself, which the tag check below routes away.
  function takesKeysFrom(target) {
    if (!target || !target.closest) return true;
    if (host.blocked()) return false;
    if (target.closest('.terminal-comment-bubble, .terminal-comment-footer, .terminal-comment-selection-hint')) return false;
    const tagName = target.tagName ? target.tagName.toUpperCase() : '';
    if (target.isContentEditable) return false;
    if (tagName === 'INPUT' || tagName === 'SELECT') return false;
    if (tagName === 'TEXTAREA' && !target.classList.contains('xterm-helper-textarea')) return false;
    return true;
  }

  // The next thing typed is a comment on what is picked out.
  function onKeydown(event) {
    if (!hint || writing) return;
    const paste = isPasteCommentShortcut(event);
    const typed = typeof event.key === 'string' && event.key.length === 1
      && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing;
    if (!paste && !typed) return;
    if (!takesKeysFrom(event.target)) return;
    if (!selectionCommentContext(terminal) && !armed) {
      disarm();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    if (paste) {
      // Seed the bubble with the clipboard. The selection survives the async read:
      // output is frozen while a selection exists, and the paste never reaches the
      // terminal (prevented above).
      navigator.clipboard.readText().catch(() => '').then((text) => {
        writeOnSelection({ comment: text || '', seedFrom: 'paste' });
      });
      return;
    }
    writeOnSelection({ comment: event.key, seedFrom: 'key' });
  }

  // ---- what waits ----

  const writtenText = () => (writing ? writing.text().trim() : '');

  // `was`: the comment it is an edit of.
  function record(context, comment, highlight, was) {
    const id = was ? was.id : ++ids;
    // The ids are the order of writing, which terminal-annotations sorts on.
    return { id, createdAt: id, ...context, comment, highlight };
  }

  function dispose(comment) {
    try { if (comment.highlight) comment.highlight.dispose(); } catch {}
    comment.highlight = null;
  }

  const pendingCount = () => queued.length + (writtenText() ? 1 : 0);
  // Only queued drafts have a row to go to; the one being written is already in
  // front of you.
  const reachable = () => queued.filter((c) => Number.isFinite(c.targetRow)).length;

  function enqueue(comment, index) {
    queued.splice(Number.isInteger(index) ? Math.max(0, Math.min(index, queued.length)) : queued.length, 0, comment);
    syncBar();
  }

  // The comment being written waits with the others: its composer was left.
  function setAside() {
    const comment = writtenText();
    if (!comment) return false;
    const source = writing;
    const waiting = record(source.context, comment, source.highlight, source.was);
    source.highlight = null;
    enqueue(waiting, source.queueIndex);
    close({ focus: false });
    syncBar();
    return true;
  }

  // All of them, the one being written among them.
  function pending() {
    const comments = [...queued];
    const comment = writtenText();
    if (!comment) return comments;
    const active = record(writing.context, comment, null, writing.was);
    const index = writing.queueMode && Number.isInteger(writing.queueIndex)
      ? Math.max(0, Math.min(writing.queueIndex, comments.length))
      : comments.length;
    comments.splice(index, 0, active);
    return comments;
  }

  // Queued comments rest as their passage highlights and ruler ticks, leaving the
  // output readable. The footer count opens one editor at a time, walking the
  // buffer top-down. Track the last comment by id: opening it takes it out of the
  // queue until the editor is left, so an array index would skip or repeat notes.
  let lastRevealed = null;

  function next() {
    // Repeated clicks save the editor being left before choosing the next note.
    if (!setAside()) close({ focus: false, restore: true });

    const ordered = queued
      .filter((c) => Number.isFinite(c.targetRow))
      .sort((a, b) => a.targetRow - b.targetRow || a.id - b.id);
    if (!ordered.length) return;
    const previous = ordered.findIndex((c) => c.id === lastRevealed);
    const target = ordered[(previous + 1) % ordered.length];
    lastRevealed = target.id;
    // Centred, like a search hit: the comment is usually about the lines around
    // its anchor, so landing it at the viewport edge would hide the context.
    if (!target.lost && !target.page && !(host.drawsMore() && host.rowBox(target.targetRow))) {
      terminal.scrollToLine(Math.max(0, target.targetRow - Math.floor(terminal.rows / 2)));
    }
    edit(target);
  }

  // ---- in another terminal ----

  // Its place in the text. Kept from when it was first asked for, but for `now`,
  // which has it from where its mark is: more may have been said below since.
  function placeOf(about, highlight, read, now) {
    if (about.page) return;
    const marked = highlight ? highlight.row() : -1;
    if (!about.place || (now && marked >= 0)) {
      about.place = describePassage(terminal, { text: about.selectedText, row: marked >= 0 ? marked : about.targetRow }, read());
    }
  }
  // The buffer is read once, and only if it has to be.
  const reading = () => { let read = null; return () => (read = read || readBuffer(terminal.buffer.active)); };

  const told = ({ comment, selectedText, place, page }) => ({ comment, selectedText, ...(page ? { page } : { place }) });
  const byAge = (a, b) => a.createdAt - b.createdAt;

  // What waits, to be told to another process.
  function say() {
    const read = reading();
    if (writing) placeOf(writing.context, writing.highlight, read);
    for (const one of queued) placeOf(one, one.highlight, read);
    return pending().sort(byAge).map(told);
  }

  // What a comment is about, by its place. Where that is not in this terminal
  // (cleared, or laid out as something else at this width) it is about its words
  // alone, on rows far from any other's, so no two passages are taken for one.
  function aboutPlace({ selectedText, place }, read) {
    const range = findPassage(terminal, place, read());
    if (range) return { ...passageCommentContext(terminal, selectedText, range), place, lost: false };
    const lines = String(selectedText).split(/\r?\n/);
    const row = -100000 * ++ids;
    return {
      kind: 'selection',
      selectedText,
      selection: { start: { row, column: 0 }, end: { row: row + lines.length - 1, column: lines[lines.length - 1].length } },
      contextLines: lines.map((text, i) => ({ row: row + i, endRow: row + i, text })),
      targetRow: row,
      visualRange: null,
      place,
      lost: true,
    };
  }

  // After all that have a row.
  const aboutPage = ({ selectedText, page }) => ({ kind: 'page', selectedText, page, targetRow: 1e9, visualRange: null });

  // All that waits goes to another terminal, but what is too long to be sent.
  function give(most = 100000) {
    if (!setAside()) close({ focus: false, restore: true });
    disarm();
    const read = reading();
    const given = [];
    for (const one of [...queued].sort(byAge)) {
      placeOf(one, one.highlight, read, true);
      if (JSON.stringify(told(one)).length > most) continue;
      queued.splice(queued.indexOf(one), 1);
      dispose(one);
      given.push(told(one));
    }
    syncBar();
    return given;
  }

  // And comes from one.
  function accept(list) {
    const read = reading();
    for (const one of Array.isArray(list) ? list : []) {
      if (!one || typeof one.comment !== 'string' || !one.comment.trim() || typeof one.selectedText !== 'string') continue;
      const context = one.page ? aboutPage(one) : aboutPlace(one, read);
      queued.push(record(context, one.comment, marks.highlight(context.visualRange, { ruler: true })));
    }
    syncBar();
  }

  // This terminal's text is about to be written anew, or has been (`done`).
  function moving(done) {
    const read = reading();
    const all = writing ? [...queued, writing] : queued;
    for (const one of all) {
      const about = one === writing ? one.context : one;
      if (about.page) continue;
      if (!done) { placeOf(about, one.highlight, read, true); dispose(one); continue; }
      const context = aboutPlace(about, read);
      if (one === writing) one.context = context; else Object.assign(one, context);
      one.highlight = marks.highlight(context.visualRange, { ruler: true });
    }
    if (done && writing) writing.place();
  }

  function clear() {
    for (const comment of queued) dispose(comment);
    queued.length = 0;
    syncBar();
  }

  function discard() {
    close();
    clear();
  }

  // ---- the bar ----

  function ensureBar() {
    ensureStyles();
    if (bar) return bar;
    const el = document.createElement('div');
    el.className = 'terminal-comment-footer';
    const button = (text, onClick) => {
      const one = document.createElement('button');
      one.type = 'button';
      one.textContent = text;
      one.addEventListener('click', onClick);
      el.append(one);
      return one;
    };
    const count = button('', () => next());
    count.className = 'terminal-comment-footer-count';
    // Send belongs here because a queued batch can outlive every composer. The
    // composer's Enter still flushes, but that only reaches a batch you are
    // actively adding to; queue a few comments and walk away and Enter is nowhere,
    // which left Discard as the only control that still worked on the batch.
    const send = button('Send', () => flush());
    send.className = 'terminal-comment-footer-send';
    // Send's sibling: the same batch into the CLI input, unsubmitted, for the
    // user to finish (comment-ui's toPromptAction; the composer carries the chord).
    const toPrompt = button('To prompt', () => flush({ toPrompt: true }));
    toPrompt.title = toPromptAction(() => {}).title;
    button('Discard', () => discard());
    for (const type of ['mousedown', 'click', 'dblclick']) el.addEventListener(type, (e) => e.stopPropagation());
    const flush = (options) => {
      send.disabled = true; // guards a double click through the async send
      toPrompt.disabled = true;
      Promise.resolve(submit(options)).finally(() => { send.disabled = false; toPrompt.disabled = false; });
    };
    (host.barIn || document.body).append(el);
    bar = { el, count };
    return bar;
  }

  // In the window: at the terminal's top, or the bottom of a viewer's band that
  // covers it, as far as the window goes. For the host to say when that moved.
  function placeBar() {
    if (host.barIn) return;
    document.body.style.removeProperty('--at-comments-bottom');
    if (!bar) return;
    const under = host.top();
    bar.el.style.top = under ? `${Math.min(under + 10, window.innerHeight - 18 - bar.el.offsetHeight)}px` : '';
    const box = bar.el.getBoundingClientRect();
    if (box.top < window.innerHeight / 2) document.body.style.setProperty('--at-comments-bottom', `${box.bottom}px`);
  }

  function syncBar() {
    host.changed();
    if (!(queued.length > 0 || (writing && writing.queueMode)) || host.beside()) {
      if (bar) bar.el.remove();
      bar = null;
      placeBar();
      return;
    }
    const { count } = ensureBar();
    const waiting = pendingCount();
    count.textContent = `${waiting} comment${waiting === 1 ? '' : 's'}`;
    count.disabled = reachable() === 0;
    count.title = reachable() ? 'Open the next unsent comment' : '';
    placeBar();
  }

  // ---- sending ----

  const messageOf = (comments) => buildTerminalCommentBatchMessage(comments);

  // refused(why): says so where it was sent from.
  async function submit({ toPrompt = false, refused = host.toast } = {}) {
    const comments = pending();
    if (comments.length === 0) return;
    // Called from the composer's Enter (which already disabled its own button) and
    // not from a footer button anymore, so there's nothing here to toggle.
    try {
      const result = await host.send(messageOf(comments), { toPrompt });
      if (!result || !result.success) {
        refused((result && result.error) || 'Could not send comments');
        return;
      }
      finish(comments);
      host.toast(toPrompt
        ? 'In the prompt — finish and press Enter'
        : (comments.length === 1 ? 'Comment sent' : `${comments.length} comments sent`));
      focusTerminal();
    } catch (error) {
      refused(error && error.message ? error.message : 'Could not send comments');
    }
  }

  // The batch has reached the CLI: its composer, its marks and the hold on the
  // output go.
  function finish(comments) {
    close({ focus: false });
    for (const comment of comments) dispose(comment);
    queued.length = 0;
    syncBar();
    clearSelection();
    host.release('comment-batch-sent');
  }

  // ---- the composer ----

  function placeBubble(bubble, anchorX, anchorY) {
    const margin = 14;
    // The composer belongs to the terminal, so it opens below an open viewer band
    // rather than under it — the band is an overlay, and a bubble tucked behind it
    // is a bubble you can't type into. Capped so a full-screen band can't push it
    // off the bottom; dragging is left alone, that's the user's own placement.
    // Beside a view's document no band is over the terminal.
    // Below the bar too, where that is at the top.
    const minTop = Math.min(
      Math.max(margin, (bar ? bar.el.getBoundingClientRect().bottom : host.top()) + 6),
      Math.max(margin, window.innerHeight - margin - 120),
    );
    bubble.style.left = `${Math.max(margin, Math.min(anchorX, window.innerWidth - margin - 420))}px`;
    bubble.style.top = `${Math.max(minTop, anchorY + 18)}px`;

    requestAnimationFrame(() => {
      if (!bubble.isConnected) return;
      const rect = bubble.getBoundingClientRect();
      let left = rect.left;
      let top = rect.top;
      if (rect.right > window.innerWidth - margin) {
        left = Math.max(margin, window.innerWidth - margin - rect.width);
      }
      if (rect.bottom > window.innerHeight - margin) {
        top = Math.max(minTop, anchorY - rect.height - 12);
      }
      bubble.style.left = `${left}px`;
      bubble.style.top = `${top}px`;
    });
  }

  // restore: an edit of one that waits is given up, and that one waits on.
  function close({ focus = true, restore = false } = {}) {
    if (!writing) return;
    const was = writing;
    writing = null;
    openToken += 1;
    if (restore && was.was) {
      Object.assign(was.was, was.context, { highlight: was.highlight }); // moved since, perhaps
      was.highlight = null;
      enqueue(was.was, was.queueIndex);
    }
    was.end();
    dispose(was);
    if (!was.elsewhere) clearSelection();
    if (focus) focusTerminal();
    syncBar();
    host.engaged(); // comment closed — re-arm the idle thaw if still bare-frozen
  }

  // was, queueIndex: the comment that waited and is edited, and its place.
  function write({ context, highlight, anchorX, anchorY, comment = '', seedFrom, queueMode = false, queueIndex = null, was = null }) {
    // The composer anchors to on-screen rows — hold the view still while it's up.
    host.holdForWriting();
    disarm();
    ensureStyles();
    const bubble = document.createElement('div');
    bubble.className = 'terminal-comment-bubble';

    // Enter always sends; queueing happens by moving away from the composer. So the
    // primary flushes everything — this comment plus anything already queued.
    // Beside a view's document, or a review's page, that takes what waits
    // there too.
    const waiting = queued.length + host.othersWaiting();
    // Two exits: Escape backs out of the session (a revisited queued comment
    // survives as its mark); Discard destroys the comment — the typed draft,
    // and on a revisit the queued original too. Same grammar as the md bubble.
    const cancel = () => close({ restore: true });
    // Shared composer (comment-ui), dark variant so it sits on the terminal bubble.
    // The bubble, positioning, outside-click and queue/draft stay terminal-local;
    // only the textarea + buttons come from the shared piece.
    const composer = createComposer({
      theme: 'dark',
      quote: context.lost || context.page ? context.selectedText : '', // no mark to show what it is on
      anchorLabel: context.page ? context.page.title : '',
      placeholder: 'Comment...',
      seed: comment,
      seedFrom,
      rows: 3,
      onCancel: cancel,
      onInput: () => syncBar(),
      actions: [
        { label: 'Discard', onClick: () => close() },
        { label: waiting > 0 ? `Send all (${waiting + 1})` : 'Send', primary: true, title: 'Enter', onClick: () => send() },
        toPromptAction(() => send({ toPrompt: true })),
      ],
    });
    composer.textarea.spellcheck = true;
    const grip = document.createElement('div');
    grip.className = 'terminal-comment-drag';
    grip.title = 'Drag to move';
    makeBubbleDraggable(bubble, grip);
    bubble.append(grip, composer.root);
    for (const type of ['mousedown', 'click', 'dblclick', 'keydown']) bubble.addEventListener(type, (e) => e.stopPropagation());

    openToken += 1;
    const token = openToken;
    const onOutside = (e) => {
      if (openToken !== token || bubble.contains(e.target)) return;
      if (bar && bar.el.contains(e.target)) return;
      if (hint && hint.contains(e.target)) return;
      if (!setAside()) close({ focus: false, restore: true });
    };
    // A press in a page of the web viewer (a review beside the terminal in
    // the three columns) is the page's process's, and reaches this document
    // only as the composer losing the keyboard to the page's element: that is
    // the press outside.
    const onPageFocus = (e) => {
      if (!bubble.contains(e.target)) return;
      setTimeout(() => {
        const active = document.activeElement;
        if (active && active.tagName === 'WEBVIEW') onOutside({ target: active });
      }, 0);
    };
    const onKey = (e) => {
      if (openToken !== token || e.key !== 'Escape') return;
      e.preventDefault();
      cancel();
    };
    writing = {
      highlight, context, queueMode, queueIndex, was,
      text: () => composer.textarea.value,
      place: () => placeBubble(bubble, ...anchorOf(writing.context)),
      end() {
        bubble.remove();
        document.removeEventListener('focusout', onPageFocus, true);
        document.removeEventListener('pointerdown', onOutside, true);
        document.removeEventListener('keydown', onKey, true);
      },
    };
    host.engaged(); // a comment is now open — disarm the idle auto-thaw
    document.body.appendChild(bubble);
    host.raise(bubble);
    placeBubble(bubble, anchorX, anchorY);
    // Listening starts now, not a tick later: a deferred start left a gap (a
    // tick behind a busy main thread can be tens of ms) in which a click away
    // went unseen and the bubble stayed up. The gesture that opened the bubble
    // cannot close it: a listener added during an event's dispatch does not
    // see that event.
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('focusout', onPageFocus, true);
    document.addEventListener('keydown', onKey, true);

    const send = async ({ toPrompt = false } = {}) => {
      const about = writing ? writing.context : context; // moved since, perhaps
      const text = composer.textarea.value.trim();
      if (composer.primaryButton.disabled) return;
      // An empty box is no comment, but "Send all" still means the queued ones:
      // flush them and let the empty draft close with the batch (the md
      // viewer's rule). Empty with nothing queued has nothing to send.
      if (!text && queued.length === 0) return;
      composer.primaryButton.disabled = true; // also guards against a double Enter
      const notSent = () => { if (writing) composer.primaryButton.disabled = false; }; // still open

      if (await host.sendWithOthers({ toPrompt })) { notSent(); return; }

      // If earlier comments were queued (by moving away from them), flush the
      // whole batch with this one; otherwise send this one alone.
      if (queued.length > 0) {
        await submit({ toPrompt });
        notSent();
        return;
      }
      try {
        const result = await host.send(buildTerminalCommentMessage({ ...about, comment: text }), { toPrompt });
        if (!result || !result.success) {
          host.toast((result && result.error) || 'Could not send comment');
          notSent();
          return;
        }
        close();
        host.release('comment-sent');
        host.toast(toPrompt ? 'In the prompt — finish and press Enter' : 'Comment sent');
      } catch (error) {
        host.toast(error && error.message ? error.message : 'Could not send comment');
        notSent();
      }
    };

    syncBar();
    composer.focus();
  }

  // What a waiting comment is about, without the rest of its record.
  function contextOf({ id, createdAt, comment, highlight, ...context }) {
    return context;
  }

  function edit(comment) {
    const queueIndex = queued.indexOf(comment);
    if (queueIndex === -1) return;
    queued.splice(queueIndex, 1);
    const { highlight } = comment;
    comment.highlight = null;
    const box = host.rowBox(comment.targetRow);
    write({
      context: contextOf(comment),
      highlight,
      // At home the editor keeps to the window's right, clear of the passage;
      // beside a view's document it opens under its passage, on the passage's
      // own side.
      anchorX: host.beside() && box ? Math.max(14, box.left + 16) : Math.max(14, window.innerWidth - 360),
      anchorY: box ? box.top : window.innerHeight / 2,
      comment: comment.comment,
      queueMode: true,
      queueIndex,
      was: comment,
    });
  }

  // Under the passage's last row, in from the left edge of the rows it is in
  // (the terminal's at home, a side's beside a view's document).
  function anchorOf(context) {
    const endRow = getSelectionEndRow(context.visualRange || context.selection);
    const box = host.rowBox(endRow == null ? context.targetRow : endRow);
    const rect = box || host.textBox();
    return [Math.max(14, rect.left + 16), box ? box.top : rect.top + 20];
  }

  function writeOnSelection({ comment = '', seedFrom } = {}) {
    const context = selectionCommentContext(terminal) || armed;
    if (!context) return;
    clearSelection();
    if (!setAside()) close({ focus: false, restore: true });
    disarm();
    const [anchorX, anchorY] = anchorOf(context);
    write({
      context,
      // Ruler tick from the moment a comment is being written: this highlight is
      // handed to the queued draft if the composer is left, so the mark and the
      // unsent work have the same lifetime.
      highlight: marks.highlight(context.visualRange, { ruler: true }),
      anchorX,
      anchorY,
      comment,
      seedFrom,
      queueMode: queued.length > 0,
    });
  }

  // A comment on a web page's text, in a box that is in the page. It is written,
  // left and sent as one on output is; end() takes the box away.
  function writeElsewhere({ selectedText, page }, end) {
    if (!setAside()) close({ focus: false, restore: true });
    let said = '';
    const own = {
      highlight: null, context: aboutPage({ selectedText, page }), queueMode: queued.length > 0, queueIndex: null, was: null,
      text: () => said,
      place() {},
      end,
      elsewhere: true,
    };
    writing = own;
    syncBar();
    const isHere = () => writing === own;
    return {
      others: queued.length,
      typed(text) { if (isHere()) { said = text; syncBar(); } },
      leave() { if (isHere() && !setAside()) close({ focus: false }); },
      drop() { if (isHere()) close({ focus: false }); },
      async send(options) { if (isHere()) await submit(options); },
    };
  }

  return {
    marks,
    // Of the comments on output, which hold it. One on a page does not.
    isWriting: () => !!writing && !writing.elsewhere,
    isArmed: () => !!hint,
    armedSelection,
    waiting: () => queued.filter((comment) => !comment.page).length,
    pendingCount,
    reachable,
    pending,
    writeElsewhere,
    messageOf,
    say,
    give,
    accept,
    moving,
    scheduleHint,
    showHint,
    disarm,
    takesKeysFrom,
    onKeydown,
    clearSelection,
    next,
    submit,
    finish,
    discard,
    close,
    syncBar,
    placeBar,
  };
}

module.exports = { createPausePill, createTerminalComments };
