// The terminal shown inside a full-screen view: under the md viewer's single
// column, the live terminal's last rows at a reading width, so a prompt can
// be typed and its answer read without leaving the document.
//
// It is the terminal itself, moved into the view and moved back, not a copy:
// its keys, its mouse and what the CLI draws are what they are at home.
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

const STYLE_ID = 'at-terminal-dock-style';
// A measure prose reads at; a CLI's tables and diffs still fit most of it.
const MAX_COLS = 100;
const MIN_COLS = 20;
// Rows shown: a prompt, its footer, and the last lines of the answer above.
const SHOWN_ROWS = 16;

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
  `;
  document.head.appendChild(style);
}

// The width to give the terminal in a view `available` pixels wide.
function chooseCols({ available, cellWidth, gutter = 0 }) {
  const across = Math.floor((available - gutter) / cellWidth);
  return Math.max(MIN_COLS, Math.min(MAX_COLS, across));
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

  // A view has taken the screen: the grid stays as it is until release().
  function hold() {
    free = false;
    if (!held) held = { cols: terminal.cols, rows: terminal.rows };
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
  function settle() {
    if (!held || !free || slot) return;
    if (typeof covered === 'function' && covered()) return;
    held = null;
    free = false;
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
    shown = Math.max(1, Math.min(SHOWN_ROWS, held.rows));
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

  // Keeps the window on the last rows with anything on them.
  function follow() {
    if (!docked || !cell) return;
    container.style.bottom = `${-Math.round(emptyRowsBelow(terminal, shown) * cell.height)}px`;
  }

  const markFocus = () => {
    if (frame) frame.classList.toggle('focused', container.contains(document.activeElement));
  };

  // The terminal itself, into the room reserved for it, at the width the
  // view now has.
  function dock(slotEl) {
    if (docked && slot === slotEl) return true;
    if (!reserve(slotEl)) return false;
    const cols = colsFor(slotEl);
    const width = widthFor(slotEl);
    rows.style.width = width;
    if (!home) home = { parent: container.parentNode, next: container.nextSibling };
    const hadFocus = container.contains(document.activeElement);
    rows.appendChild(container);
    container.classList.add('at-docked');
    container.style.width = width;
    container.style.height = `${Math.ceil(held.rows * cell.height)}px`;
    // The frame recedes and comes forward as one; the terminal's own filter
    // under an open viewer (viewer-band.js) would do it twice.
    container.style.filter = 'none';
    docked = true;
    if (terminal.cols !== cols || terminal.rows !== held.rows) terminal.resize(cols, held.rows);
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
    markFocus();
    follow();
    return true;
  }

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
      const hadFocus = container.contains(document.activeElement);
      container.classList.remove('at-docked');
      for (const property of ['width', 'height', 'bottom', 'filter']) container.style[property] = '';
      const { parent, next } = home;
      parent.insertBefore(container, next && next.parentNode === parent ? next : null);
      if (hadFocus) { try { terminal.focus(); } catch {} }
      docked = false;
    }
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

module.exports = { createTerminalDock, chooseCols, emptyRowsBelow, MAX_COLS, SHOWN_ROWS };
