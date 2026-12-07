// The terminal shown inside a full-screen view: around the md viewer's
// single column, so a prompt can be typed and its answer read without
// leaving the document. Under the column, at the bottom centre, are the live
// terminal's last rows at a reading width; in the margins beside the column
// is what has scrolled out of them, the older rows on the left and the newer
// on the right, so the three read left, right, bottom as one terminal.
//
// The bottom is the terminal itself, moved into the view and moved back, not
// a copy: its keys, its mouse and what the CLI draws are what they are at
// home. The margins are drawn from its buffer (src/terminal-rows.js): rows
// to read, select and scroll, with none of the terminal's own layers.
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
//     rows it had, and the view shows the last of them through a window, as
//     the viewer's band covers the terminal's top without resizing it.
//   - Its width changes when the terminal is first shown in a view, and
//     back when the terminal itself is next in sight: not on leaving the
//     view for the viewer's pages, which cover the terminal whole, so going
//     between the pages and the column any number of times costs nothing.
//   - While a view owns the screen, nothing else re-fits the grid: the
//     window going full screen and coming back would grow and shrink it
//     under the view, where nobody sees it (hold, release).
//
// Every size here is counted in the terminal's own cells against the screen
// the view fills, so a laptop's screen, a large display and either at a
// larger text size each get what they hold: the rows under the column are a
// share of the screen's height, the margins are used from the width a CLI
// can still be read at, and a screen with less beside its column shows the
// terminal under the column alone, at a reading width.

const { paletteOf, rowsHtml } = require('./terminal-rows');

const STYLE_ID = 'at-terminal-dock-style';
// A measure prose reads at; a CLI's tables and diffs still fit most of it.
const MAX_COLS = 100;
const MIN_COLS = 20;
// Rows shown under the column: a prompt, its footer, and the last lines of
// the answer above. On a short screen, fewer: the document keeps the larger
// part of the height, down to the rows a prompt and a question need.
const SHOWN_ROWS = 16;
const SHOWN_MIN_ROWS = 10;
const SHOWN_SHARE = 0.36;
// A margin is worth its rows from this size up. Claude Code lays its
// transcript out again at the width it is given and reads well at this one
// (its tables become lists); narrower, a line holds a few words, and the
// terminal is shown under the column alone.
const MARGIN_MIN_COLS = 36;
const MARGIN_MIN_ROWS = 8;
// Around a margin: to the column, the screen's edge, the top and the bottom.
const MARGIN_GAP = 12;
const MARGIN_PAD_X = 20; // its own padding, both sides together
const MARGIN_PAD_Y = 16;

function ensureStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .at-terminal-dock {
      flex: 0 0 auto; box-sizing: content-box; max-width: 100%; padding: 8px 2px 0 12px;
      background: #0c0c0c; border-radius: 8px 8px 0 0;
      box-shadow: 0 -1px 0 rgba(15, 23, 42, 0.5), 0 -6px 18px rgba(15, 23, 42, 0.14);
      /* Beside the document it recedes, as the terminal under an open viewer
         does (viewer-band.js, whose measure this is). */
      filter: contrast(calc(1 - var(--vb-term-dim, 0.22) * 0.8)) brightness(calc(1 + var(--vb-term-dim, 0.22) * 0.5));
      transition: filter 240ms ease;
      /* Until the terminal is in it, it is room kept and nothing to see: its
         width is the view's to give, and is known when the view is still. */
      visibility: hidden;
    }
    .at-terminal-dock.ready { visibility: visible; }
    .at-terminal-dock.ready, .at-terminal-margin { animation: at-terminal-dock-in 180ms ease-out; }
    @keyframes at-terminal-dock-in { from { opacity: 0; } to { opacity: 1; } }
    @media (prefers-reduced-motion: reduce) {
      .at-terminal-dock.ready, .at-terminal-margin { animation: none; }
    }
    /* The keyboard is here: itself again, with the session's hue along the
       top, as the band's divider wears it. */
    .at-terminal-dock.focused {
      filter: none;
      box-shadow: 0 -2px 0 var(--at-hue, #58a6ff), 0 -6px 18px rgba(15, 23, 42, 0.14);
    }
    /* The window onto the terminal's last rows: whole rows, and no more. */
    .at-terminal-dock-rows { position: relative; overflow: hidden; }
    .at-terminal-dock-rows > #terminal {
      position: absolute; left: 0; bottom: 0; margin: 0; transition: none;
    }
    /* What has scrolled out of that window, beside the document: the same
       surface, receding and coming forward with it. Its rows are text. */
    .at-terminal-margin {
      position: absolute; z-index: 1; box-sizing: border-box; overflow: hidden;
      padding: 8px 8px 8px 12px; border-radius: 8px;
      background: #0c0c0c; color: #cccccc; white-space: pre; font-variant-ligatures: none;
      box-shadow: 0 0 0 1px rgba(15, 23, 42, 0.5), 0 6px 18px rgba(15, 23, 42, 0.14);
      filter: contrast(calc(1 - var(--vb-term-dim, 0.22) * 0.8)) brightness(calc(1 + var(--vb-term-dim, 0.22) * 0.5));
      transition: filter 240ms ease;
      cursor: text; user-select: text; -webkit-user-select: text;
    }
    .at-terminal-margin.focused { filter: none; }
    .at-terminal-margin > div { height: var(--at-cell-h); line-height: var(--at-cell-h); overflow: hidden; }
    /* A character that may not be a cell wide in the font, held to its cells. */
    .at-terminal-margin .w1, .at-terminal-margin .w2 { display: inline-block; letter-spacing: 0; }
    .at-terminal-margin .w1 { width: var(--at-cell-w); }
    .at-terminal-margin .w2 { width: calc(var(--at-cell-w) * 2); }
  `;
  document.head.appendChild(style);
}

// The width to give the terminal in a view `available` pixels wide.
function chooseCols({ available, cellWidth, gutter = 0 }) {
  const across = Math.floor((available - gutter) / cellWidth);
  return Math.max(MIN_COLS, Math.min(MAX_COLS, across));
}

// How many of the terminal's rows to show under the column, on a screen
// `screenHeight` pixels high: its share of the height in whole rows, between
// the least and the most, and never more rows than the terminal has.
function chooseRows({ screenHeight, cellHeight, rows }) {
  const share = screenHeight > 0 && cellHeight > 0 ? Math.floor(screenHeight * SHOWN_SHARE / cellHeight) : SHOWN_ROWS;
  return Math.max(1, Math.min(rows, Math.max(SHOWN_MIN_ROWS, Math.min(SHOWN_ROWS, share))));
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

// terminal: the xterm instance. container: the element it was opened in.
// fit: sizes the grid to the container at home. covered: true while the
// terminal at home is out of sight whole (under a viewer's full band).
// measure: the size of one cell, in pixels, or null while the terminal is
// not laid out.
function createTerminalDock({ terminal, container, fit, covered, measure } = {}) {
  let held = null; // the grid a view found: { cols, rows }
  let free = false; // no view needs the hold any more
  let slot = null; // the view's element the terminal is to be shown in
  let frame = null; // its box in the slot
  let rows = null; // the window onto its last rows, in the frame
  let docked = false; // the terminal is in the frame
  let home = null; // where it lives otherwise, and what it measured there
  let margins = null; // the rows above the window, beside the view's column
  let beside = null; // that column
  let relayout = 0;
  let cell = null;
  let shown = 0;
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

  const colsFor = (slotEl) => chooseCols({
    // Less the frame's own padding.
    available: (slotEl.clientWidth || window.innerWidth) - 14, cellWidth: cell.width, gutter: gutter(),
  });
  const widthFor = (slotEl) => `${Math.ceil(colsFor(slotEl) * cell.width) + gutter()}px`;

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

  // Room for the terminal in `slotEl`, at its final height, before the view
  // is ready for the terminal itself: nothing above it moves when it comes.
  function reserve(slotEl) {
    if (!slotEl) return false;
    if (slot && slot !== slotEl) undock();
    hold();
    const size = cell || measureCell();
    if (!size) return false;
    ensureStyles();
    cell = size;
    // The view fills the screen, and is still on its way there.
    shown = chooseRows({ screenHeight: window.screen ? window.screen.height : 0, cellHeight: cell.height, rows: held.rows });
    if (!frame) {
      frame = document.createElement('div');
      frame.className = 'at-terminal-dock';
      rows = document.createElement('div');
      rows.className = 'at-terminal-dock-rows';
      frame.appendChild(rows);
    }
    rows.style.height = `${Math.round(shown * cell.height)}px`;
    rows.style.width = widthFor(slotEl);
    if (frame.parentNode !== slotEl) slotEl.appendChild(frame);
    slot = slotEl;
    return true;
  }

  function schedule() {
    if (scheduled || !docked) return;
    scheduled = requestAnimationFrame(() => { scheduled = 0; follow(); });
  }

  // Keeps the window on the last rows with anything on them, and the
  // margins on the rows above it.
  function follow() {
    if (!docked || !cell) return;
    const empty = emptyRowsBelow(terminal, shown);
    container.style.bottom = `${-Math.round(empty * cell.height)}px`;
    if (margins) paint(terminal.buffer.active.viewportY + terminal.rows - empty - shown);
  }

  const markFocus = () => {
    if (!frame) return;
    const focused = container.contains(document.activeElement);
    frame.classList.toggle('focused', focused);
    if (margins) for (const side of [margins.left, margins.right]) side.pane.classList.toggle('focused', focused);
  };

  // The room beside `column` (the document's own column, in the middle of
  // the view) and above the slot. With enough of it on both sides the grid
  // is as wide as a margin holds, and the margins show it; with less, null.
  function sidesOf(slotEl, column) {
    const scroller = column && column.isConnected ? column.parentElement : null;
    if (!scroller) return null;
    const view = slotEl.getBoundingClientRect();
    const text = column.getBoundingClientRect();
    const box = scroller.getBoundingClientRect();
    // The document's scrollbar keeps its strip at the right; the gutter that
    // balances it at the left is empty, and a margin may lie in it.
    const strip = scroller.clientWidth > 0 ? box.left + scroller.clientLeft + scroller.clientWidth : view.right;
    const width = Math.min(text.left - view.left, Math.min(view.right, strip) - text.right) - MARGIN_GAP * 2;
    const height = view.top - box.top - MARGIN_GAP * 2;
    const cols = Math.min(MAX_COLS, Math.floor((width - MARGIN_PAD_X) / cell.width));
    const count = Math.floor((height - MARGIN_PAD_Y) / cell.height);
    if (!(cols >= MARGIN_MIN_COLS) || !(count >= MARGIN_MIN_ROWS)) return null;
    return {
      cols,
      rows: count,
      // Each against the column: how far its inner edge is from the slot's far side.
      left: view.right - text.left + MARGIN_GAP,
      right: text.right - view.left + MARGIN_GAP,
    };
  }

  // The wheel over a margin scrolls the terminal, whose rows these are, by
  // the distance the wheel turned: what a page under the pointer would do.
  // (Handing the terminal the event instead does not work: its own handler
  // tells a wheel from a trackpad by the events' timing, and reads one made
  // here as neither.)
  const onMarginWheel = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!margins || !cell) return;
    margins.wheel += event.deltaMode === 1 ? event.deltaY * cell.height : event.deltaY;
    const lines = Math.trunc(margins.wheel / cell.height);
    if (!lines) return;
    margins.wheel -= lines * cell.height;
    try { terminal.scrollLines(lines); } catch {}
  };
  // A press on one is a press on the terminal: the keyboard goes to it,
  // unless the press picked out text to copy.
  const onMarginUp = () => {
    const selection = window.getSelection && window.getSelection();
    if (selection && !selection.isCollapsed) return;
    try { terminal.focus(); } catch {}
  };

  function buildMargins(slotEl, sides) {
    const make = (side) => {
      const pane = document.createElement('div');
      pane.className = `at-terminal-margin ${side}`;
      pane.style.width = `${Math.ceil(sides.cols * cell.width) + MARGIN_PAD_X}px`;
      pane.style.height = `${Math.round(sides.rows * cell.height) + MARGIN_PAD_Y}px`;
      pane.style.bottom = `calc(100% + ${MARGIN_GAP}px)`;
      pane.style[side === 'left' ? 'right' : 'left'] = `${Math.round(sides[side])}px`;
      pane.style.setProperty('--at-cell-w', `${cell.width}px`);
      pane.style.setProperty('--at-cell-h', `${cell.height}px`);
      const options = terminal.options || {};
      pane.style.fontFamily = options.fontFamily || 'monospace';
      pane.style.fontSize = `${options.fontSize || 15}px`;
      const lines = [];
      for (let i = 0; i < sides.rows; i += 1) lines.push(pane.appendChild(document.createElement('div')));
      pane.addEventListener('wheel', onMarginWheel, { passive: false });
      pane.addEventListener('mouseup', onMarginUp);
      slotEl.appendChild(pane);
      return { pane, lines, drawn: new Array(sides.rows).fill('') };
    };
    margins = {
      rows: sides.rows,
      left: make('left'),
      right: make('right'),
      palette: paletteOf(terminal.options && terminal.options.theme),
      wheel: 0,
    };
    // The terminal's cell is the font's own advance, or a device pixel off
    // it (its GPU renderer rounds): the rows here are spaced to the cell.
    const probe = document.createElement('span');
    probe.textContent = 'W'.repeat(40);
    margins.right.lines[0].appendChild(probe);
    const advance = probe.getBoundingClientRect().width / 40;
    probe.remove();
    if (advance > 0 && Math.abs(advance - cell.width) > 0.005) {
      for (const side of [margins.left, margins.right]) side.pane.style.letterSpacing = `${cell.width - advance}px`;
    }
  }

  // top: the buffer row at the top of the window. The rows above it fill
  // the right margin, the rows above those the left: the oldest is at the
  // top left and the reading goes left, right, bottom.
  function paint(top) {
    for (const [side, from] of [[margins.right, top - margins.rows], [margins.left, top - 2 * margins.rows]]) {
      const html = rowsHtml(terminal, from, margins.rows, margins.palette);
      for (let i = 0; i < html.length; i += 1) {
        if (side.drawn[i] === html[i]) continue;
        side.drawn[i] = html[i];
        side.lines[i].innerHTML = html[i];
      }
    }
  }

  // The terminal itself, into the room reserved for it, at the width the
  // view now has. column: the element the view's margins are beside; what
  // the terminal's window does not show is drawn in them, where they are
  // wide enough for it.
  function dock(slotEl, { column = null } = {}) {
    if (docked && slot === slotEl) return true;
    if (!reserve(slotEl)) return false;
    beside = column;
    if (!home) home = { parent: container.parentNode, next: container.nextSibling };
    const hadFocus = container.contains(document.activeElement);
    rows.appendChild(container);
    container.classList.add('at-docked');
    container.style.height = `${Math.ceil(held.rows * cell.height)}px`;
    // The frame recedes and comes forward as one; the terminal's own filter
    // under an open viewer (viewer-band.js) would do it twice.
    container.style.filter = 'none';
    docked = true;
    arrange();
    frame.classList.add('ready');
    const on = (event, handler) => {
      if (typeof terminal[event] !== 'function') return;
      const subscription = terminal[event](handler);
      if (subscription && subscription.dispose) subscriptions.push(subscription);
    };
    on('onRender', schedule);
    on('onScroll', schedule);
    container.addEventListener('focusin', markFocus);
    container.addEventListener('focusout', markFocus);
    window.addEventListener('resize', onViewResize);
    if (hadFocus) { try { terminal.focus(); } catch {} } // moving it dropped the keyboard
    markFocus();
    follow();
    return true;
  }

  // The grid's width and the margins, for the view as it now is.
  function arrange() {
    const sides = sidesOf(slot, beside);
    const cols = sides ? sides.cols : colsFor(slot);
    const width = `${Math.ceil(cols * cell.width) + gutter()}px`;
    rows.style.width = width;
    container.style.width = width;
    if (terminal.cols !== cols || terminal.rows !== held.rows) terminal.resize(cols, held.rows);
    dropMargins();
    if (sides) buildMargins(slot, sides);
  }

  function dropMargins() {
    if (margins) for (const side of [margins.left, margins.right]) side.pane.remove();
    margins = null;
  }

  // The view's size changed under the docked terminal (the screen's
  // resolution, another display): once it is still, the split is laid out
  // for the size it has now, which may cost the grid a change of width.
  const onViewResize = () => {
    clearTimeout(relayout);
    relayout = setTimeout(() => {
      if (!docked || !slot || !slot.isConnected) return;
      arrange();
      markFocus();
      follow();
    }, 250);
  };

  // Home again, still at the view's width: the width goes back when the
  // hold does (release, settle), so a view that follows (another document
  // opened in the column, the column again from the pages) finds the
  // terminal as it left it.
  function undock() {
    if (!slot) return false;
    if (docked) {
      for (const subscription of subscriptions.splice(0)) subscription.dispose();
      if (scheduled) cancelAnimationFrame(scheduled);
      scheduled = 0;
      container.removeEventListener('focusin', markFocus);
      container.removeEventListener('focusout', markFocus);
      window.removeEventListener('resize', onViewResize);
      clearTimeout(relayout);
      const hadFocus = container.contains(document.activeElement);
      container.classList.remove('at-docked');
      for (const property of ['width', 'height', 'bottom', 'filter']) container.style[property] = '';
      const { parent, next } = home;
      parent.insertBefore(container, next && next.parentNode === parent ? next : null);
      if (hadFocus) { try { terminal.focus(); } catch {} }
      docked = false;
    }
    dropMargins();
    beside = null;
    if (frame) frame.remove();
    frame = null;
    rows = null;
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
  createTerminalDock, chooseCols, chooseRows, emptyRowsBelow, MAX_COLS, SHOWN_ROWS, SHOWN_MIN_ROWS, MARGIN_MIN_COLS,
};
