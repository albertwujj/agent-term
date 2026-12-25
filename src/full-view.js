// The markdown viewer's full-screen views: a table alone, or the whole
// document in one column. The column is where a document is worked on, the
// terminal either side of it (terminal-dock.js), three columns on the
// screen: a table alone has the terminal under it and is left for the
// column, and so is an expanded image. (A review has the same three
// columns, the page in the middle: web-column-view.js.)
//
// Either way the page's own elements are what is shown, not a copy of them:
// the viewer's scroll element takes the screen, the right page goes, and the
// left page's article scrolls where the spread turned. The comment and edit
// code therefore runs on the same elements and the same state as on the
// page, and what is queued or pending in one view is there in the other.
//
// The column is the article as it is, at a page's measure in the middle of
// the screen: a spread's pages are as wide as the window makes them, and a
// reader who wants one long page to scroll has it here.
//
// For a table, a stylesheet keyed to the table's anchor id hides everything
// in the article but the table and what is said about it (queued comments,
// edit notes, threads, the open composer).
//
// On the page a comment's unit is the block, and what is said about a block
// rests under it. Here the block is the whole screen and the unit is the
// cell, and under the table is screens away from most of its cells. So what
// is said about a cell is shown at the cell: at rest as a mark in the cell's
// corner (a spreadsheet's, and the viewer's own mark, which the page's
// tables wear too), which says it to a resting pointer; opened, by a click
// on the cell, in a gap under the cell's row, from the cell's column (the
// viewer's syncCellGaps). A gap rather than a spreadsheet's floating box:
// it covers no cell, needs no grip to pull it aside, and what the agent has
// asked back can stand open in it. The bar counts what is the user's to act
// on and steps through it. An edit is typed in the cell itself; its note is
// the one thing docked, at the bottom edge, as a sheet's formula bar is
// docked while a cell is edited in place. Only what is about the whole
// table still rests under it, and a comment on the whole table floats. The
// page's own tables show a cell's notes the same way, by the same pass.

const VIEW_CLASS = 'md-full-view'; // either view
const FOCUS_CLASS = 'md-table-focus'; // a table alone
const COLUMN_CLASS = 'md-column-focus'; // the document in one column
// How long a view left for another document waits for that document's view
// before the terminal is given its own size back: a file read and a frame.
const FOLLOWING_VIEW_MS = 1200;
// The shell's key handlers (viewer chords, the terminal's Esc) stand down
// while anything owns the screen; the image viewer's panel carries it too.
const SURFACE_CLASS = 'at-fullscreen-surface';
const { raiseAll } = require('./top-layer');
const { PAGE_LEAST, PAGE_WIDTH } = require('./terminal-dock');
const MOD_CLICK = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || '') ? '\u2318-click' : 'Ctrl-click';
// What the reader is told each view is, on every button that goes to it:
// the document's two pages side by side, the document in one column with
// the terminal either side, and one table alone with the terminal under it.
// Each is named for what is on the screen. The column's view was 'Single column' until
// 2026-12-08, the document's own count, on a screen that shows three: the
// terminal's scrollback, the document, the terminal. (In a window too
// narrow for both of the terminal's it has one, and the name stays.) The
// terminal alone is no button's since 2026-12-11: a press on a bar goes
// there (bindViewBar), and the bar's hint says so.
const VIEW_NAMES = { pages: 'Two columns', column: 'Three columns', table: 'Table only' };
// A button that goes to a view wears the view's sign, where it wore its
// name (until 2026-12-07): an open book for the two pages that turn, a
// frame in three panes, the middle the widest, for the three (a page
// between two loose strokes until 2026-12-09, which read as stray marks
// beside the closed shapes of the rest), a grid for a table alone. Words
// in a row of buttons were a line to read at each glance; a sign is found
// where it was last time. The name is still the button's (aria-label) and
// the first words of its hint. Drawn on a 16 by 16 grid in the ink of the
// button they are on. (The terminal alone had a prompt in a frame, on the
// column's button out, until 2026-12-11.)
const VIEW_SIGNS = {
  pages: '<path d="M8 4.2C6.6 3.2 4.6 2.8 1.8 3v9.6c2.8-.2 4.8.2 6.2 1.2 1.4-1 3.4-1.4 6.2-1.2V3c-2.8-.2-4.8.2-6.2 1.2zM8 4.2v9.6"/>',
  column: '<rect x="1.5" y="2.5" width="13" height="11" rx="2"/><path d="M5 2.5v11M11 2.5v11"/>',
  table: '<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M1.5 6.5h13M6 2.5v11"/>',
};
function viewSign(view) {
  return '<svg class="at-view-sign" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" '
    + `stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${VIEW_SIGNS[view] || ''}</svg>`;
}
// button, as one that goes to `view`: its sign, after an arrow where it
// goes back to the view this one was opened over, and its name.
function signViewButton(button, view, { back = false } = {}) {
  // The band's own bar wears signs before any view has been opened.
  ensureStyles();
  button.innerHTML = (back ? '<span class="at-view-back" aria-hidden="true">\u2190</span>' : '') + viewSign(view);
  button.setAttribute('aria-label', VIEW_NAMES[view]);
  button.dataset.view = view;
  return button;
}
// A view's bar is pressed as the band's is (viewer-band.js, onBarClick): off
// its buttons, a click leaves for the terminal alone and a modifier-click
// for the split (the two pages over the terminal), whichever view the bar
// is under. So a view needs no button out to the terminal, and the
// modifier is not what the column's button to the two pages already does.
// Under the pointer the bar lightens and says both at its right end, a
// beat after the pointer arrives; the system's tooltip takes a second. A
// press takes the keyboard from nothing. hint: the element the words are
// written in. onBar(event): the press.
const BAR_HINT_DELAY_MS = 150;
const BAR_WORDS = `Click: terminal only \u00b7 ${MOD_CLICK}: split view`;
function bindViewBar(bar, hint, { onBar, words = BAR_WORDS } = {}) {
  let timer = 0;
  const onButton = (target) => !!(target && target.closest && target.closest('button'));
  // A press reaches the bar after its button has acted, and a button may
  // have drawn itself again meanwhile (a table's button out is signed anew
  // as the view swaps back to the column): the sign that was pressed is
  // then out of the document, with no button over it, and the press read
  // as the bar's own left for the terminal. The way the press came, fixed
  // as it began, still has the button in it.
  const pressedButton = (event) => (typeof event.composedPath === 'function'
    ? event.composedPath().some((el) => el.tagName === 'BUTTON')
    : onButton(event.target));
  const cold = () => {
    clearTimeout(timer);
    timer = 0;
    bar.classList.remove('md-bar-hot');
    if (hint) hint.classList.remove('on');
  };
  bar.classList.add('md-view-bar');
  bar.addEventListener('pointermove', (event) => {
    if (onButton(event.target)) { cold(); return; }
    bar.classList.add('md-bar-hot');
    if (!hint || hint.classList.contains('on') || timer) return;
    hint.textContent = words;
    timer = setTimeout(() => { timer = 0; hint.classList.add('on'); }, BAR_HINT_DELAY_MS);
  });
  bar.addEventListener('pointerleave', cold);
  bar.addEventListener('mousedown', (event) => { if (!onButton(event.target)) event.preventDefault(); });
  bar.addEventListener('click', (event) => {
    if (pressedButton(event)) return;
    event.stopPropagation();
    cold();
    if (typeof onBar === 'function') onBar(event);
  });
  // A double click is two clicks, the first of which has left the view.
  bar.addEventListener('dblclick', (event) => {
    if (pressedButton(event)) return;
    event.preventDefault();
    event.stopPropagation();
  });
}
function viewBarHint() {
  const hint = document.createElement('span');
  hint.className = 'md-full-view-hover';
  return hint;
}

// macOS animates a window into and out of full screen, and Chromium can be
// asked for one of the two at a time. Told to leave while the window is still
// animating in, it lets the window go back but never tells the page, which
// then believes it is leaving for good: its next full screen is the page's
// alone, in a window that is not, and ends with whatever next makes the two
// compare notes. So the view asks for nothing while the window it moved is
// still moving. Main says when each animation ends (renderer.js relays it as
// 'at-window-fullscreen'); where nothing says, a length they stay under does.
const WINDOW_ANIMATES = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || '');
const ANIMATION_MS = 900;
const ANIMATION_UNREPORTED_MS = 3000; // an end main never reported
// Where a view fills the window and leaves the window as it is (preload.js,
// viewsFillWindow), none of that is asked of the window: the view's element
// goes into the page's own top layer, as a popover, over everything in the
// window as a full-screen element is over everything on the screen. It is
// there at once, cannot be refused, and comes out without leaving the
// document. (Electron can keep an element's full screen inside the window,
// disableHtmlFullscreenWindowResize, but a window made full screen by the
// user after such a view never grants the next one.)
const fillsWindow = (el) => typeof window !== 'undefined' && !!(window.pty && window.pty.viewsFillWindow)
  && typeof el.showPopover === 'function';

function cssString(value) {
  return String(value == null ? '' : value).replace(/["\\]/g, '\\$&');
}

// The rules that pick one table out of the article. Kept as a stylesheet, not
// as classes on the elements: the article is rebuilt on every render, and
// what rests under a block is put there by many hands.
function tableFocusRules(anchorId) {
  const id = cssString(anchorId);
  const T = `[data-md-anchor-id="${id}"]`;
  const article = `.${FOCUS_CLASS} .md-spread-pane.primary .md-viewer-body`;
  // The table, the blocks it is nested in, and what rests under it.
  const keep = `:is(${T}, :has(${T}), [data-md-comment-anchor-id="${id}"], `
    + `.md-pending-note-mark[data-md-hunk-key="${id}"], ${T} ~ .md-editing-strip, ${T} ~ .md-runbook-notice, `
    + `.md-cell-gap-layer)`;
  const under = `:is([data-md-comment-anchor-id="${id}"], .md-pending-note-mark[data-md-hunk-key="${id}"], `
    + `${T} ~ .md-editing-strip, ${T} ~ .md-runbook-notice)`;
  const dock = `:is(.md-editing-strip, .md-runbook-notice)`;
  return `
    ${article} > :not(${keep}),
    ${article} :has(${T}) > :not(${keep}) { display: none !important; }
    /* A quote or list item the table sits in: its box goes, and with a zero
       font so does any text of its own beside the table. */
    ${article} :has(${T}) {
      display: block !important; margin: 0 !important; padding: 0 !important;
      border: 0 !important; background: none !important; box-shadow: none !important;
      outline: 0 !important; list-style: none !important; animation: none !important;
      max-width: none !important; font-size: 0 !important; line-height: 0 !important;
    }
    ${article} ${T} {
      width: 100%; margin: 0; table-layout: fixed;
      border-collapse: separate; border-spacing: 0;
      border-top: 1px solid #d8dee6; border-left: 1px solid #d8dee6;
      background-color: #f9fafb; color: #111827;
      font: 15px/1.5 system-ui, sans-serif;
    }
    ${article} ${T}.md-comment-target-active { background-color: rgba(250, 204, 21, 0.2); }
    ${article} ${T}.md-sealed {
      padding: 0; border: 1.5px solid rgba(100, 116, 139, 0.55); border-radius: 0;
    }
    ${article} ${T} :is(th, td) {
      padding: 8px 12px; border: 0;
      border-right: 1px solid #d8dee6; border-bottom: 1px solid #d8dee6;
    }
    ${article} ${T} thead { position: sticky; top: 0; z-index: 4; cursor: auto; background: #e3e8ef; }
    /* A header cell's notes open under the header row, which then scrolls
       with the table: held at the top, its gap would stay there too. */
    ${article} ${T} thead:has(tr.md-row-gap) { position: static; }
    ${article} ${T} tr.md-row-gap > :is(th, td) { padding-bottom: calc(8px + var(--md-row-gap, 0px)); }
    ${article} ${T} th { text-align: start; }
    ${article} ${T} th:not(.md-comment-target-active) { background-color: transparent; }
    ${article} ${T} img { max-width: 100%; height: auto !important; }
    ${article} ${T} code { padding: 1px 3px; border-radius: 3px; background: #e2e8f0; }
    ${article} ${T} a { color: #1d4ed8; }
    /* What rests under the table keeps a reading width and its place on
       screen while the table scrolls sideways; the sizes are the page's, in
       pixels, since a block the table is nested in has no font to scale. */
    ${article} ${under} {
      position: sticky; left: 16px; box-sizing: border-box;
      width: min(760px, 100vw - 32px); font-size: 17px; line-height: 1.62;
    }
    ${article} ${under}:is(.md-thread-resolved-line, .md-thread-waiting-line, .md-pending-note-mark, .md-queued-comment-mark) {
      font-size: 12.6px; line-height: 1.5;
    }
    ${article} ${under}:is(.md-thread-card, .md-queued-comment-card) { font-size: 13.6px; }
    ${article} ${under}.md-runbook-notice { font-size: 13px; line-height: 1.4; }
    ${article} ${under}.md-resolved-item { width: min(742px, 100vw - 50px); }
    /* The edit's note stays on screen. */
    ${article} ${under}${dock} {
      bottom: 8px; z-index: 3;
      box-shadow: 0 6px 18px rgba(15, 23, 42, 0.18);
    }
    /* A comment on the whole table floats over it: the viewer sets left and
       top. A cell's composer lies in its row's gap (below). */
    ${article} ${under}.md-comment-card {
      position: absolute; left: 16px; top: 0; z-index: 3;
      width: min(440px, 100vw - 32px); margin: 0 !important;
      box-shadow: 0 10px 28px rgba(15, 23, 42, 0.26);
    }
    ${article} ${T} + ${under}, ${article} ${T} + .md-keep-spacer + ${under} { margin-top: 12px; }
    /* A cell's notes lie in the gap under its row (the viewer's
       syncCellGaps sets left, top and width); they go where the table goes. */
    ${article} ${under}.md-in-gap { position: absolute; z-index: 2; box-shadow: none; }
    ${article} ${under}.md-comment-card.md-in-gap { box-shadow: 0 1px 4px rgba(15, 23, 42, 0.16); }
    ${article} .md-in-gap .md-card-grip { display: none; }
  `;
}

// The column's frame and sheet. FRAME is the ground the terminal's sides
// have round their own sheets, FRAME_OVER the strip that names a side and
// FRAME_UNDER what a side counts its foot from (src/terminal-dock.js:
// --at-side-strip, STRIP, FRAME_UNDER), so the three sheets are in one
// frame; test/e2e/md-column-terminal.mjs holds the two files to each other.
// Under the sheet the frame is a little deeper than over it: a sheet set
// evenly in a frame looks low in it, and under this one is a dark bar.
const FRAME = '#e7eaf0';
const FRAME_OVER = 18;
const FRAME_UNDER = 22;
const SHEET = '#f9fafb';
const SHEET_PAD_TOP = 36;
const SHEET_PAD_SIDE = 48;
// SHEET_PAD_SIDE as a share of the sheet at its measure, 680 pixels.
const SHEET_PAD_SHARE = 7.06;

function ensureStyles() {
  if (document.getElementById('md-full-view-style')) return;
  const style = document.createElement('style');
  style.id = 'md-full-view-style';
  style.textContent = `
    /* Fixed, for where full screen is refused: the view then fills the
       viewer's band. Full screen itself needs none of it. In the window's
       top layer (a popover) it is the box that fills the window, and the
       sizes, edges and ink a popover is given by default are taken off. */
    .md-viewer-scroll.${VIEW_CLASS} {
      position: fixed; inset: 0; z-index: 10001;
      display: flex; flex-direction: column;
      width: auto; height: auto; margin: 0; border: 0; padding: 0; color: inherit;
      background-color: #eef1f5; transition: none; outline: none;
    }
    .${VIEW_CLASS}::backdrop { background: #eef1f5; }
    /* Filling the window, a view begins where the band does, under the
       session's bar: the pinned prompt and the hue line under it stay over
       every view (--at-view-top, index.html). Its backdrop would cover
       them, and has nothing to cover: the view is the window under them. */
    .md-viewer-scroll.${VIEW_CLASS}:popover-open { top: var(--at-view-top, 0px); }
    .${VIEW_CLASS}:popover-open::backdrop { background: none; }
    .${VIEW_CLASS} > .md-spread-layout {
      display: block; flex: 1 1 auto; min-height: 0; height: auto; padding: 0;
    }
    .${VIEW_CLASS} .md-spread-pane.secondary,
    .${VIEW_CLASS} .md-recap-veil,
    .${VIEW_CLASS} .md-bottom-spacer,
    .${VIEW_CLASS} .md-keep-spacer { display: none !important; }
    .${VIEW_CLASS} .md-spread-pane.primary {
      height: 100%; padding: 0; overflow: visible; isolation: auto;
    }
    .${VIEW_CLASS} .md-spread-pane.primary::before { content: none; }
    .${VIEW_CLASS} .md-spread-pane.primary > .md-page-viewport {
      height: 100% !important; overflow: auto; overscroll-behavior: contain;
    }
    /* A table: as wide as the screen, and no narrower than its columns can
       be read at: past that it scrolls sideways. */
    .${FOCUS_CLASS} .md-spread-pane.primary .md-viewer-body {
      box-sizing: border-box; width: auto; max-width: none; min-height: 0;
      min-width: calc(var(--md-table-columns, 1) * 8rem + 32px);
      margin: 0; padding: 0 16px 12px;
      position: relative; /* what the composer's left and top count from */
    }
    /* The column: the article at a page's measure (its own max-width, less
       the wider margins here), in the middle of the screen, on a sheet as a
       page is. Narrowed between the terminal's sides (src/terminal-dock.js,
       PAGE_LEAST), its margins narrow with it, so the sheet keeps its
       shape: a share of the sheet, the share they are of it at its measure.
       The room under its end lets the last paragraph come up to the
       middle, where one asked for is put. */
    .${COLUMN_CLASS} .md-spread-pane.primary .md-viewer-body {
      max-width: calc(66ch + 56px); min-height: 100%;
      padding: ${SHEET_PAD_TOP}px min(${SHEET_PAD_SIDE}px, ${SHEET_PAD_SHARE}%) 45vh;
      background: ${SHEET};
    }
    /* The frame round the column: the ground is the one the terminal's
       sides have round their sheets (src/terminal-dock.js,
       --at-side-strip), and the sheet stops short of the top and of the
       bar, so the frame runs over it and under it from one side to the
       other and the three sheets lie in it. Over the sheet the frame is as
       deep as the strip that names a side, so the three tops are level;
       under it the terminal's sheets stop a row or more higher (the dock
       says why). No line is drawn anywhere: the sheet is the lightest
       thing there, and its edge is the step to the ground. */
    .md-viewer-scroll.${VIEW_CLASS}.${COLUMN_CLASS} { background-color: ${FRAME}; }
    .${COLUMN_CLASS}::backdrop { background: ${FRAME}; }
    .${COLUMN_CLASS} > .md-spread-layout {
      box-sizing: border-box; padding: ${FRAME_OVER}px 0 ${FRAME_UNDER}px;
    }
    /* A line the sheet's edge runs through is cut by it, and nothing is
       laid over the words there: a line cut is what says the page goes on,
       and every word in sight has its whole ink. (The words were faded into
       the sheet at its edges for a day, 2026-12-07: a line being read at an
       edge was the one made hard to read.) */
    /* Room for the scrollbar on both sides, so the column's middle is the
       screen's. */
    .${COLUMN_CLASS} .md-spread-pane.primary > .md-page-viewport { scrollbar-gutter: stable both-edges; }
    /* The edit's note stays on screen while its block runs under the fold. */
    .${COLUMN_CLASS} .md-viewer-body > .md-editing-strip {
      position: sticky; bottom: 8px; z-index: 3;
      box-shadow: 0 6px 18px rgba(15, 23, 42, 0.18);
    }
    /* The column with the terminal beside it (src/terminal-dock.js puts its
       sides in the slot and says how wide they are): three columns over the
       bar, the document's between the terminal's. Before the terminal comes,
       and on a screen with no room for it, the document has all three. The
       document's keeps its least width (src/terminal-dock.js, PAGE_LEAST)
       while the window is still on its way to the screen the sides were
       counted for. With no room beside it the terminal is under the
       column, across the view, in the share of its height the dock says
       (--at-terminal-under). */
    .md-viewer-scroll.${VIEW_CLASS}.${COLUMN_CLASS} {
      display: grid;
      grid-template-columns:
        minmax(0, var(--at-terminal-left, 0px))
        minmax(min(100%, ${Math.ceil(PAGE_WIDTH * PAGE_LEAST)}px), 1fr)
        minmax(0, var(--at-terminal-right, 0px));
      grid-template-rows: minmax(0, 1fr) minmax(0, var(--at-terminal-under, 0px)) auto;
    }
    .${COLUMN_CLASS} > .md-spread-layout { grid-column: 2; grid-row: 1; min-width: 0; }
    .${COLUMN_CLASS} > .md-full-view-bar { grid-column: 1 / -1; grid-row: 3; }
    .${COLUMN_CLASS} > .md-full-view-terminal { display: contents; }
    .${COLUMN_CLASS} > .md-full-view-terminal > .at-terminal-side.under { grid-column: 1 / -1; grid-row: 2; }
    /* A table alone with the terminal under it: the table has the view's
       whole width, which is what it is opened for, and the half of its
       height over the bar, where it scrolls; the terminal has the other
       half, as wide (src/terminal-dock.js, planUnder, which says when it
       is there: --at-terminal-under). Half and not the band's golden share: the
       terminal is where the table is talked about, and a third of the
       height held too few of its rows. Before the terminal comes, and in a
       view with no room for it, the table has all of it. The ground is the
       frame's, as the column's is: the terminal's sheet lies in it. */
    .md-viewer-scroll.${VIEW_CLASS}.${FOCUS_CLASS} {
      display: grid; background-color: ${FRAME};
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: minmax(0, 1fr) minmax(0, var(--at-terminal-under, 0px)) auto;
    }
    .${FOCUS_CLASS}::backdrop { background: ${FRAME}; }
    .${FOCUS_CLASS} > .md-spread-layout { grid-column: 1; grid-row: 1; min-width: 0; }
    .${FOCUS_CLASS} > .md-full-view-terminal {
      grid-column: 1; grid-row: 2; min-height: 0; display: grid;
      grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr);
    }
    .${FOCUS_CLASS} > .md-full-view-bar { grid-column: 1; grid-row: 3; }
    .md-full-view-terminal:empty { display: none; }
    /* 32 px: buttons of 23 with 4.5 above and below. (39 until 2026-12-09,
       a band heavier than its few buttons.) The session's hue is a line
       along its top, as along the band's (viewer-band.js, .vb-bar), so the
       pages and the three columns have one bar; drawn in the bar's own top
       pixel, it moves neither the bar nor its buttons. */
    .md-full-view-bar {
      display: flex; align-items: center; flex: 0 0 auto; gap: 10px;
      min-height: 26px; padding: 4.5px 10px; background: #30343c; color: #f0f2f5;
      box-shadow: inset 0 1px 0 var(--at-hue, rgba(100, 116, 139, 0.85));
      font: 13px system-ui, sans-serif;
    }
    .md-full-view-bar .md-bar-hint { padding: 0 2px; font-size: 13px; }
    /* A bar that is pressed (bindViewBar): the pointer says so, the bar
       lightens under it, and what a press does is at its right end. */
    .md-view-bar { cursor: pointer; user-select: none; }
    .md-view-bar.md-bar-hot { background: #3a3f48; }
    .md-full-view-hover {
      display: none; flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;
      padding: 0 2px; color: #f2f4f7; font-size: 12px; font-weight: 500; white-space: nowrap;
      pointer-events: none;
    }
    .md-full-view-hover.on { display: block; }
    /* The document's name (the viewer writes it): its end is what tells one
       document from another, so that is the end kept when it is cut. */
    /* In a bar too narrow for all of it the name gives way first, then the
       words of a held terminal; what waits to be sent is never cut or
       folded onto a second line. */
    .md-full-view-title {
      flex: 0 1000 auto; min-width: 3em; overflow: hidden; white-space: nowrap;
      text-overflow: ellipsis; direction: rtl; text-align: left;
      padding: 0 2px; color: #c3c8d0; font-size: 12px;
    }
    .md-full-view-space { flex: 1 1 auto; }
    .md-full-view-pending { display: flex; flex: 0 0 auto; align-items: center; gap: 8px; white-space: nowrap; }
    .md-full-view-pending[hidden] { display: none; }
    /* The terminal's output is held (setTerminal): said at the bar's end,
       under the terminal's last rows, where what is held would have come.
       A rule parts it from what is waiting to be sent. */
    .md-full-view-paused {
      display: flex; flex: 0 1 auto; min-width: 0; align-items: center; gap: 8px; white-space: nowrap;
      padding-right: 12px; border-right: 1px solid #4b515b; color: #dbe6fb;
    }
    .md-full-view-paused > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .md-full-view-paused > button { flex: 0 0 auto; }
    .md-full-view-paused[hidden] { display: none; }
    .md-full-view-paused::before {
      content: ''; flex: 0 0 auto; width: 7px; height: 7px; border-radius: 50%; background: #8ab4f8;
    }
    /* A line of a set height: a sign from another font (the copy button's,
       the close's) would make its button taller than the rest by its own
       font's line. A button keeps its width while the name is cut: one
       that could give way gives a fraction of a pixel, which is enough to
       fold a label of two words onto two lines and make the bar taller. */
    .md-full-view-bar button {
      flex: 0 0 auto; white-space: nowrap;
      padding: 3px 9px; border: 1px solid #696f79; border-radius: 4px;
      background: #454b55; color: inherit; cursor: pointer; font: inherit; line-height: 15px;
    }
    .md-full-view-bar button:hover { background: #565e6a; }
    .md-full-view-bar button[hidden] { display: none; }
    /* A view's sign on a button that goes to it (viewSign): as tall as the
       button's line here, a size smaller in the band's own bar. */
    .at-view-sign { display: block; flex: 0 0 auto; width: 15px; height: 15px; }
    .vb-bar .at-view-sign { width: 14px; height: 14px; }
    /* The band's bar at full is this bar (src/viewer-band.js): its signs
       are this bar's size. */
    .vb-shell.vb-full:not(.hidden) .vb-bar .at-view-sign { width: 15px; height: 15px; }
    .vb-shell.vb-full:not(.hidden) .vb-btn:has(> .at-view-sign) { gap: 5px; }
    .vb-shell.vb-full:not(.hidden) .vb-btn:has(> .at-view-sign):not(:has(> .at-view-back)) { padding: 3px 8px; }
    .md-full-view-bar button:has(> .at-view-sign):not([hidden]) { display: inline-flex; align-items: center; gap: 5px; }
    .md-full-view-bar button:has(> .at-view-sign):not(:has(> .at-view-back)) { padding: 3px 8px; }
    /* The band's own buttons, here while the view is over its bar: at this
       bar's size, over the band's rules for each of them. */
    .md-full-view-bar button.vb-btn {
      width: auto; height: auto; padding: 3px 9px; font: inherit; line-height: 15px;
      background: #454b55; border-color: #696f79; color: inherit;
    }
    .md-full-view-bar button.vb-btn:hover { background: #565e6a; }
    .md-full-view-bar button.md-full-view-count { border-color: transparent; background: none; }
    .md-full-view-bar button.md-full-view-count:hover { background: #454b55; }
    .md-full-view-bar button.md-full-view-send { border-color: #2c974b; background: #1f883d; }
    .md-full-view-bar button.md-full-view-send:hover { background: #2c974b; }
    /* The floating composer's grip, as on the terminal's bubble. */
    .${FOCUS_CLASS} .md-card-grip {
      display: flex; align-items: center; justify-content: center;
      height: 12px; margin: -5px -4px 4px; cursor: move; user-select: none;
    }
    .${FOCUS_CLASS} .md-card-grip::before {
      content: ''; width: 26px; height: 3px; border-radius: 2px; background: rgba(15, 23, 42, 0.24);
    }
    .${FOCUS_CLASS} .md-card-grip:hover::before { background: rgba(15, 23, 42, 0.5); }
    /* The app's toasts are drawn on the window, under a full-screen element.
       Here one is over the document, wherever the terminal has left it. */
    .md-full-view-toast {
      position: absolute; top: 16px; transform: translateX(-50%);
      left: calc(50% + (var(--at-terminal-left, 0px) - var(--at-terminal-right, 0px)) / 2);
      z-index: 5; max-width: 60vw; padding: 10px 18px; border-radius: 8px;
      background: #1f2328; color: #fff; box-shadow: 0 8px 28px rgba(0, 0, 0, 0.3);
      font: 500 14px/1.4 system-ui, sans-serif; text-align: center; cursor: default;
      white-space: pre-wrap; opacity: 1; transition: opacity 320ms ease;
    }
    .md-full-view-toast.error { background: #b42318; }
    .md-full-view-toast.out { opacity: 0; }
  `;
  document.head.appendChild(style);
}

// host: the viewer's scroll element. onClose: a table's button out, to the
// column. onBar(event): a press on the bar off its buttons (bindViewBar).
// onPages: the column's button to the two pages. onExit: full screen ended
// from outside (the system's own exit), so the viewer has to leave the view
// too. onReattached: the host was taken out of full screen
// after leave() had returned (see leaveFullscreen), so the viewer redraws
// what that undid. onNext, onSend: the bar's count of what is waiting (it
// opens the next of it) and its Send. onResume: the button of the bar's
// word that the terminal's output is held (setTerminal). terminal: the
// shell's terminal, to show beside the column and under a table
// (src/terminal-dock.js); absent, nothing is shown.
function createFullView(host, { onClose, onBar, onPages, onExit, onReattached, onNext, onSend, onResume, terminal } = {}) {
  let current = null;
  let moving = null; // 'in' | 'out': the window is animating that way for this view
  let movingTimer = 0;
  let ownsWindow = false; // the window is full screen because this view asked
  let windowFullscreen = null; // main's last word; null where nothing reports
  let releaseTimer = 0;
  const waiting = [];

  function began(direction) {
    if (!WINDOW_ANIMATES) return;
    moving = direction;
    clearTimeout(movingTimer);
    movingTimer = setTimeout(still, windowFullscreen === null ? ANIMATION_MS : ANIMATION_UNREPORTED_MS);
  }

  // The window has stopped: what was asked for meanwhile happens now.
  function still() {
    clearTimeout(movingTimer);
    moving = null;
    if (!current) leaveFullscreenLate();
    else if (!current.asked) request(current);
    for (const fn of waiting.splice(0)) fn();
  }

  window.addEventListener('at-window-fullscreen', (event) => {
    windowFullscreen = !!(event.detail && event.detail.fullscreen);
    if (moving === (windowFullscreen ? 'in' : 'out')) still();
  });

  function request(entry) {
    entry.asked = true;
    if (fillsWindow(host)) {
      ownsWindow = false;
      try {
        host.setAttribute('popover', 'manual');
        host.showPopover();
        entry.entered = true;
      } catch { host.removeAttribute('popover'); }
      raiseAll(); // what was on the window before the view is over it still
      return;
    }
    // A window the user had already made full screen has nothing to animate.
    ownsWindow = windowFullscreen !== true;
    if (ownsWindow) began('in');
    const refused = () => { if (moving === 'in') still(); };
    try {
      const asked = host.requestFullscreen && host.requestFullscreen();
      if (asked && asked.then) asked.then(() => { if (current !== entry) leaveFullscreenLate(); }, refused);
      else refused();
    } catch { refused(); }
  }

  // Taking the element out of the document is what ends its full screen; it
  // goes straight back where it was. exitFullscreen() is not used: its
  // promise settles only once the window is back, and one asked for too
  // early never does (the image viewer removes its panel for the same
  // reason). Out of the document the element's scrollers lose their place,
  // the keyboard leaves it, and live ranges inside it collapse: the place is
  // put back here, the rest is the viewer's to redraw. True when it was
  // taken out.
  function leaveFullscreen() {
    if (document.fullscreenElement !== host || !host.parentNode) return false;
    const scrollers = Array.from(host.querySelectorAll('.md-page-viewport'))
      .map((el) => [el, el.scrollLeft, el.scrollTop]);
    const parent = host.parentNode;
    const next = host.nextSibling;
    host.remove();
    parent.insertBefore(host, next);
    for (const [el, left, top] of scrollers) {
      el.scrollLeft = left;
      el.scrollTop = top;
    }
    try { if (navigator.keyboard && navigator.keyboard.unlock) navigator.keyboard.unlock(); } catch {}
    if (ownsWindow) began('out');
    return true;
  }

  // Out of the window's top layer, where the view was put there (request).
  // The element stays in the document, so its scrollers, the keyboard and
  // the ranges inside it are as they were; a popover on its way out hands
  // the keyboard to what had it when it opened, and that is undone.
  function leaveTopLayer() {
    if (!host.hasAttribute('popover')) return;
    const active = document.activeElement;
    try { if (host.matches(':popover-open')) host.hidePopover(); } catch {}
    host.removeAttribute('popover');
    if (active && active !== document.activeElement && active.isConnected) {
      try { active.focus({ preventScroll: true }); } catch {}
    }
  }

  // A full screen that outlived the view: an entry granted after the view
  // was left. It ends once the window has stopped.
  function leaveFullscreenLate() {
    if (current || moving === 'in') return;
    if (leaveFullscreen() && typeof onReattached === 'function') onReattached();
  }

  document.addEventListener('fullscreenchange', () => {
    if (!current) {
      leaveFullscreenLate();
      return;
    }
    if (document.fullscreenElement === host) {
      current.entered = true;
      raiseAll(); // what was on the window before the view is over it still
    } else if (current.entered) {
      current.entered = false;
      if (ownsWindow) began('out');
      if (typeof onExit === 'function') onExit();
    }
  });

  // The document's own column, which the terminal is shown beside.
  const columnOf = () => host.querySelector('.md-spread-pane.primary .md-viewer-body');

  // Where the terminal is in a view of this kind: beside the document's
  // column, or in a row under a table.
  const placeOf = (kind) => (kind === COLUMN_CLASS ? { column: columnOf() } : { under: true });

  // The terminal comes into the view once the window has stopped: its
  // width is the screen's to set, and one change of width is all the view
  // asks of it. Its room is there from the start (enter).
  function showTerminal(entry) {
    const kind = entry.kind;
    whenStill(() => {
      if (current !== entry || entry.kind !== kind) return;
      if (moving) showTerminal(entry); // a window that began to move again
      else terminal.dock(entry.slot, placeOf(kind));
    });
  }

  // The terminal's own size again, once the window is back where it was.
  // wait: a view may follow this one (another document, opened in the
  // column this one was in) and takes the hold back, where a release at
  // once would have the terminal change width twice for nothing.
  function releaseTerminal(wait = 0) {
    clearTimeout(releaseTimer);
    const release = () => whenStill(() => {
      if (current) return;
      if (moving) releaseTerminal();
      else terminal.release();
    });
    if (wait) releaseTimer = setTimeout(release, wait);
    else release();
  }

  // What a view says of itself: its name, and what its bar's buttons do.
  // The views are named for what is on the screen (VIEW_NAMES), and a
  // button carries the name of the view it goes to, under that view's
  // sign (signViewButton). A table has a button out, an arrow before the
  // sign of where it leaves the reader: the three columns, whatever it was
  // opened from. The column has none: its way out is the terminal alone,
  // the document rolled up to come back to, and that is a press on the bar
  // itself, or Esc (bindViewBar). (It had a button for it until 2026-12-11,
  // and before that a cross beside it that closed the document, until
  // 2026-12-07: a cross at the corner of a view that fills the window read
  // as the window's own, and a document rolled up costs nothing to keep.)
  // The two columns are the document's other view, not a way out, and wear
  // their sign alone.
  function name(entry) {
    const column = entry.anchorId == null;
    host.setAttribute('aria-label', column ? VIEW_NAMES.column : VIEW_NAMES.table);
    entry.count.title = column ? 'Go to the next one waiting' : 'Open the next one waiting';
    // The arrow is drawn, not read out, so the button's name is the view's.
    signViewButton(entry.close, 'column', { back: true });
    entry.close.title = `Back to ${VIEW_NAMES.column} (Esc)`;
    entry.close.hidden = column;
    entry.pages.hidden = !column;
  }

  // One view for the other on the screen this one already has: a table
  // opened from the column, and the column it goes back to. The screen is
  // not given up between them, so the window does not move.
  function swap(anchorId) {
    if (!current) return false;
    const column = anchorId == null;
    const kind = column ? COLUMN_CLASS : FOCUS_CLASS;
    host.classList.remove(current.kind);
    host.classList.add(kind);
    current.kind = kind;
    current.anchorId = anchorId;
    current.style.textContent = column ? '' : tableFocusRules(anchorId);
    if (column) host.style.removeProperty('--md-table-columns');
    for (const toast of host.querySelectorAll('.md-full-view-toast')) toast.remove();
    name(current);
    // The terminal stays in the view, and goes from beside the column to
    // under the table and back at the width it has.
    if (terminal && current.slot) {
      terminal.reserve(current.slot, placeOf(kind));
      showTerminal(current);
    }
    return true;
  }

  // anchorId: the table to show alone; none for the column, which shows the
  // document.
  function enter(anchorId) {
    if (current) return false;
    const column = anchorId == null;
    ensureStyles();
    const style = document.createElement('style');
    style.textContent = column ? '' : tableFocusRules(anchorId);
    document.head.appendChild(style);
    const bar = document.createElement('div');
    bar.className = 'md-full-view-bar';
    // A press must not take the keyboard from an open composer or edit.
    const button = (label, className, title, onClick) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = className;
      el.textContent = label;
      el.title = title;
      el.addEventListener('mousedown', (event) => event.preventDefault());
      el.addEventListener('click', () => { if (typeof onClick === 'function') onClick(); });
      return el;
    };
    const space = document.createElement('span');
    space.className = 'md-full-view-space';
    // What is yours to act on is a corner mark on its cell, or a row under
    // its block, and most of a long table or document is off screen: the bar
    // keeps its count in sight, as the terminal's footer does, and steps
    // through it.
    const pending = document.createElement('span');
    pending.className = 'md-full-view-pending';
    pending.hidden = true;
    const count = button('', 'md-full-view-count', '', onNext);
    const send = button('Send', 'md-full-view-send', 'Send everything waiting', onSend);
    const pages = signViewButton(button('', 'md-full-view-pages', 'Two columns: the document as two pages side by side', onPages), 'pages');
    const close = button('', 'md-full-view-close', '', onClose);
    pending.append(count, send);
    // The terminal beside the document, or under the table, is holding its
    // output (a selection or a comment in it): said here, with the way to
    // let it go.
    const paused = document.createElement('span');
    paused.className = 'md-full-view-paused';
    paused.setAttribute('role', 'status');
    paused.hidden = true;
    const pausedWords = paused.appendChild(document.createElement('span'));
    paused.appendChild(button('Resume', 'md-full-view-resume', 'Show the output that is waiting (Esc in the terminal)', onResume));
    // A table's way out before what the document's bar brings (copy, a
    // table alone) and the view to go to last, in the bar's corner, where
    // the band's bar has its three columns: going from one view to the
    // other and back is one place on the screen.
    const hover = viewBarHint();
    bar.append(space, hover, paused, pending, close, pages);
    bindViewBar(bar, hover, { onBar });
    const kind = column ? COLUMN_CLASS : FOCUS_CLASS;
    // Either view has the terminal in it: beside the column, under a table.
    const slot = terminal ? document.createElement('div') : null;
    if (slot) slot.className = 'md-full-view-terminal';
    current = { anchorId, kind, style, bar, slot, pending, count, send, pages, close, paused, pausedWords, asked: false, entered: false };
    host.classList.add(VIEW_CLASS, kind, SURFACE_CLASS);
    host.setAttribute('role', 'region');
    name(current);
    host.setAttribute('tabindex', '-1'); // the viewer's keys rest here (focusViewer)
    if (slot) host.appendChild(slot);
    host.appendChild(bar);
    // Under either view the terminal keeps the size it has: the window is
    // about to change its own.
    if (terminal) terminal.hold();
    if (slot) terminal.reserve(slot, placeOf(kind));
    // A window still on its way back from the last view is asked when it
    // has arrived (still()); until then the view fills the window it has.
    if (moving !== 'out') request(current);
    if (slot) showTerminal(current);
    // Full screen takes Esc for itself and leaves; held, it stays the page's
    // key, so Esc backs out of a comment or an edit before it closes the view.
    try {
      const locked = navigator.keyboard && navigator.keyboard.lock && navigator.keyboard.lock(['Escape']);
      if (locked && locked.catch) locked.catch(() => {});
    } catch {}
    return true;
  }

  // The table's anchor id counts blocks from the top, so a refresh that adds
  // a block above gives the same table a new one.
  function retarget(anchorId) {
    if (!current || current.anchorId == null || current.anchorId === anchorId) return;
    current.anchorId = anchorId;
    current.style.textContent = tableFocusRules(anchorId);
  }

  // follows: the viewer is leaving for a document that may open in a view
  // of its own.
  function leave({ follows = false } = {}) {
    if (!current) return false;
    const { style, bar, kind, slot } = current;
    current = null;
    // Home first: the host is about to be taken out of the document.
    if (terminal) terminal.undock(slot);
    // While it still has the view's own box: a popover that is not open
    // has none by default.
    leaveTopLayer();
    if (slot) slot.remove();
    style.remove();
    bar.remove();
    for (const toast of host.querySelectorAll('.md-full-view-toast')) toast.remove();
    host.classList.remove(VIEW_CLASS, kind, SURFACE_CLASS);
    host.removeAttribute('role');
    host.removeAttribute('aria-label');
    host.removeAttribute('tabindex');
    host.style.removeProperty('--md-table-columns');
    if (!leaveFullscreen()) {
      try { if (navigator.keyboard && navigator.keyboard.unlock) navigator.keyboard.unlock(); } catch {}
    }
    if (terminal) releaseTerminal(follows ? FOLLOWING_VIEW_MS : 0);
    return true;
  }

  // True while the window is animating into the full screen this view asked
  // for: a close the user asks for then is one for whenStill.
  function settling() {
    return !!current && moving === 'in';
  }

  function whenStill(fn) {
    if (moving) waiting.push(fn);
    else fn();
  }

  function setColumns(count) {
    if (current) host.style.setProperty('--md-table-columns', String(Math.max(1, count || 1)));
  }

  // '' when nothing waits. send: false when none of it is the user's to send.
  function setPending(label, { send = true } = {}) {
    if (!current) return;
    current.pending.hidden = !label;
    current.count.textContent = label || '';
    current.send.hidden = !send;
  }

  // The terminal in the view is holding its output; waiting: more has come
  // since.
  function setTerminal({ paused = false, waiting = false } = {}) {
    if (!current) return;
    current.paused.hidden = !paused;
    current.pausedWords.textContent = waiting ? 'Output paused · new output waiting' : 'Output paused';
  }

  function toast(message, { variant = 'info' } = {}) {
    if (!current || !message) return null;
    for (const old of host.querySelectorAll('.md-full-view-toast')) old.remove();
    const el = document.createElement('div');
    el.className = `md-full-view-toast${variant === 'error' ? ' error' : ''}`;
    el.setAttribute('role', 'status');
    el.textContent = String(message);
    el.addEventListener('click', () => el.remove());
    host.appendChild(el);
    const stay = variant === 'error' ? 6000 : 2600;
    setTimeout(() => el.classList.add('out'), stay);
    setTimeout(() => el.remove(), stay + 400);
    return el;
  }

  return {
    enter,
    enterColumn: () => enter(null),
    swap,
    leave,
    settling,
    whenStill,
    retarget,
    setColumns,
    setPending,
    setTerminal,
    toast,
    isOn: () => !!current,
    get bar() { return current ? current.bar : null; },
  };
}

module.exports = {
  createFullView, tableFocusRules, SURFACE_CLASS, VIEW_NAMES, signViewButton,
  // A view's bar pressed off its buttons, for the other bars of the kind
  // (web-column-view.js, image-inspector.js).
  bindViewBar, viewBarHint,
  // For the web viewer's own view in the same frame (web-column-view.js).
  ensureViewStyles: ensureStyles, FRAME, FRAME_OVER, FRAME_UNDER,
  // For a column measured with no document open (markdown-viewer.js).
  COLUMN_VIEW_CLASSES: `${VIEW_CLASS} ${COLUMN_CLASS}`,
};
