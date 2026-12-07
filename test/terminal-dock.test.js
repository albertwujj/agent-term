// The terminal shown inside a full-screen view (src/terminal-dock.js), in
// jsdom with a terminal that records what is asked of it.
//
// What the dock promises is about the grid's size: its height is never
// changed, its width changes when the terminal is shown in a view and back
// when the terminal itself is next in sight, and nothing re-fits it while a
// view has the screen. What the screen really shows, with a real terminal
// and a real CLI in it, is test/e2e/md-column-terminal.mjs.

const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><head></head><body><div id="search-bar"></div><div id="terminal"><div class="xterm-screen"></div><textarea class="xterm-helper-textarea"></textarea></div><div id="after"></div><div id="view"></div></body></html>', {
  pretendToBeVisual: true,
});
global.window = dom.window;
global.document = dom.window.document;
global.requestAnimationFrame = dom.window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
global.cancelAnimationFrame = dom.window.cancelAnimationFrame = (id) => clearTimeout(id);

const { createTerminalDock, chooseCols, emptyRowsBelow, MAX_COLS, SHOWN_ROWS } = require('../src/terminal-dock');

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail !== undefined ? `  ${JSON.stringify(detail)}` : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A screen of `rows` rows whose row r holds lines[r] ('' where it has none),
// with the cursor on `cursorY`, `scrolledBack` rows above the bottom.
function fakeTerminal({ cols = 154, rows = 42, lines = [], cursorY = 0, scrolledBack = 0 } = {}) {
  const handlers = { onRender: new Set(), onScroll: new Set() };
  const subscribe = (name) => (handler) => {
    handlers[name].add(handler);
    return { dispose: () => handlers[name].delete(handler) };
  };
  const terminal = {
    cols,
    rows,
    lines,
    cursorY,
    scrolledBack,
    resizes: [],
    focuses: 0,
    options: { overviewRuler: { width: 10 } },
    resize(c, r) { this.resizes.push(`${c}x${r}`); this.cols = c; this.rows = r; },
    focus() { this.focuses += 1; document.querySelector('.xterm-helper-textarea').focus(); },
    onRender: subscribe('onRender'),
    onScroll: subscribe('onScroll'),
    emit(name) { for (const handler of Array.from(handlers[name])) handler(); },
    listeners: () => handlers.onRender.size + handlers.onScroll.size,
    buffer: {
      get active() {
        const baseY = 500;
        return {
          baseY,
          viewportY: baseY - terminal.scrolledBack,
          cursorY: terminal.cursorY,
          getLine: (y) => ({ translateToString: () => (terminal.scrolledBack ? 'scrollback' : (terminal.lines[y - baseY] || '')) }),
        };
      },
    },
  };
  return terminal;
}

const container = document.getElementById('terminal');
const textarea = container.querySelector('.xterm-helper-textarea');
const CELL = { width: 10, height: 20 };
const slotOf = (width) => {
  const slot = document.createElement('div');
  Object.defineProperty(slot, 'clientWidth', { configurable: true, value: width });
  document.getElementById('view').appendChild(slot);
  return slot;
};
const atHome = () => container.parentNode === document.body
  && container.previousElementSibling.id === 'search-bar' && container.nextElementSibling.id === 'after';

async function run() {
  // --- the width a view gives it ---
  check('a wide view gives it the reading measure', chooseCols({ available: 2560, cellWidth: 9.63, gutter: 10 }) === MAX_COLS);
  check('a narrow one what fits across', chooseCols({ available: 700, cellWidth: 10, gutter: 10 }) === 69);
  check('and never less than a prompt needs', chooseCols({ available: 90, cellWidth: 10, gutter: 10 }) === 20);

  // --- which rows the window is on ---
  {
    const full = fakeTerminal({ rows: 42, lines: Array.from({ length: 42 }, () => 'text'), cursorY: 40 });
    check('a full screen is shown from its last row', emptyRowsBelow(full, 16) === 0);
    const fresh = fakeTerminal({ rows: 42, lines: ['$ echo hi', 'hi', '$ '], cursorY: 2 });
    check('a screen with a prompt at its top is shown from the top', emptyRowsBelow(fresh, 16) === 42 - 16, emptyRowsBelow(fresh, 16));
    const half = fakeTerminal({ rows: 42, lines: Array.from({ length: 30 }, () => 'text'), cursorY: 29 });
    check('one filled part way is shown down to its last line', emptyRowsBelow(half, 16) === 12, emptyRowsBelow(half, 16));
    const blank = fakeTerminal({ rows: 42, lines: Array.from({ length: 30 }, () => 'text'), cursorY: 33 });
    check('or down to the cursor, on an empty line below it', emptyRowsBelow(blank, 16) === 8, emptyRowsBelow(blank, 16));
    const footer = fakeTerminal({ rows: 42, lines: [...Array.from({ length: 30 }, () => 'text'), '', '', 'footer'], cursorY: 29 });
    check('what is drawn under the cursor is in it', emptyRowsBelow(footer, 16) === 9, emptyRowsBelow(footer, 16));
    fresh.scrolledBack = 80;
    check('scrolled back, the window is on the rows scrolled to', emptyRowsBelow(fresh, 16) === 0);
  }

  // --- a view that never shows the terminal (a table) ---
  {
    const terminal = fakeTerminal();
    let fits = 0;
    const dock = createTerminalDock({ terminal, container, fit: () => { fits += 1; }, covered: () => false, measure: () => CELL });
    check('at rest nothing holds the grid', !dock.isHeld() && !dock.isDocked());
    dock.hold();
    check('a view holds it', dock.isHeld());
    dock.release();
    check('and gives it back with one fit', !dock.isHeld() && fits === 1, fits);
    check('having asked no resize of it', terminal.resizes.length === 0, terminal.resizes);
    dock.release();
    check('a second release is nothing', fits === 1, fits);
  }

  // --- shown in a view ---
  {
    const terminal = fakeTerminal({ lines: Array.from({ length: 42 }, () => 'text'), cursorY: 41 });
    let fits = 0;
    let covered = false;
    const dock = createTerminalDock({
      terminal,
      container,
      fit: () => { fits += 1; terminal.cols = 154; },
      covered: () => covered,
      measure: () => CELL,
    });
    const slot = slotOf(2560);
    check('room is reserved before the terminal comes', dock.reserve(slot) === true && !dock.isDocked() && dock.isHeld());
    const frame = slot.querySelector('.at-terminal-dock');
    const rows = frame && frame.querySelector('.at-terminal-dock-rows');
    check('a frame in the view', !!frame && !!rows && atHome());
    check('whole rows tall', rows.style.height === `${SHOWN_ROWS * CELL.height}px`, rows.style.height);
    check('and the reading measure wide', rows.style.width === `${MAX_COLS * CELL.width + 10}px`, rows.style.width);
    check('the terminal is not the view\'s yet', !dock.owns(textarea));

    textarea.focus();
    check('docked', dock.dock(slot) === true && dock.isDocked());
    check('the terminal itself is in the frame', rows.contains(container) && container.classList.contains('at-docked'));
    check('one resize: narrower, as tall as it was', terminal.resizes.join() === '100x42', terminal.resizes);
    check('laid out at its full height', container.style.height === `${42 * CELL.height}px` && container.style.width === rows.style.width,
      [container.style.height, container.style.width]);
    check('the keyboard came with it', document.activeElement === textarea && frame.classList.contains('focused'));
    check('a key in it is its own', dock.owns(textarea) && !dock.owns(slot) && dock.hasFocus());
    check('docking again asks nothing more', dock.dock(slot) === true && terminal.resizes.length === 1 && terminal.listeners() === 2,
      [terminal.resizes, terminal.listeners()]);
    check('the window is on the last rows', container.style.bottom === '0px', container.style.bottom);

    // What the CLI draws moves the window.
    terminal.lines = ['$ '];
    terminal.cursorY = 0;
    terminal.emit('onRender');
    await sleep(10);
    check('a cleared screen is shown from its top', container.style.bottom === `${-(42 - SHOWN_ROWS) * CELL.height}px`, container.style.bottom);
    terminal.scrolledBack = 30;
    terminal.emit('onScroll');
    await sleep(10);
    check('and scrolling back shows the rows scrolled to', container.style.bottom === '0px', container.style.bottom);
    terminal.scrolledBack = 0;

    textarea.blur();
    check('with the keyboard elsewhere it is not marked', !frame.classList.contains('focused') && !dock.hasFocus());
    dock.focus();
    check('focus() brings the keyboard to it', document.activeElement === textarea && frame.classList.contains('focused'));

    // A fit asked for meanwhile (the window resizing) finds the grid held.
    check('held while it is docked', dock.isHeld() && fits === 0);
    dock.release();
    check('a release while it is shown is nothing', dock.isHeld() && dock.isDocked() && fits === 0);

    // Leaving for pages that cover the terminal whole.
    covered = true;
    check('undocked', dock.undock() === true && !dock.isDocked());
    check('it is where it was', atHome() && !container.classList.contains('at-docked'));
    check('with nothing of the view left on it', ['width', 'height', 'bottom', 'filter'].every((p) => container.style[p] === ''),
      container.getAttribute('style'));
    check('the frame is gone', !slot.querySelector('.at-terminal-dock') && terminal.listeners() === 0);
    check('the keyboard is still in it', document.activeElement === textarea);
    dock.release();
    check('under the pages it keeps the view\'s width', dock.isHeld() && fits === 0 && terminal.cols === 100, [fits, terminal.cols]);
    terminal.emit('onRender');
    await sleep(10);
    check('and nothing follows its output any more', container.style.bottom === '');

    // The column again from those pages.
    slot.remove();
    const again = slotOf(2560);
    dock.hold();
    check('shown again', dock.dock(again) === true && again.contains(container));
    check('at the width it kept: no resize', terminal.resizes.length === 1, terminal.resizes);
    dock.undock();
    dock.release();
    check('still held under the pages', dock.isHeld() && fits === 0);

    // The band rolls up: the terminal is in sight.
    covered = false;
    dock.settle();
    check('in sight again it is fitted, once', !dock.isHeld() && fits === 1 && terminal.cols === 154, [fits, terminal.cols]);
    dock.settle();
    check('and only once', fits === 1);

    // Leaving for the terminal itself.
    const third = slotOf(700);
    dock.hold();
    dock.dock(third);
    check('a narrower view gives it what fits', terminal.resizes[1] === '67x42', terminal.resizes);
    dock.undock();
    check('undocked, the view still holds it', dock.isHeld() && fits === 1);
    dock.release();
    check('released in sight, it is fitted at once', !dock.isHeld() && fits === 2, fits);
  }

  // --- a fit that finds the hold's reason gone ---
  {
    const terminal = fakeTerminal();
    let fits = 0;
    let covered = true;
    const dock = createTerminalDock({ terminal, container, fit: () => { fits += 1; }, covered: () => covered, measure: () => CELL });
    const slot = slotOf(2560);
    dock.hold();
    dock.dock(slot);
    dock.undock();
    dock.release();
    covered = false; // nobody announced it
    check('the next fit asked of the terminal frees it', dock.isHeld() === false && fits === 1, fits);
  }

  // --- a short terminal, and one not laid out ---
  {
    const terminal = fakeTerminal({ rows: 10, lines: ['$ '] });
    const dock = createTerminalDock({ terminal, container, fit: () => {}, covered: () => false, measure: () => CELL });
    const slot = slotOf(2560);
    dock.dock(slot);
    const rows = slot.querySelector('.at-terminal-dock-rows');
    check('a terminal shorter than the window is shown whole', rows.style.height === `${10 * CELL.height}px` && container.style.bottom === '0px',
      [rows.style.height, container.style.bottom]);
    dock.undock();
    dock.release();

    const none = createTerminalDock({ terminal, container, fit: () => {}, covered: () => false, measure: () => null });
    const empty = slotOf(2560);
    check('with nothing to measure it stays home', none.dock(empty) === false && !none.isDocked() && atHome() && !empty.firstChild);
    none.release();
    check('and the hold it took is given back', !none.isHeld());
  }

  // --- one view's slot for another's ---
  {
    const terminal = fakeTerminal();
    const dock = createTerminalDock({ terminal, container, fit: () => {}, covered: () => false, measure: () => CELL });
    const first = slotOf(2560);
    const second = slotOf(2560);
    dock.dock(first);
    dock.dock(second);
    check('a second slot takes it from the first', second.contains(container) && !first.firstChild && terminal.resizes.length === 1, terminal.resizes);
    dock.undock();
    check('and home is still home', atHome());
    dock.release();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
