// The terminal shown inside a full-screen view: beside the md viewer's
// single column, so a prompt can be typed and its answer read without
// leaving the document. The column stands in the middle of the screen and
// the terminal fills what is beside it, top to bottom: on the right the live
// terminal, its prompt at the bottom right, and on the left what has
// scrolled out of the right, so the two read on from one another as one
// terminal, left then right. On a screen with too little beside a column in
// its middle for both, the column stands at the left and the terminal has
// the right.
//
// The right's last rows are the terminal itself, moved into the view and
// moved back, not a copy: its keys, its mouse and what the CLI draws are
// what they are at home. The rows above them, and the left, are drawn from
// its buffer (src/terminal-rows.js): rows to read, select and scroll, with
// none of the terminal's own layers.
//
// Beside a page the terminal is light, as the page is: its surface is the
// terminal's own, turned over (a filter, so every colour a CLI names keeps
// its hue and trades light for dark, the ones it gives as numbers too). A
// dark terminal either side of a white page is the hardest edge a screen
// can show, twice.
//
// What it costs is a change of the grid's size, and a CLI that draws inline
// answers one by repainting its screen while the terminal re-wraps what is
// above it. Where the two disagree, a stale copy of part of the screen is
// left in the scrollback. Measured with Claude Code's inline renderer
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
//   - While a view owns the screen, nothing else re-fits the grid: the
//     window going full screen and coming back would grow and shrink it
//     under the view, where nobody sees it (hold, release).
//
// Every size here is counted in the terminal's own cells against the view,
// so a laptop's screen, a large display and either at a larger text size
// each get what they hold.

const { paletteOf, rowsHtml } = require('./terminal-rows');

const STYLE_ID = 'at-terminal-dock-style';
// A measure prose reads at; a CLI's tables and diffs still fit most of it.
const MAX_COLS = 100;
// A side is worth its rows from this size up. Claude Code lays its
// transcript out again at the width it is given and reads well at this one
// (its tables become lists); narrower, a line holds a few words.
const MIN_COLS = 36;
const MIN_ROWS = 8;
// The least the document's column is narrowed to, scrollbar and all, so the
// terminal has its least width beside it; on a screen without room for both
// the view has no terminal.
const PAGE_MIN = 600;
// The document's column with its scrollbar's strips, where it cannot be
// measured.
const PAGE_WIDTH = 702;
// Around a side's rows: air between them and the strip, the bar and the
// side's edges, so the rows are a block of text in the side as the
// document's are on its page, and not a wall of it from edge to edge. What
// is left over of the height after whole rows goes to the top.
const PAD_LEFT = 20;
const PAD_RIGHT = 2; // past the strip xterm keeps for its scrollbar
const PAD_TOP = 32;
const PAD_BOTTOM = 24;
const BORDER = 1;
const STRIP = 27; // the strip over a side's rows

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
      /* No line where a side meets the column: the view's ground there is
         the side's own surface (src/full-view.js, FRAME), one frame round
         the sheet, and the sheet's edge is what parts them. The pixel is
         still the side's, and counted (chrome). */
      --at-side-line: transparent;
      /* The surface under it, as the filter and the wash leave it. */
      --at-side-strip: #e7eaf0;
    }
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
    }
    .at-terminal-strip-name { font-weight: 500; color: #4b5563; transition: color 160ms ease; }
    .at-terminal-strip-note { margin-left: auto; font-variant-numeric: tabular-nums; }
    .at-terminal-strip button {
      margin: 0; padding: 2px 8px; border: 1px solid rgba(15, 23, 42, 0.22); border-radius: 4px;
      background: #f6f8fa; color: #1f2937; font: inherit; cursor: pointer;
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
    .at-terminal-side.focused .at-terminal-strip-name { color: #111827; }
    .at-terminal-side.right.focused .at-terminal-strip { box-shadow: inset 0 -2px 0 var(--at-hue, #58a6ff); }
    /* The terminal's surface, turned over: light, as the page beside it is.
       Turned over it is a neutral near-white; the wash over it (the side's
       ::after, outside the filter) brings it to the view's cool ground, a
       step under it, so the page is the lightest thing on the screen. */
    .at-terminal-body {
      position: relative; flex: 1 1 auto; min-height: 0; overflow: hidden; box-sizing: border-box;
      display: flex; flex-direction: column; justify-content: flex-end;
      padding: 0 0 ${PAD_BOTTOM}px ${PAD_LEFT}px;
      background: var(--at-terminal-ground, #0c0c0c); color: var(--at-terminal-ink, #cccccc);
      filter: invert(1) hue-rotate(180deg) brightness(1.012);
    }
    .at-terminal-side::after {
      content: ''; position: absolute; left: 0; right: 0; top: ${STRIP}px; bottom: 0;
      background: #eff3f9; mix-blend-mode: multiply; pointer-events: none;
    }
    /* While the keyboard is in the document the terminal's ink is eased
       toward its ground, by the measure the terminal under an open viewer
       recedes by (viewer-band.js, whose knob this is); with the keyboard in
       the terminal it is itself. */
    .at-terminal-body > * {
      opacity: calc(1 - var(--vb-term-dim, 0.22) * 0.9);
      transition: opacity 200ms ease;
    }
    .at-terminal-side.focused .at-terminal-body > *,
    .at-terminal-side.pointed .at-terminal-body > * { opacity: 1; }
    /* The scrollback fades with age: its oldest rows, at the top of the
       left, are the faintest, and its newest meet the terminal's own ink
       where the right takes over. The side's ground laid over its rows,
       thinning downward (inside the filter, so it turns over with them).
       Pointed at, or with the keyboard in the terminal, it is all there. */
    .at-terminal-side.left .at-terminal-body::after {
      content: ''; position: absolute; inset: 0; pointer-events: none;
      background: linear-gradient(to bottom,
        color-mix(in srgb, var(--at-terminal-ground, #0c0c0c) 60%, transparent) 0%,
        color-mix(in srgb, var(--at-terminal-ground, #0c0c0c) 32%, transparent) 38%,
        transparent 78%);
      transition: opacity 200ms ease;
    }
    .at-terminal-side.left.focused .at-terminal-body::after,
    .at-terminal-side.left.pointed .at-terminal-body::after { opacity: 0; }
    /* Until the terminal is in it, a side is its surface and nothing on it:
       its width is the view's to give, and is known when the view is still. */
    .at-terminal-side:not(.ready) .at-terminal-body > * { visibility: hidden; }
    .at-terminal-side.ready .at-terminal-body > * { animation: at-terminal-dock-in 180ms ease-out; }
    @keyframes at-terminal-dock-in { from { opacity: 0; } }
    @media (prefers-reduced-motion: reduce) {
      .at-terminal-side.ready .at-terminal-body > * { animation: none; }
      .at-terminal-body > *, .at-terminal-body::after, .at-terminal-strip, .at-terminal-strip-name { transition: none; }
    }
    /* Rows drawn from the buffer: text. */
    .at-terminal-text {
      flex: 0 0 auto; overflow: hidden; white-space: pre; font-variant-ligatures: none;
      cursor: text; user-select: text; -webkit-user-select: text;
    }
    .at-terminal-text > div { height: var(--at-cell-h); line-height: var(--at-cell-h); overflow: hidden; }
    /* Picked-out text, in a colour that turns over to the page's own. */
    .at-terminal-text ::selection { background: #0f335c; color: inherit; }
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
// a side spends that is not cells (its padding, the scrollbar's strip, its
// border). With room either side of a column in the middle, both sides, as
// wide as each other; with less, the right side alone, the column given its
// own width first and narrowed only for the terminal's least; with less than
// that, null. side: a side's width, to the pixel its columns need.
function planSides({ width, page, cellWidth, chrome = 0 }) {
  if (!(width > 0) || !(cellWidth > 0)) return null;
  const colsIn = (room) => Math.min(MAX_COLS, Math.floor((room - chrome) / cellWidth));
  const sideOf = (cols) => Math.ceil(cols * cellWidth) + chrome;
  const both = colsIn(Math.floor((width - page) / 2));
  if (both >= MIN_COLS) return { sides: 2, cols: both, side: sideOf(both) };
  let one = colsIn(width - page);
  if (one < MIN_COLS) {
    if (width - sideOf(MIN_COLS) < PAGE_MIN) return null;
    one = MIN_COLS;
  }
  return { sides: 1, cols: one, side: sideOf(one) };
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
function createTerminalDock({ terminal, container, fit, covered, measure, fillsWindow = false } = {}) {
  let held = null; // the grid a view found: { cols, rows }
  let free = false; // no view needs the hold any more
  let slot = null; // the view's element the sides are put in
  let beside = null; // the document's column in that view
  let sides = null; // { left, right }: left only where the column has both
  let plan = null; // what the view's width gives: planSides
  let docked = false; // the terminal is in the right side
  let home = null; // where it lives otherwise
  let cell = null;
  let rowsEach = 0; // rows a side holds
  let shown = 0; // of them, the terminal's own, at the bottom of the right
  let wheel = 0;
  let relayout = 0;
  let scheduled = 0;
  let subscriptions = [];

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
  const chrome = () => PAD_LEFT + gutter() + PAD_RIGHT + BORDER;

  // What the document needs across: its column at its full measure, and the
  // strips its scrollbar keeps either side of it.
  const pageRoom = () => {
    const column = beside && beside.isConnected ? beside : null;
    if (!column) return PAGE_WIDTH;
    const measureOf = parseFloat(window.getComputedStyle(column).maxWidth);
    const own = measureOf > 0 ? measureOf : column.getBoundingClientRect().width;
    const scroller = column.parentElement;
    const strips = scroller ? Math.max(0, scroller.offsetWidth - scroller.clientWidth) : 0;
    return own > 0 ? Math.ceil(own) + strips : PAGE_WIDTH;
  };

  // The terminal's box at home, in whole pixels.
  const boxAtHome = () => `${container.clientWidth}x${container.clientHeight}`;

  // A view has taken the screen: the grid stays as it is until release().
  function hold() {
    free = false;
    if (!held) held = { cols: terminal.cols, rows: terminal.rows, box: boxAtHome() };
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
  // A press on a side is a press on the terminal: the keyboard goes to it,
  // unless the press picked out text to copy.
  const onSideUp = (event) => {
    if (!docked || container.contains(event.target)) return;
    const selection = window.getSelection && window.getSelection();
    if (selection && !selection.isCollapsed) return;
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
    const note = strip.appendChild(document.createElement('span'));
    note.className = 'at-terminal-strip-note';
    const body = el.appendChild(document.createElement('div'));
    body.className = 'at-terminal-body';
    const theme = (terminal.options && terminal.options.theme) || {};
    if (theme.background) body.style.setProperty('--at-terminal-ground', theme.background);
    if (theme.foreground) body.style.setProperty('--at-terminal-ink', theme.foreground);
    const text = body.appendChild(document.createElement('div'));
    text.className = 'at-terminal-text';
    body.addEventListener('wheel', onSideWheel, { passive: false });
    body.addEventListener('mouseup', onSideUp);
    // Pointed at is a pointer that moved over the side or turned its wheel
    // there, not one the side came up under: the double click that opens the
    // column from the pages is in the page's left margin, where the left
    // side then is, and a side that came forward for it would never be seen
    // at rest.
    const point = (event) => {
      if (event.type === 'pointermove' && !event.movementX && !event.movementY) return;
      el.classList.add('pointed');
    };
    el.addEventListener('pointermove', point);
    body.addEventListener('wheel', point, { passive: true }); // on the body: its own wheel listener stops the event there
    el.addEventListener('pointerleave', () => el.classList.remove('pointed'));
    const side = { el, strip, note, body, text, lines: [], drawn: [], said: '' };
    if (which === 'left') {
      const empty = el.appendChild(document.createElement('div'));
      empty.className = 'at-terminal-empty';
      empty.textContent = 'What scrolls out of the terminal is shown here.';
    }
    if (which === 'right') {
      // Scrolled back, the way to where the CLI is writing.
      const latest = strip.appendChild(document.createElement('button'));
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
    if (!plan) {
      unplace();
      if (sides) for (const side of [sides.left, sides.right]) if (side) side.el.remove();
      sides = null;
      if (host) for (const name of ['--at-terminal-left', '--at-terminal-right']) host.style.removeProperty(name);
      return;
    }
    if (!sides) sides = { left: null, right: buildSide('right') };
    if (plan.sides === 2 && !sides.left) sides.left = buildSide('left');
    if (plan.sides === 1 && sides.left) { sides.left.el.remove(); sides.left = null; }
    for (const side of [sides.left, sides.right]) {
      if (!side) continue;
      side.el.style.width = `${plan.side}px`;
      if (side.el.parentNode !== slot) slot.appendChild(side.el);
    }
    if (host) {
      host.style.setProperty('--at-terminal-left', sides.left ? `${plan.side}px` : '0px');
      host.style.setProperty('--at-terminal-right', `${plan.side}px`);
    }
  }

  // `count` drawn rows in a side, in the terminal's font and on its grid.
  function setRows(side, count) {
    const options = terminal.options || {};
    side.text.style.width = `${Math.ceil(plan.cols * cell.width)}px`;
    side.text.style.fontFamily = options.fontFamily || 'monospace';
    side.text.style.fontSize = `${options.fontSize || 15}px`;
    side.text.style.setProperty('--at-cell-w', `${cell.width}px`);
    side.text.style.setProperty('--at-cell-h', `${cell.height}px`);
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
    for (const each of [sides.left, sides.right]) if (each) each.text.style.letterSpacing = spacing;
  }

  // Room for the terminal in `slotEl`, before the view is ready for the
  // terminal itself: the document's column is where it will be when the
  // terminal comes. column: the document's own column in the view.
  function reserve(slotEl, { column } = {}) {
    if (!slotEl) return false;
    if (slot && slot !== slotEl) undock();
    hold();
    if (column) beside = column;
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
      lay(planSides({ width, page: pageRoom(), cellWidth: cell.width, chrome: chrome() }));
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
    const first = top - (rowsEach - shown) - (sides.left ? rowsEach : 0);
    paint(top);
    const said = linesAbove(first);
    const where = sides.left || sides.right;
    if (where.said !== said) { where.said = said; where.note.textContent = said; }
    const back = buffer.viewportY < buffer.baseY;
    if (sides.right.latest.hidden === back) sides.right.latest.hidden = !back;
    // Nothing has scrolled out as far as the left yet.
    if (sides.left) sides.left.el.classList.toggle('empty', first + rowsEach <= 0);
  }

  // top: the buffer row at the top of the terminal's window. The rows above
  // it fill the rest of the right side, and the rows above those the left:
  // the oldest is at the top left, and the reading goes down the left and
  // then down the right.
  function paint(top) {
    const palette = sides.palette || (sides.palette = paletteOf(terminal.options && terminal.options.theme));
    const above = rowsEach - shown;
    const parts = [[sides.right, top - above, above]];
    if (sides.left) parts.push([sides.left, top - above - rowsEach, rowsEach]);
    for (const [side, from, count] of parts) {
      if (!count) continue;
      const html = rowsHtml(terminal, from, count, palette);
      for (let i = 0; i < count; i += 1) {
        if (side.drawn[i] === html[i]) continue;
        side.drawn[i] = html[i];
        side.lines[i].innerHTML = html[i];
      }
    }
  }

  const markFocus = () => {
    if (!sides) return;
    const focused = docked && container.contains(document.activeElement);
    for (const side of [sides.left, sides.right]) if (side) side.el.classList.toggle('focused', focused);
  };

  // The terminal itself, into the right side.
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
    if (hadFocus) { try { terminal.focus(); } catch {} } // moving it dropped the keyboard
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
    const hadFocus = container.contains(document.activeElement);
    container.classList.remove('at-docked');
    for (const property of ['width', 'height', 'bottom', 'filter']) container.style[property] = '';
    const { parent, next } = home;
    parent.insertBefore(container, next && next.parentNode === parent ? next : null);
    if (hadFocus) { try { terminal.focus(); } catch {} }
    docked = false;
  }

  // The sides and the grid, for the view as it now is: its width says how
  // many sides and how wide, and a side's height how many rows. The grid
  // takes the width; its rows stay the ones it had.
  function arrange() {
    const host = slot.parentElement;
    lay(planSides({ width: host ? host.clientWidth : 0, page: pageRoom(), cellWidth: cell.width, chrome: chrome() }));
    if (!plan) return false;
    const count = Math.floor((sides.right.body.clientHeight - PAD_TOP - PAD_BOTTOM) / cell.height);
    if (!(count >= MIN_ROWS)) { lay(null); return false; }
    rowsEach = count;
    shown = Math.min(held.rows, rowsEach);
    place();
    const width = `${Math.ceil(plan.cols * cell.width) + gutter()}px`;
    sides.right.rows.style.width = width;
    sides.right.rows.style.height = `${Math.round(shown * cell.height)}px`;
    container.style.width = width;
    container.style.height = `${Math.ceil(held.rows * cell.height)}px`;
    if (terminal.cols !== plan.cols || terminal.rows !== held.rows) terminal.resize(plan.cols, held.rows);
    setRows(sides.right, rowsEach - shown);
    if (sides.left) setRows(sides.left, rowsEach);
    spaceRows();
    for (const side of [sides.left, sides.right]) if (side) side.el.classList.add('ready');
    markFocus();
    follow();
    return true;
  }

  // The terminal itself, into the room reserved for it, at the width the
  // view now has. column: the document's own column in the view, which the
  // sides are beside.
  function dock(slotEl, { column } = {}) {
    if (docked && slot === slotEl) return true;
    if (!reserve(slotEl, { column })) return false;
    return arrange();
  }

  // The view's size changed (the screen's resolution, another display):
  // once it is still, the sides are laid out for the size it has now, which
  // may cost the grid a change of width.
  const onViewResize = () => {
    clearTimeout(relayout);
    relayout = setTimeout(() => {
      // A view that has not shown the terminal yet shows it when it is ready.
      if (!docked || !slot || !slot.isConnected) return;
      arrange();
    }, 250);
  };

  function undock() {
    if (!slot) return false;
    window.removeEventListener('resize', onViewResize);
    clearTimeout(relayout);
    lay(null);
    beside = null;
    slot = null;
    cell = null;
    return true;
  }

  return {
    hold,
    release,
    settle,
    reserve,
    dock,
    undock,
    isHeld: () => { settle(); return !!held; },
    isDocked: () => docked,
    // A key or a press here is the terminal's, whatever view is around it.
    owns: (target) => docked && !!target && container.contains(target),
    hasFocus: () => docked && container.contains(document.activeElement),
    focus: () => { if (docked) { try { terminal.focus(); } catch {} } },
  };
}

module.exports = {
  createTerminalDock, planSides, emptyRowsBelow, MAX_COLS, MIN_COLS, PAGE_MIN,
};
