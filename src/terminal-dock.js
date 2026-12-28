// The terminal shown inside a full-screen view: beside the md viewer's
// column, or a review's page (web-column-view.js), so a prompt can be typed
// and its answer read without leaving the document. The view is named for
// what is then on the screen, three columns. The column stands in the
// middle of the screen and the terminal fills what is beside it, top to
// bottom: on the right the live terminal, its prompt at the bottom right,
// and on the left what has scrolled out of the right, so the two read on
// from one another as one terminal, left then right. The column in the
// middle is what makes the view: a page read in the middle of the screen,
// where the eye rests, and not off to one side. So on a smaller screen the
// column gives up some of its measure to keep it (PAGE_LEAST). On one with
// too little for that the terminal has the right alone, and the column
// keeps its measure as near the middle as the terminal lets it: what is
// left over is empty, at the left. Only where nothing is left over does
// the column stand at the screen's left.
//
// Under a table shown alone the terminal has the half of the view under
// the table, from one edge to the other (planUnder): a table is opened for
// its width, and what is said about it in the terminal has the same.
//
// The right's last rows are the terminal itself, moved into the view and
// moved back, not a copy: its keys, its mouse and what the CLI draws are
// what they are at home. The rows above them, and the left, are drawn from
// its buffer (src/terminal-rows.js): rows to read, select and scroll, with
// none of the terminal's own layers.
//
// Beside a page the terminal is light, as the page is: its surface is the
// terminal's own, turned over (TURNED in src/terminal-theme.js). A
// dark terminal either side of a white page is the hardest edge a screen
// can show, twice.
//
// Each side's rows are on a sheet, as the document's are, in the frame the
// view's ground makes round all three (src/full-view.js). The right is the
// one read first, since the CLI is writing there, and the left is come to
// second, for what went before: so the left's sheet stops short, and under
// it, outside the frame, is the line the right begins with, again. A sheet
// with a line past its foot goes on; the right's, with nothing under it,
// is where the terminal ends.
//
// What it costs is a change of the grid's size, and a CLI that draws inline
// answers one by repainting its screen while the terminal re-wraps what is
// above it. Where the two disagree, a stale copy of part of the screen is
// left in the scrollback. One that a change of width leaves is taken out again
// (regrid.js). Measured with Claude Code's inline renderer
// (2026-12-06; the method and the numbers are in
// docs/dev/maintainer/md-editing-design.md): growing taller leaves every row
// the taller screen uncovers, a change of width leaves a few rows when the
// screen held long lines, and growing shorter leaves none. So:
//   - The grid's height is never changed for a view. The terminal keeps the
//     rows it had: a side taller than that shows the rows above them drawn,
//     a shorter one shows the last of them through a window.
//   - Its width changes when the terminal is first shown in a view, and
//     back when the terminal itself is next in sight: not on leaving the
//     view for the viewer's pages, which cover the terminal whole, so going
//     between the pages and the column any number of times costs nothing.
//     Between the column and a table it does change, to the view's whole
//     width and back: the price of a terminal as wide as the table.
//   - While a view owns the screen, nothing else re-fits the grid: the
//     window going full screen and coming back would grow and shrink it
//     under the view, where nobody sees it (hold, release).
//
// Every size here is counted in the terminal's own cells against the view,
// so a laptop's screen, a large display and either at a larger text size
// each get what they hold.

const { paletteOf, rowsHtml } = require('./terminal-rows');
const { TURNED, TURNED_WASH } = require('./terminal-theme');

const STYLE_ID = 'at-terminal-dock-style';
// A measure prose reads at; a CLI's tables and diffs still fit most of it.
const MAX_COLS = 100;
// A side is worth its rows from this size up. Claude Code lays its
// transcript out again at the width it is given and reads well at this one
// (its tables become lists); narrower, a line holds a few words.
const MIN_COLS = 36;
const MIN_ROWS = 8;
// The terminal's share under the column, where it has no room beside it:
// the golden split's minor part, as the band's split view has it
// (viewer-band.js), to the column's major. Its fr against the column's 1.
const UNDER_COLUMN = 0.618;
// The least the document's column is ever narrowed to for the terminal, as
// a share of its measure: some 66 characters a line, wherever it stands.
// Narrower, the view gives up something else: the left side, then the
// terminal. Set by eye, from the two set side by side: 55 and 64 (1280 by
// 720, 1366 by 768) read short between the two sides, and the column read
// better at its whole measure a little off the middle, beside the right
// side alone. One floor in every layout; its value is the eye's, not a
// rule of type (66 is Bringhurst's ideal for a printed page, a convention).
const PAGE_LEAST = 0.87;
// The document's column with its scrollbar's strips, where it cannot be
// measured. (It is as wide as its serif has it, and that is the system's.)
const PAGE_WIDTH = 702;

// What a document needs across: its column at its full measure, and the
// strips its scrollbar keeps either side of it.
function columnRoom(column) {
  const measure = parseFloat(window.getComputedStyle(column).maxWidth);
  const own = measure > 0 ? measure : column.getBoundingClientRect().width;
  const scroller = column.parentElement;
  const strips = scroller ? Math.max(0, scroller.offsetWidth - scroller.clientWidth) : 0;
  return own > 0 ? Math.ceil(own) + strips : PAGE_WIDTH;
}
// Around a side's rows, on its sheet: air between them and the sheet's
// edges, so the rows are a block of text on it as the document's are on
// its page, and not a wall of it from edge to edge. What is left over of
// the height after whole rows goes to the top.
const PAD_LEFT = 20;
// Between the rows and the strip xterm keeps for its scrollbar, so a
// scrollbar that comes is in the margin and not against the text: with the
// strip and PAD_RIGHT, as much air as PAD_LEFT.
const GAP = 8;
const PAD_RIGHT = 2; // past the strip xterm keeps for its scrollbar
const PAD_TOP = 16;
const FOOT = 10; // under the last row, to the sheet's foot
const BORDER = 1;
// The frame over and under a side's sheet. Over it, the strip that names
// the side, as deep as the frame over the document's sheet; under it, the
// frame under the document's and one row of the terminal more, so the
// terminal ends a line over the page (src/full-view.js, FRAME_OVER and
// FRAME_UNDER, which these two are).
const STRIP = 18;
const FRAME_UNDER = 22;
// The left's sheet stops this many rows short of the right's: one is the
// line carried over from the right, set level with the right's last row,
// and the other is the sheet's foot and the gap that sets that line apart.
const LEFT_SHORT = 2;
// The sides at rest beside the document: how faint their ink is, and the
// wash that takes their sheets down to the frame's ground (#e7eaf0 over
// the turned surface). The scrollback is a texture at rest, about 1.25:1
// against the ground: it is history, and nothing new comes there. The
// terminal is a little more, about 1.45:1: output moves there, and a
// prompt nothing tells the app of shows there. Both are read by waking
// them. They wake in QUIET_IN_MS and rest in QUIET_OUT_MS; a pointer wakes
// them after HOVER_IN_MS over either side, and they rest HOVER_OUT_MS
// after it has left both.
const QUIET_INK_LEFT = 0.14;
const QUIET_INK_RIGHT = 0.22;
const QUIET_WASH = '#eceff5';
const QUIET_IN_MS = 140;
const QUIET_OUT_MS = 650;
const HOVER_IN_MS = 150;
const HOVER_OUT_MS = 1000;

function ensureStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .at-terminal-side {
      position: relative; box-sizing: border-box; min-width: 0; min-height: 0; overflow: hidden;
      display: flex; flex-direction: column; grid-row: 1; isolation: isolate;
    }
    .at-terminal-side.left { grid-column: 1; border-right: ${BORDER}px solid var(--at-side-line); }
    .at-terminal-side.right { grid-column: 3; border-left: ${BORDER}px solid var(--at-side-line); }
    .at-terminal-side {
      /* No line where a side meets the column: the ground between them is
         the frame's, and the sheets' edges are what part them. The pixel is
         still the side's, and counted (chrome). */
      --at-side-line: transparent;
      /* The frame's ground (src/full-view.js, FRAME): under the strip, and
         under the sheet where the view's own shows. */
      --at-side-strip: #e7eaf0;
      /* How far over the bar a side's sheet stops. */
      --at-under: calc(${FRAME_UNDER}px + var(--at-cell-h, 19px));
      /* What turns the terminal's surface over, and the grey it is in
         while the sides are quiet (below). */
      --at-turn: ${TURNED} grayscale(0);
      --at-turn-quiet: ${TURNED} grayscale(1);
    }
    .at-terminal-side.left { --at-under: calc(${FRAME_UNDER}px + ${LEFT_SHORT + 1} * var(--at-cell-h, 19px)); }
    /* Under a table or the column: the one side, across the view's whole
       width (full-view.js and web-column-view.js give it the row under the
       page). Its sheet stops the frame's own measure over the bar: the row
       more that a side beside the column keeps clear is for the document's
       sheet beside it, and here it is a row of the terminal's own. */
    .at-terminal-side.under { grid-column: 1; border: 0; --at-under: ${FRAME_UNDER}px; }
    /* What a side is, and where its rows are in the terminal: words on the
       side's own surface, with no rule under them. A side is a quiet thing
       beside the page, and every line drawn on it is one more to look at. */
    .at-terminal-strip {
      flex: 0 0 auto; display: flex; align-items: center; gap: 10px;
      box-sizing: border-box; height: ${STRIP}px; padding: 0 8px 0 ${PAD_LEFT}px;
      background: var(--at-side-strip);
      color: #6b7280; font: 12px system-ui, -apple-system, "Segoe UI", sans-serif;
      white-space: nowrap; user-select: none; -webkit-user-select: none; cursor: default;
      transition: color 160ms ease, box-shadow 160ms ease;
      container-type: inline-size;
    }
    .at-terminal-strip-name { flex: 1 1 0; min-width: 0; overflow: hidden; font-weight: 500; color: #4b5563; transition: color 160ms ease; }
    .at-terminal-strip-end { flex: 1 0 0; order: 1; display: flex; justify-content: flex-end; align-items: center; gap: 10px; }
    .at-terminal-strip-note { font-variant-numeric: tabular-nums; }
    /* That output is held (paused-pill.js), in the middle: as tall as the strip,
       so it covers none of the text, and in the light the side is in. */
    .at-terminal-strip .at-paused:not(#_) { margin: 0 auto; padding-block: 1px; border-color: rgba(42, 93, 176, 0.5); background: #d5e2f6; color: #1f3a66; }
    .at-terminal-strip .at-paused:not(#_):hover { background: #c3d5f1; }
    .at-terminal-strip .at-paused::before { background: #2a5db0; }
    @container (max-width: 500px) { :is(.at-terminal-strip-name, .at-terminal-strip-end):has(~ .at-paused) { display: none; } } /* it goes again soon */
    @container (max-width: 362px) { .at-paused-more { display: none; } }
    .at-terminal-strip button {
      margin: 0; padding: 0 7px; border: 1px solid rgba(15, 23, 42, 0.22); border-radius: 4px;
      background: #f6f8fa; color: #1f2937; font: inherit; font-size: 11px; line-height: 14px; cursor: pointer;
    }
    .at-terminal-strip button:hover { background: #ffffff; }
    .at-terminal-strip button[hidden] { display: none; }
    /* A left side with nothing to show yet says what it is for. */
    .at-terminal-empty {
      position: absolute; z-index: 1; left: ${PAD_LEFT}px; right: ${PAD_LEFT}px; top: ${STRIP + 12}px;
      color: #6b7280; font: 12px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
      pointer-events: none;
    }
    .at-terminal-side:not(.empty) > .at-terminal-empty,
    .at-terminal-side:not(.ready) > .at-terminal-empty { display: none; }
    /* The keyboard is in the terminal: the session's hue under its name, as
       the band's divider wears it. */
    .at-terminal-side.focused .at-terminal-strip-name, .at-terminal-side.awake.focused .at-terminal-strip-name { color: #111827; }
    .at-terminal-side.right.focused .at-terminal-strip { box-shadow: inset 0 -2px 0 var(--at-hue, #58a6ff); }
    /* A side's sheet: the terminal's surface, turned over, light as the
       page beside it is. Turned over it is a neutral near-white; the wash
       over it (the side's ::after, outside the filter) brings it to a cool
       #eff3f9, a step over the frame's ground and a step under the page,
       which stays the lightest thing on the screen. Under the sheet the
       side is the frame's. */
    .at-terminal-body {
      position: relative; flex: 1 1 auto; min-height: 0; overflow: hidden; box-sizing: border-box;
      display: flex; flex-direction: column; justify-content: flex-end;
      margin-bottom: var(--at-under);
      padding: 0 0 ${FOOT}px ${PAD_LEFT}px;
      background: var(--at-terminal-ground, #0c0c0c); color: var(--at-terminal-ink, #cccccc);
      filter: var(--at-turn-quiet);
      transition: filter ${QUIET_OUT_MS}ms ease;
    }
    .at-terminal-side::after {
      content: ''; position: absolute; left: 0; right: 0; top: ${STRIP}px; bottom: var(--at-under);
      background: ${QUIET_WASH}; mix-blend-mode: multiply; pointer-events: none;
      transition: background-color ${QUIET_OUT_MS}ms ease;
    }
    /* The line the right begins with, again, under the left's sheet and
       level with the right's last row: outside the frame, so it is not one
       of the left's own, and what is read at the top of the right is found
       where the left leaves off. Not to pick out (it is the right's) and
       nothing to the pointer, which has the side under it. */
    .at-terminal-text.at-terminal-carry {
      position: absolute; left: ${PAD_LEFT}px;
      bottom: calc(${FRAME_UNDER + FOOT}px + var(--at-cell-h, 19px));
      color: var(--at-terminal-ink, #cccccc); filter: var(--at-turn);
      pointer-events: none; cursor: default; user-select: none; -webkit-user-select: none;
    }
    .at-terminal-side.empty > .at-terminal-carry { display: none; }
    /* Quiet, while the reader is in the document: the ink grey and faint,
       and the sheet the frame's own ground, so the document's page is the
       one thing on the screen. Awake (the keyboard in the terminal, or the
       pointer over either side): itself, both sides at once, since they
       read as one text. It wakes quickly and goes quiet slowly, so a
       glance back does not flash. */
    .at-terminal-side { --at-quiet-ink: ${QUIET_INK_RIGHT}; }
    .at-terminal-side.left { --at-quiet-ink: ${QUIET_INK_LEFT}; }
    /* The terminal's line under the scrollback's sheet is the terminal's. */
    .at-terminal-side.left > .at-terminal-carry { --at-quiet-ink: ${QUIET_INK_RIGHT}; }
    .at-terminal-body > *, .at-terminal-carry {
      opacity: var(--at-quiet-ink);
      transition: opacity ${QUIET_OUT_MS}ms ease;
    }
    .at-terminal-text.at-terminal-carry { filter: var(--at-turn-quiet); transition: opacity ${QUIET_OUT_MS}ms ease, filter ${QUIET_OUT_MS}ms ease; }
    .at-terminal-side .at-terminal-strip { color: #a3aab6; }
    .at-terminal-side .at-terminal-strip-name { color: #9aa1ad; }
    .at-terminal-side.awake .at-terminal-body { filter: var(--at-turn); transition-duration: ${QUIET_IN_MS}ms; }
    .at-terminal-side.awake::after { background: ${TURNED_WASH}; transition-duration: ${QUIET_IN_MS}ms; }
    .at-terminal-side.awake .at-terminal-body > *, .at-terminal-side.awake > .at-terminal-carry {
      opacity: 1; transition-duration: ${QUIET_IN_MS}ms;
    }
    .at-terminal-side.awake > .at-terminal-text.at-terminal-carry { filter: var(--at-turn); }
    /* Lit: what the agent says under a thread's reference is for the reader
       now (light), so the rows after the reference are at full contrast and
       the rest stays faint under a veil of the terminal's own ground, as
       faint as the side at rest: the veil over the ink at 1 - ink is the
       ink at ink over the ground. Into and out of it at once, since a veil
       that came and went at a different pace than the ink would show the
       old rows bright for the length of the fade. */
    .at-terminal-side.lit:not(.awake) .at-terminal-body { filter: var(--at-turn); transition: none; }
    .at-terminal-side.lit:not(.awake)::after { background: ${TURNED_WASH}; transition: none; }
    .at-terminal-side.lit:not(.awake) .at-terminal-body > * { opacity: 1; transition: none; }
    .at-terminal-side.unlit, .at-terminal-side.unlit *, .at-terminal-side.unlit::after { transition: none !important; }
    .at-terminal-veil {
      display: none; position: absolute; left: 0; right: 0; top: 0; z-index: 4;
      background: var(--at-terminal-ground, #0c0c0c); pointer-events: none;
    }
    .at-terminal-side.lit:not(.awake) .at-terminal-body > .at-terminal-veil {
      display: block; opacity: calc(1 - var(--at-quiet-ink)); backdrop-filter: grayscale(1); animation: none;
    }
    .at-terminal-side:not(.awake) > .at-terminal-text.at-terminal-carry.lit { opacity: 1; filter: var(--at-turn); transition: none; }
    .at-terminal-side.awake .at-terminal-strip { color: #6b7280; transition-duration: ${QUIET_IN_MS}ms; }
    .at-terminal-side.awake .at-terminal-strip-name { color: #4b5563; transition-duration: ${QUIET_IN_MS}ms; }
    /* Every row of the scrollback has the ink the right's have: what is on
       the left is there to be read. (Its older rows were fainter, a fade
       down from its top, until 2026-12-07; the rows it took the ink from
       were as likely as any to be the ones wanted.) What says there is
       more over it is the count in its strip. */
    /* The terminal is in use somewhere else: the side is the frame's ground,
       and what says so is on it, as easy to read as the page. */
    .at-terminal-away {
      position: absolute; inset: 0; z-index: 5; display: flex; align-items: center; justify-content: center;
      background: var(--at-side-strip);
    }
    /* Until the terminal is in it, a side is its surface and nothing on it:
       its width is the view's to give, and is known when the view is still. */
    .at-terminal-side:not(.ready) .at-terminal-body > *,
    .at-terminal-side:not(.ready) > .at-terminal-carry { visibility: hidden; }
    .at-terminal-side.ready .at-terminal-body > *,
    .at-terminal-side.ready > .at-terminal-carry { animation: at-terminal-dock-in 180ms ease-out; }
    @keyframes at-terminal-dock-in { from { opacity: 0; } }
    @media (prefers-reduced-motion: reduce) {
      .at-terminal-side.ready .at-terminal-body > *, .at-terminal-side.ready > .at-terminal-carry { animation: none; }
      .at-terminal-body, .at-terminal-side::after, .at-terminal-body > *, .at-terminal-carry,
      .at-terminal-strip, .at-terminal-strip-name { transition: none !important; }
    }
    /* Rows drawn from the buffer: text. What is picked out in them is the
       terminal's own selection, which runs on into the rows it shows
       itself (renderer.js gives it as marks): the page's selection would
       stop where the terminal's rows begin, and nothing of the terminal's
       (a copy, a comment on it) would know of it. */
    .at-terminal-text {
      flex: 0 0 auto; overflow: hidden; white-space: pre; font-variant-ligatures: none;
      cursor: text; user-select: none; -webkit-user-select: none;
    }
    .at-terminal-text > div { height: var(--at-cell-h); line-height: var(--at-cell-h); overflow: hidden; }
    /* What is picked out in the rows (terminal-rows.js): a search's
       matches and the terminal's selection and comment marks, in the
       colours the terminal marks its own rows'. */
    .at-terminal-text mark { background: none; color: inherit; }
    .at-terminal-text mark.sel { background: #26639f; }
    .at-terminal-text mark.find { background: rgba(234, 179, 8, 0.18); }
    .at-terminal-text mark.find.current { background: rgba(234, 179, 8, 0.55); }
    /* A link under the pointer, underlined as the terminal underlines one
       in its own rows and filled while its press waits out a double click:
       an element over the rows (pick), so the rows are not drawn again. */
    .at-terminal-pick {
      position: absolute; height: var(--at-cell-h); pointer-events: none;
      box-shadow: inset 0 -1px 0 currentColor; background: rgba(212, 212, 212, 0.08);
    }
    .at-terminal-pick[hidden] { display: none; }
    .at-terminal-pick.pending { background: rgba(212, 212, 212, 0.22); }
    /* A character that may not be a cell wide in the font, held to its cells. */
    .at-terminal-text .w1, .at-terminal-text .w2 { display: inline-block; letter-spacing: 0; }
    .at-terminal-text .w1 { width: var(--at-cell-w); }
    .at-terminal-text .w2 { width: calc(var(--at-cell-w) * 2); }
    /* The window onto the terminal's last rows: whole rows, and no more. */
    .at-terminal-dock-rows { flex: 0 0 auto; position: relative; overflow: hidden; }
    .at-terminal-dock-rows > #terminal {
      position: absolute; left: 0; bottom: 0; margin: 0; transition: none;
    }
    /* The rule down its scrollbar's strip is a hairline on the terminal's
       own ground; turned over, it would be the darkest line in the view,
       and what it marks (matches of the terminal's own search) is not made
       here. */
    .at-terminal-dock-rows .xterm-decoration-overview-ruler { opacity: 0; }
  `;
  document.head.appendChild(style);
}

// The terminal's place in a view `width` pixels wide whose document needs
// `page` of them for its column, in cells `cellWidth` wide; `chrome` is what
// a side spends that is not cells (its padding, the gap to the scrollbar's
// strip, the strip, its border). With room for both sides at their least
// and the column between them at PAGE_LEAST of its measure or more, both,
// as wide as each other: the column has the room up to its measure, and
// the sides what is left. With less, the right side alone at its least,
// the column at its measure beside it, and what is left over empty at the
// left (empty), which brings the column as near the middle as it can be;
// with nothing left over, the column narrowed for the terminal's least,
// down to PAGE_LEAST again; with less than that, null, and the terminal
// goes under the column (planUnder). side: a side's width, to the pixel its
// columns need; page: what that leaves the column.
function planSides({ width, page, cellWidth, chrome = 0 }) {
  if (!(width > 0) || !(cellWidth > 0)) return null;
  const colsIn = (room) => Math.min(MAX_COLS, Math.floor((room - chrome) / cellWidth));
  const sideOf = (cols) => Math.ceil(cols * cellWidth) + chrome;
  const least = sideOf(MIN_COLS);
  const narrowest = Math.ceil(page * PAGE_LEAST);
  const between = Math.min(page, width - 2 * least);
  if (between >= narrowest) {
    const both = colsIn(Math.floor((width - between) / 2));
    return { sides: 2, cols: both, side: sideOf(both), page: width - 2 * sideOf(both), empty: 0 };
  }
  const room = width - narrowest;
  if (room < least) return null;
  const empty = Math.max(0, width - least - page);
  return { sides: 1, cols: MIN_COLS, side: least, page: width - least - empty, empty };
}

// The terminal's place under a table, or under the column where there is
// no room beside it, in a view `width` pixels wide: one side from edge to
// edge, at the columns that width holds, its height the view's in `share`
// to the view's own 1 (fr). Null where it holds fewer than a side is
// worth.
function planUnder({ width, cellWidth, chrome = 0, share = 1 }) {
  if (!(width > 0) || !(cellWidth > 0)) return null;
  const cols = Math.floor((width - chrome) / cellWidth);
  return cols >= MIN_COLS ? { under: true, sides: 1, cols, side: width, share } : null;
}

// How many rows under the last one with anything on it are empty: a screen
// the CLI has not filled yet has its prompt above them, and the window is
// held on the prompt, not on the empty rows. `shown` rows always stay in it.
function emptyRowsBelow(terminal, shown) {
  const buffer = terminal.buffer.active;
  const rows = terminal.rows;
  // Scrolled back, every row is one of the scrollback's.
  if (buffer.viewportY < buffer.baseY) return 0;
  let last = rows - 1;
  for (; last > buffer.cursorY; last -= 1) {
    const line = buffer.getLine(buffer.viewportY + last);
    if (line && line.translateToString(true).length) break;
  }
  return Math.max(0, Math.min(rows - 1 - last, rows - shown));
}

const linesAbove = (count) => (count > 0
  ? `${count.toLocaleString('en-US')} ${count === 1 ? 'line' : 'lines'} above`
  : '');

// terminal: the xterm instance. container: the element it was opened in.
// fit: sizes the grid to the container at home. covered: true while the
// terminal at home is out of sight whole (under a viewer's full band).
// measure: the size of one cell, in pixels, or null while the terminal is
// not laid out. fillsWindow: a view fills the window, which stays as it is
// (main.js, createWindow), and does not take the screen.
// marks: what a search has found in the buffer, as a Map from a buffer row
// to its runs of cells (terminal-rows.js), or null; asked for at each
// painting. onDock: the terminal has gone into a view. away: null, or, while
// the terminal is in use somewhere else (a Chrome panel has it) and its grid is
// not a view's to change, what makes the element that says so: the sides are
// covered then, and the right one has that element.
function createTerminalDock({ terminal, container, fit, covered, measure, fillsWindow = false, marks, toEnd, onDock, onUndock, away = () => null } = {}) {
  let held = null; // the grid a view found: { cols, rows }
  let free = false; // no view needs the hold any more
  let slot = null; // the view's element the sides are put in
  let beside = null; // the document's column in that view
  let pageGiven = 0; // or what the view's page needs across, where it has no column to measure
  let sides = null; // { left, right }: left only where the column has both
  let plan = null; // what the view's width gives: planSides, or planUnder
  let under = false; // the view is a table's: the terminal is under it
  // The view is ready for the terminal (dock), whether or not it has room
  // for it now: a window that grows gives it the room back.
  let asked = false;
  let docked = false; // the terminal is in the right side
  let home = null; // where it lives otherwise
  let cell = null;
  let rowsEach = 0; // rows the right side holds
  let rowsLeft = 0; // and the left, whose sheet stops short (LEFT_SHORT)
  let shown = 0; // of them, the terminal's own, at the bottom of the right
  let wheel = 0;
  let relayout = 0;
  let scheduled = 0;
  let subscriptions = [];
  let awaited = 0; // a view is on its way (expectView): the grid waits for it until then
  let awaitTimer = 0;

  const measureCell = typeof measure === 'function' ? measure : () => {
    const screen = container.querySelector('.xterm-screen');
    const rect = screen ? screen.getBoundingClientRect() : null;
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return null;
    return { width: rect.width / terminal.cols, height: rect.height / terminal.rows };
  };
  // The strip xterm keeps at the right for its scrollbar and ruler.
  const gutter = () => {
    const ruler = terminal.options && terminal.options.overviewRuler;
    return (ruler && ruler.width) || 14;
  };
  const strip = () => GAP + gutter();
  const chrome = () => PAD_LEFT + strip() + PAD_RIGHT + BORDER;

  // What the page in the middle needs across. A view whose page is not an
  // element of this document (a review's, in a <webview>) says the number.
  const pageRoom = () => {
    if (pageGiven > 0) return pageGiven;
    return beside && beside.isConnected ? columnRoom(beside) : PAGE_WIDTH;
  };

  // The terminal's place in a view `width` wide: beside the document's
  // column, under it where there is no room beside it, or under a table
  // (table: the plan is a table's).
  const planFor = (width) => {
    const room = { width, cellWidth: cell.width, chrome: chrome() };
    if (under) {
      const table = planUnder(room);
      return table && { ...table, table: true };
    }
    return planSides({ ...room, page: pageRoom() }) || planUnder({ ...room, share: UNDER_COLUMN });
  };

  // The terminal's box at home, in whole pixels.
  const boxAtHome = () => `${container.clientWidth}x${container.clientHeight}`;

  // A view has taken the screen: the grid stays as it is until release().
  function hold() {
    free = false;
    clearTimeout(awaitTimer);
    awaited = 0;
    // The grid of a terminal that is away is not the one of this box, to go back to.
    if (!held) held = { cols: terminal.cols, rows: terminal.rows, box: away() ? null : boxAtHome() };
  }

  // The view that has the terminal is about to be left for another that is
  // not ready yet (a review, rendered before it is shown, opened from the
  // terminal beside a document): the grid keeps the view's width until the
  // next view has come, or `ms` have gone without one. Given back between
  // the two, it would change width twice for a view as wide as the last.
  function expectView(ms) {
    if (!held) return;
    awaited = Date.now() + ms;
    clearTimeout(awaitTimer);
    awaitTimer = setTimeout(() => { awaited = 0; settle(); }, ms + 20);
  }

  // The view is gone and the window is where it was: the grid may be the
  // container's again, and is once the terminal is in sight (settle).
  function release() {
    if (!held || slot) return;
    free = true;
    settle();
  }

  // Gives the grid back to its container if nothing holds it: no view, and
  // the terminal not out of sight under a full band, where the width a view
  // gave it is as good as any and the next view may want it again. After a
  // view that never showed the terminal this changes nothing; after one
  // that did, it is the one change of width back. Asked again whenever the
  // band moves, and by every fit that finds the grid held (isHeld), so a
  // hold cannot outlast its reason.
  //
  // In a box the size it was, the grid is the one the view found, and is
  // given back as that. A fit alone would count the room in the cells of the
  // view's width, which the renderer rounds to the grid it has (a cell is
  // the grid's whole-pixel width over its columns): on a screen where the
  // count falls near a whole column it lands one short, and the next fit
  // corrects it, two changes of size where one was owed (1600 pixels across
  // is such a screen: 164 columns, then 165). The fit that follows changes
  // nothing then, and sizes the grid as before where the box has changed.
  function settle() {
    if (!held || !free || slot) return;
    if (awaited && Date.now() < awaited) return;
    if (typeof covered === 'function' && covered()) return;
    const was = held;
    held = null;
    free = false;
    if (was.box === boxAtHome() && (terminal.cols !== was.cols || terminal.rows !== was.rows)) {
      try { terminal.resize(was.cols, was.rows); } catch {}
    }
    try { fit(); } catch {}
  }

  // The wheel over a side scrolls the terminal, whose rows they are, by the
  // distance the wheel turned: what a page under the pointer would do. Over
  // the drawn rows and over the air around them alike, since the side is one
  // thing to the hand; over the terminal itself the wheel is the terminal's.
  // (Handing the terminal the event instead does not work: its own handler
  // tells a wheel from a trackpad by the events' timing, and reads one made
  // here as neither.)
  const onSideWheel = (event) => {
    if (container.contains(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!docked || !cell) return;
    wheel += event.deltaMode === 1 ? event.deltaY * cell.height : event.deltaY;
    const lines = Math.trunc(wheel / cell.height);
    if (!lines) return;
    wheel -= lines * cell.height;
    try { terminal.scrollLines(lines); } catch {}
  };
  // The middle button over a side is the middle button over the terminal
  // (terminal-mouse.js): back to where the CLI is writing, the keyboard in
  // it (toEnd). Over the drawn rows and the air around them alike, as the
  // wheel; a link in a drawn row has nothing of its own for this button.
  // Over the terminal itself it is the terminal's.
  const onSideMiddle = (event) => {
    if (event.button !== 1 || !docked || container.contains(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    toEnd();
  };
  // A press on a side is a press on the terminal: the keyboard goes to it.
  // What the press picked out is the terminal's own selection, which the
  // keyboard there copies and comments on. A press that began elsewhere is
  // not one: a drag selecting in the column's page or document that runs
  // past its edge and is let go of over a side is that page's, and leaves
  // the keyboard where it is. The window hears a review's press only as it
  // is let go of (web-viewer.js, 'rv-released'), so a release counts here
  // only when the window heard its press on a side.
  let pressedSide = null; // the side the press being held began on
  let releasedSide = null; // the side the release being dispatched began on
  const onPressDown = (event) => {
    const target = event.target;
    pressedSide = target && target.closest ? target.closest('.at-terminal-side') : null;
  };
  const onPressUp = () => {
    releasedSide = pressedSide;
    pressedSide = null;
  };
  window.addEventListener('pointerdown', onPressDown, true);
  window.addEventListener('mouseup', onPressUp, true);
  const onSideUp = (event) => {
    if (!docked || container.contains(event.target)) return;
    if (releasedSide !== event.currentTarget) return;
    if (event.target.closest && event.target.closest('.at-terminal-strip')) return; // its button is its own
    try { terminal.focus(); } catch {}
  };

  function buildSide(which) {
    const el = document.createElement('div');
    el.className = `at-terminal-side ${which}`;
    const strip = el.appendChild(document.createElement('div'));
    strip.className = 'at-terminal-strip';
    const name = strip.appendChild(document.createElement('span'));
    name.className = 'at-terminal-strip-name';
    name.textContent = which === 'left' ? 'Scrollback' : 'Terminal';
    const end = strip.appendChild(document.createElement('span'));
    end.className = 'at-terminal-strip-end';
    const note = end.appendChild(document.createElement('span'));
    note.className = 'at-terminal-strip-note';
    const body = el.appendChild(document.createElement('div'));
    body.className = 'at-terminal-body';
    const theme = (terminal.options && terminal.options.theme) || {};
    if (theme.background) el.style.setProperty('--at-terminal-ground', theme.background);
    if (theme.foreground) el.style.setProperty('--at-terminal-ink', theme.foreground);
    const text = body.appendChild(document.createElement('div'));
    text.className = 'at-terminal-text';
    // Ahead of the rows, as it is laid over them (z-index) and is no row.
    const veil = body.insertBefore(document.createElement('div'), text);
    veil.className = 'at-terminal-veil';
    // On the side whole: the frame under its sheet is the side's too.
    el.addEventListener('wheel', onSideWheel, { passive: false });
    el.addEventListener('mousedown', onSideMiddle);
    el.addEventListener('mouseup', onSideUp);
    // Pointed at is a pointer that moved over the side or turned its wheel
    // there, not one the side came up under: the double click that opens the
    // column from the pages is in the page's left margin, where the left
    // side then is, and a side that came forward for it would never be seen
    // at rest. Nor one held down in a press that began elsewhere: a drag
    // selecting in the page that runs over a side is reading the page, and
    // the side stays at rest under it.
    const point = (event) => {
      if (event.type === 'pointermove' && !event.movementX && !event.movementY) return;
      if (event.type === 'pointermove' && event.buttons && pressedSide !== el) return;
      el.classList.add('pointed');
      hoverWake();
    };
    el.addEventListener('pointermove', point);
    el.addEventListener('wheel', point, { passive: true });
    el.addEventListener('pointerleave', () => { el.classList.remove('pointed'); hoverRest(); });
    const side = { el, strip, note, body, text, veil, lines: [], drawn: [], said: '' };
    if (which === 'left') {
      // The line carried over from the right, under the sheet.
      side.carry = el.appendChild(document.createElement('div'));
      side.carry.className = 'at-terminal-text at-terminal-carry';
      side.carry.appendChild(document.createElement('div'));
      side.carried = null;
      const empty = el.appendChild(document.createElement('div'));
      empty.className = 'at-terminal-empty';
      empty.textContent = 'What scrolls out of the terminal is shown here.';
    }
    if (which === 'right') {
      // Scrolled back, the way to where the CLI is writing.
      const latest = end.appendChild(document.createElement('button'));
      latest.type = 'button';
      latest.textContent = 'Jump to latest';
      latest.hidden = true;
      latest.addEventListener('mousedown', (event) => event.preventDefault());
      latest.addEventListener('click', () => { try { terminal.scrollToBottom(); } catch {} });
      side.latest = latest;
      side.rows = body.appendChild(document.createElement('div'));
      side.rows.className = 'at-terminal-dock-rows';
    }
    return side;
  }

  // The sides the plan asks for, at its width, and the view told how much of
  // itself they take (full-view.js lays its column out between them).
  function lay(next) {
    plan = next;
    const host = slot.parentElement;
    const names = ['--at-terminal-left', '--at-terminal-right', '--at-terminal-under', '--at-terminal-top'];
    if (!plan) {
      unplace();
      if (sides) for (const side of [sides.left, sides.right]) if (side) side.el.remove();
      sides = null;
      picked = null;
      if (host) for (const name of names) host.style.removeProperty(name);
      return;
    }
    if (!sides) sides = { left: null, right: buildSide('right') };
    if (plan.sides === 2 && !sides.left) sides.left = buildSide('left');
    if (plan.sides === 1 && sides.left) { sides.left.el.remove(); sides.left = null; }
    for (const side of [sides.left, sides.right]) {
      if (!side) continue;
      // Beside the column a side is as wide as its columns need; under a
      // table the view gives it the whole row (full-view.js).
      side.el.classList.toggle('under', !!plan.under);
      side.el.style.width = plan.under ? '' : `${plan.side}px`;
      if (cell) side.el.style.setProperty('--at-cell-h', `${cell.height}px`);
      if (side.el.parentNode !== slot) slot.appendChild(side.el);
    }
    cover();
    if (host) {
      // Under a table or the column: the terminal's share of the view.
      const set = plan.under
        ? { '--at-terminal-under': `${plan.share}fr` }
        : {
          // The left's room: its side's, or the empty room that brings the
          // column toward the middle.
          '--at-terminal-left': `${sides.left ? plan.side : plan.empty || 0}px`,
          '--at-terminal-right': `${plan.side}px`,
        };
      for (const name of names) {
        if (name in set) host.style.setProperty(name, set[name]);
        else if (name !== '--at-terminal-top' || !plan.under) host.style.removeProperty(name);
      }
    }
  }

  // The sides of a terminal that is away are covered whole, the line under the
  // left's sheet too. A press or the wheel there is nothing to the terminal.
  function cover() {
    if (!sides) return;
    const says = away();
    for (const side of [sides.left, sides.right]) {
      if (!side || !!side.cover === !!says) continue;
      if (!says) { side.cover.remove(); side.cover = null; continue; }
      side.cover = side.el.appendChild(document.createElement('div'));
      side.cover.className = 'at-terminal-away';
      if (side === sides.right) side.cover.appendChild(says());
      for (const event of ['mousedown', 'mouseup', 'wheel']) side.cover.addEventListener(event, (e) => e.stopPropagation(), { passive: true });
    }
  }

  // `count` drawn rows in a side, in the terminal's font and on its grid.
  function setRows(side, count) {
    const options = terminal.options || {};
    for (const text of [side.text, side.carry]) {
      if (!text) continue;
      text.style.width = `${Math.ceil(plan.cols * cell.width)}px`;
      text.style.fontFamily = options.fontFamily || 'monospace';
      text.style.fontSize = `${options.fontSize || 15}px`;
      text.style.setProperty('--at-cell-w', `${cell.width}px`);
      text.style.setProperty('--at-cell-h', `${cell.height}px`);
    }
    side.carried = null;
    while (side.lines.length > count) side.lines.pop().remove();
    while (side.lines.length < count) side.lines.push(side.text.appendChild(document.createElement('div')));
    side.drawn = new Array(count).fill(null);
  }

  // The terminal's cell is the font's own advance, or a device pixel off it
  // (its GPU renderer rounds): the drawn rows are spaced to the cell.
  function spaceRows() {
    const side = sides.left || sides.right;
    if (!side.lines.length) return;
    const probe = document.createElement('span');
    probe.textContent = 'W'.repeat(40);
    side.lines[0].appendChild(probe);
    const advance = probe.getBoundingClientRect().width / 40;
    probe.remove();
    const spacing = advance > 0 && Math.abs(advance - cell.width) > 0.005 ? `${cell.width - advance}px` : '';
    for (const each of [sides.left, sides.right]) {
      if (!each) continue;
      each.text.style.letterSpacing = spacing;
      if (each.carry) each.carry.style.letterSpacing = spacing;
    }
  }

  // Room for the terminal in `slotEl`, before the view is ready for the
  // terminal itself: the document's column is where it will be when the
  // terminal comes. column: the document's own column in the view.
  function reserve(slotEl, { column, page, under: below = false } = {}) {
    if (!slotEl) return false;
    if (slot && slot !== slotEl) undock();
    hold();
    under = !!below;
    if (column) beside = column;
    if (page > 0) pageGiven = page;
    const size = cell || measureCell();
    if (!size) return false;
    ensureStyles();
    cell = size;
    if (!slot) window.addEventListener('resize', onViewResize);
    slot = slotEl;
    if (!docked) {
      // The view is still on its way to the width it will have: the
      // window's where a view fills the window, the screen's where the
      // window goes full screen with it.
      const host = slot.parentElement;
      const width = (fillsWindow ? window.innerWidth : window.screen && window.screen.width) || (host ? host.clientWidth : 0);
      lay(planFor(width));
    }
    return true;
  }

  function schedule() {
    if (scheduled || !docked) return;
    scheduled = requestAnimationFrame(() => { scheduled = 0; follow(); });
  }

  // Keeps the window on the last rows with anything on them, the drawn rows
  // on the rows above it, and the strips on where those are.
  function follow() {
    if (!docked || !cell) return;
    const buffer = terminal.buffer.active;
    const empty = emptyRowsBelow(terminal, shown);
    container.style.bottom = `${-Math.round(empty * cell.height)}px`;
    // The buffer row at the top of the window, and of what is drawn above it.
    const top = buffer.viewportY + terminal.rows - empty - shown;
    const first = top - (rowsEach - shown) - (sides.left ? rowsLeft : 0);
    paint(top);
    const said = linesAbove(first);
    const where = sides.left || sides.right;
    if (where.said !== said) { where.said = said; where.note.textContent = said; }
    // The right said it while it was alone (under a table): the left does now.
    if (where !== sides.right && sides.right.said) { sides.right.said = ''; sides.right.note.textContent = ''; }
    const back = buffer.viewportY < buffer.baseY;
    if (sides.right.latest.hidden === back) sides.right.latest.hidden = !back;
    // Nothing has scrolled out as far as the left yet.
    if (sides.left) sides.left.el.classList.toggle('empty', first + rowsLeft <= 0);
  }

  // top: the buffer row at the top of the terminal's window. The rows above
  // it fill the rest of the right side, and the rows above those the left:
  // the oldest is at the top left, and the reading goes down the left and
  // then down the right.
  function paint(top) {
    const palette = sides.palette || (sides.palette = paletteOf(terminal.options && terminal.options.theme));
    const above = rowsEach - shown;
    const parts = [[sides.right, top - above, above]];
    if (sides.left) parts.push([sides.left, top - above - rowsLeft, rowsLeft]);
    // What is picked out in the rows drawn here, from the first to the last.
    let found = null;
    const first = parts[parts.length - 1][1];
    // (To `top` itself: with no row drawn over the terminal's own, the
    // line carried under the left is the terminal's first.)
    try { found = typeof marks === 'function' ? marks(first, top) : null; } catch {}
    for (const [side, from, count] of parts) {
      side.from = from; // the buffer row its first drawn row shows (cellAt)
      if (!count) continue;
      const html = rowsHtml(terminal, from, count, palette, undefined, found);
      for (let i = 0; i < count; i += 1) {
        if (side.drawn[i] === html[i]) continue;
        side.drawn[i] = html[i];
        side.lines[i].innerHTML = html[i];
      }
    }
    if (sides.left) {
      // The right's first row, again under the left's sheet.
      const [html] = rowsHtml(terminal, top - above, 1, palette, undefined, found);
      if (sides.left.carried !== html) {
        sides.left.carried = html;
        sides.left.carry.firstChild.innerHTML = html;
      }
    }
    placePick(); // the rows have moved under what is picked out
    sides.carriedRow = top - above;
    markLit();
  }

  // The link under the pointer, { cells: [{ row, start, end }], pending },
  // picked out over the drawn rows it is in: an element on its cells in each,
  // where a mark in the row would have the row drawn again, and a
  // row drawn again loses the text picked out in it (the page's own
  // selection: a double click on a link is the first press of one).
  let picked = null;
  function pick(next) {
    picked = next || null;
    placePick();
  }
  function placePick() {
    if (!sides) return;
    for (const side of [sides.left, sides.right]) {
      if (!side) continue;
      const here = !picked || !cell ? [] : picked.cells
        .map(({ row, start, end }) => ({ index: row - side.from, start, end }))
        .filter(({ index }) => index >= 0 && index < side.lines.length);
      side.text.style.cursor = here.length ? 'pointer' : '';
      if (!side.picks) side.picks = [];
      while (side.picks.length < here.length) {
        const el = side.body.appendChild(document.createElement('div'));
        el.className = 'at-terminal-pick';
        side.picks.push(el);
      }
      side.picks.forEach((el, i) => {
        el.hidden = !here[i];
        if (!here[i]) return;
        const { index, start, end } = here[i];
        el.classList.toggle('pending', !!picked.pending);
        el.style.left = `${side.text.offsetLeft + start * cell.width}px`;
        el.style.top = `${side.text.offsetTop + index * cell.height}px`;
        el.style.width = `${(end - start) * cell.width}px`;
      });
    }
  }

  // The cell of the buffer a pointer is over in the drawn rows, { row, col },
  // or null where it is over the terminal itself or over no row (the line
  // carried over under the left is nothing to the pointer). A drawn row is
  // on the terminal's grid (setRows, spaceRows), so the column is the
  // distance along it in cells.
  function cellAt(event) {
    if (!docked || !sides || !cell) return null;
    const line = event && event.target && event.target.closest ? event.target.closest('.at-terminal-text > div') : null;
    if (!line) return null;
    for (const side of [sides.left, sides.right]) {
      const index = side ? side.lines.indexOf(line) : -1;
      if (index < 0) continue;
      const row = side.from + index;
      const col = Math.floor((event.clientX - line.getBoundingClientRect().left) / cell.width);
      return row >= 0 && col >= 0 && col < terminal.cols ? { row, col } : null;
    }
    return null;
  }

  // Where buffer row `row` is on the screen, { left, top, cellWidth,
  // cellHeight } in the window's own pixels, or null where it is not shown:
  // one of the drawn rows, or one of the terminal's own that its window
  // shows. What is put beside a row (a hint, a composer) is put by this.
  function rowBox(row) {
    if (!docked || !sides || !cell || !(row >= 0)) return null;
    // A caller that has just scrolled the terminal asks before the frame
    // that would draw the rows again: draw them now, so the answer is of
    // where the row is, not of where it was.
    if (scheduled) {
      cancelAnimationFrame(scheduled);
      scheduled = 0;
      follow();
    }
    for (const side of [sides.left, sides.right]) {
      const index = side && side.from != null ? row - side.from : -1;
      if (index < 0 || index >= side.lines.length) continue;
      const box = side.lines[index].getBoundingClientRect();
      return { left: box.left, top: box.top, cellWidth: cell.width, cellHeight: cell.height };
    }
    const line = row - terminal.buffer.active.viewportY;
    const screen = container.querySelector('.xterm-screen');
    if (line < 0 || line >= terminal.rows || !screen) return null;
    const box = screen.getBoundingClientRect();
    const shownBox = sides.right.rows.getBoundingClientRect();
    const top = box.top + line * cell.height;
    if (top < shownBox.top - 1 || top + cell.height > shownBox.bottom + 1) return null;
    return { left: box.left, top, cellWidth: cell.width, cellHeight: cell.height };
  }

  // The keyboard is the terminal's: in it, or in the composer of a
  // comment on it, which is drawn over the view (renderer.js).
  const terminalHasKeyboard = () => {
    const active = document.activeElement;
    if (container.contains(active)) return true;
    return !!(active && active.closest && active.closest('.terminal-comment-bubble'));
  };
  const markFocus = () => {
    if (!sides) return;
    const focused = docked && container.contains(document.activeElement);
    for (const side of [sides.left, sides.right]) if (side) side.el.classList.toggle('focused', focused);
    markAwake();
  };
  // Awake: the keyboard is the terminal's, the pointer is over a side, or
  // something calls the reader there (wake: the agent has asked, a
  // reference is marked, a search is in the terminal) until it rests.
  let hovered = false;
  let hoverTimer = null;
  const calls = new Set();
  const markAwake = () => {
    if (!sides) return;
    const awake = docked && (hovered || calls.size > 0 || terminalHasKeyboard());
    const called = Array.from(calls).join(' ');
    for (const side of [sides.left, sides.right]) {
      if (!side) continue;
      side.el.classList.toggle('awake', awake);
      if (called) side.el.dataset.calledBy = called;
      else delete side.el.dataset.calledBy;
    }
    markLit();
  };

  // Lit from a row (ref-line-light.js): the rows after it are at full
  // contrast, on whichever side shows them, and the rows up to it, the
  // reference's own included, stay faint under the side's veil. A side all
  // of whose rows come after it is lit whole; one all of whose rows come up
  // to it is at rest. Held across views, as the light is the terminal's.
  let litFrom = null; // a marker on the row, or null
  const litRow = () => (litFrom && !litFrom.isDisposed && litFrom.line >= 0 ? litFrom.line : null);
  // The rows a side shows, first and last, by buffer row.
  const sideRows = (side) => {
    if (!side || side.from == null) return null;
    if (side === sides.right) return { first: side.from, last: side.from + rowsEach - 1 };
    return { first: side.from, last: side.from + side.lines.length - 1 };
  };
  // Where the bottom of buffer row `row` is in a side's body, in pixels from
  // its top: one of its drawn rows, or one of the terminal's own.
  const rowFootIn = (side, row) => {
    const top = side.body.getBoundingClientRect().top;
    const index = row - side.from;
    if (index >= 0 && index < side.lines.length) return side.lines[index].getBoundingClientRect().bottom - top;
    const screen = container.querySelector('.xterm-screen');
    if (!screen || !cell) return 0;
    return screen.getBoundingClientRect().top + (row - terminal.buffer.active.viewportY + 1) * cell.height - top;
  };
  function markLit() {
    if (!sides) return;
    const row = docked && cell ? litRow() : null;
    for (const side of [sides.left, sides.right]) {
      if (!side) continue;
      const rows = row == null ? null : sideRows(side);
      const lit = !!rows && rows.last > row;
      const was = side.el.classList.contains('lit');
      if (was && !lit) {
        side.el.classList.add('unlit');
        requestAnimationFrame(() => requestAnimationFrame(() => side.el.classList.remove('unlit')));
      }
      side.el.classList.toggle('lit', lit);
      if (!lit) continue;
      const foot = rows.first > row ? 0 : Math.max(0, Math.round(rowFootIn(side, row)));
      const height = `${foot}px`;
      if (side.veil.style.height !== height) side.veil.style.height = height;
    }
    if (sides.left) {
      const carried = sides.carriedRow;
      sides.left.carry.classList.toggle('lit', row != null && carried != null && carried > row);
    }
  }
  // marker: what ref-line-light.js says the light starts after, or null.
  function light(marker) {
    if (litFrom === (marker || null)) return;
    litFrom = marker || null;
    markLit();
  }
  const wake = (reason) => {
    if (!docked || calls.has(reason)) return;
    calls.add(reason);
    markAwake();
  };
  const rest = (reason) => {
    if (!calls.delete(reason)) return;
    markAwake();
  };
  const hoverWake = () => {
    clearTimeout(hoverTimer);
    hoverTimer = null;
    if (hovered) return;
    hoverTimer = setTimeout(() => { hoverTimer = null; hovered = true; markAwake(); }, HOVER_IN_MS);
  };
  const hoverRest = () => {
    clearTimeout(hoverTimer);
    hoverTimer = null;
    if (!hovered) return;
    hoverTimer = setTimeout(() => { hoverTimer = null; hovered = false; markAwake(); }, HOVER_OUT_MS);
  };
  const onDocumentFocus = () => setTimeout(markAwake, 0);

  // The terminal itself, into the right side.
  let owedKeyboard = false; // it had the keyboard when it was moved
  function place() {
    if (docked) return;
    if (!home) home = { parent: container.parentNode, next: container.nextSibling };
    const hadFocus = container.contains(document.activeElement);
    sides.right.rows.appendChild(container);
    container.classList.add('at-docked');
    // The side turns its surface over as one; the terminal's own filter
    // under an open viewer (viewer-band.js) is not for this surface.
    container.style.filter = 'none';
    docked = true;
    const on = (event, handler) => {
      if (typeof terminal[event] !== 'function') return;
      const subscription = terminal[event](handler);
      if (subscription && subscription.dispose) subscriptions.push(subscription);
    };
    on('onRender', schedule);
    on('onScroll', schedule);
    container.addEventListener('focusin', markFocus);
    container.addEventListener('focusout', markFocus);
    document.addEventListener('focusin', onDocumentFocus);
    document.addEventListener('focusout', onDocumentFocus);
    // Moving it dropped the keyboard, and it cannot be given back yet: a
    // side's rows are not shown until they are laid out (arrange).
    owedKeyboard = hadFocus;
    if (typeof onDock === 'function') { try { onDock(); } catch {} }
  }

  // Home again, still at the view's width: the width goes back when the
  // hold does (release, settle), so a view that follows (another document
  // opened in the column, the column again from the pages) finds the
  // terminal as it left it.
  function unplace() {
    if (!docked) return;
    for (const subscription of subscriptions.splice(0)) subscription.dispose();
    if (scheduled) cancelAnimationFrame(scheduled);
    scheduled = 0;
    container.removeEventListener('focusin', markFocus);
    container.removeEventListener('focusout', markFocus);
    document.removeEventListener('focusin', onDocumentFocus);
    document.removeEventListener('focusout', onDocumentFocus);
    clearTimeout(hoverTimer);
    hoverTimer = null;
    hovered = false;
    calls.clear();
    const hadFocus = container.contains(document.activeElement);
    container.classList.remove('at-docked');
    for (const property of ['width', 'height', 'bottom', 'filter']) container.style[property] = '';
    const { parent, next } = home;
    parent.insertBefore(container, next && next.parentNode === parent ? next : null);
    if (hadFocus) { try { terminal.focus(); } catch {} }
    docked = false;
    if (typeof onUndock === 'function') { try { onUndock(); } catch {} }
  }

  // The sides and the grid, for the view as it now is: its width says how
  // many sides and how wide, and a side's height how many rows. The grid
  // takes the width; its rows stay the ones it had.
  function arrange() {
    const host = slot.parentElement;
    lay(planFor(host ? host.clientWidth : 0));
    if (!plan) return false;
    const count = Math.floor((sides.right.body.clientHeight - PAD_TOP - FOOT) / cell.height);
    if (!(count >= MIN_ROWS)) { lay(null); return false; }
    rowsEach = count;
    rowsLeft = count - LEFT_SHORT;
    shown = Math.min(held.rows, rowsEach);
    place();
    const width = `${Math.ceil(plan.cols * cell.width) + strip()}px`;
    sides.right.rows.style.width = width;
    sides.right.rows.style.height = `${Math.round(shown * cell.height)}px`;
    container.style.width = width;
    container.style.height = `${Math.ceil(held.rows * cell.height)}px`;
    if (terminal.cols !== plan.cols || terminal.rows !== held.rows) terminal.resize(plan.cols, held.rows);
    setRows(sides.right, rowsEach - shown);
    if (sides.left) setRows(sides.left, rowsLeft);
    spaceRows();
    for (const side of [sides.left, sides.right]) if (side) side.el.classList.add('ready');
    // In sight now: the keyboard the move took from the terminal (place).
    if (owedKeyboard) {
      owedKeyboard = false;
      if (!container.contains(document.activeElement)) { try { terminal.focus(); } catch {} }
    }
    // Where the terminal begins under a table, for what is put over it (the
    // bar of a search in it, index.html): beside the column that is the
    // view's own top.
    if (plan.under && host) host.style.setProperty('--at-terminal-top', `${Math.round(sides.right.el.getBoundingClientRect().top)}px`);
    markFocus();
    follow();
    return true;
  }

  // The terminal itself, into the room reserved for it, at the width the
  // view now has. column: the document's own column in the view, which the
  // sides are beside; page: what the view's page needs across, where it is
  // not an element to measure.
  function dock(slotEl, { column, page, under: below = false } = {}) {
    // Already there, and laid out as this view has it (reserve may have
    // said which before the view was ready for the terminal).
    if (docked && slot === slotEl && plan && !!plan.table === !!below) return true;
    if (!reserve(slotEl, { column, page, under: below })) return false;
    asked = true;
    return arrange();
  }

  // The view's size changed (the screen's resolution, another display):
  // once it is still, the sides are laid out for the size it has now, which
  // may cost the grid a change of width.
  const onViewResize = () => {
    clearTimeout(relayout);
    relayout = setTimeout(rearrange, 250);
  };
  function rearrange() {
    // A view that has not shown the terminal yet shows it when it is
    // ready; one that had no room for it shows it when it has.
    if (!asked || !slot || !slot.isConnected) return;
    arrange();
  }

  // from: the slot of the view that is leaving. Another view may have the
  // terminal by then (a document opened from the terminal beside a review),
  // and is left with it.
  function undock(from) {
    if (!slot || (from && from !== slot)) return false;
    window.removeEventListener('resize', onViewResize);
    clearTimeout(relayout);
    lay(null);
    beside = null;
    pageGiven = 0;
    under = false;
    asked = false;
    slot = null;
    cell = null;
    return true;
  }

  return {
    hold,
    release,
    settle,
    expectView,
    reserve,
    dock,
    undock,
    rearrange,
    // away has another answer.
    cover,
    isHeld: () => { settle(); return !!held; },
    isDocked: () => docked,
    // A view has the room for the terminal and has yet to put it there, once its
    // window is still.
    isComing: () => !!plan && !docked,
    // Over the terminal here, for what it has to say; null while it is at home.
    strip: () => (docked && sides ? sides.right.strip : null),
    // A key or a press here is the terminal's, whatever view is around it.
    owns: (target) => docked && !!target && container.contains(target),
    // On either side, the ground under its sheet included: not the page's.
    inSide: (target) => docked && !!target && !!sides
      && [sides.left, sides.right].some((side) => side && side.el.contains(target)),
    wake,
    rest,
    light,
    // The buffer row the light starts after, while it does, for tests.
    litFrom: () => litRow(),
    isAwake: (reason) => (reason ? calls.has(reason) : !!(sides && sides.right && sides.right.el.classList.contains('awake'))),
    hasFocus: () => docked && container.contains(document.activeElement),
    // What the drawn rows show has changed without the buffer changing (a
    // search's matches).
    repaint: schedule,
    cellAt,
    rowBox,
    pick,
    focus: () => { if (docked) { try { terminal.focus(); } catch {} } },
  };
}

module.exports = {
  createTerminalDock, columnRoom, planSides, planUnder, emptyRowsBelow, MAX_COLS, MIN_COLS, PAGE_LEAST, PAGE_WIDTH, UNDER_COLUMN,
};
