// The terminal shown inside a full-screen view (src/terminal-dock.js), in
// jsdom with a terminal that records what is asked of it.
//
// What the dock promises is about the grid's size: its height is never
// changed, its width changes when the terminal is shown in a view and back
// when the terminal itself is next in sight, and nothing re-fits it while a
// view has the screen. And about where it is: beside the view's column, the
// terminal itself at the bottom of the right side, what has scrolled out of
// it drawn above it and down the left, or the right side alone where a
// column in the middle leaves too little either side.
// What the screen really shows, with a real terminal and a real CLI in it,
// is test/e2e/md-column-terminal.mjs.

const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><head></head><body><div id="search-bar"></div><div id="terminal"><div class="xterm-screen"></div><textarea class="xterm-helper-textarea"></textarea></div><div id="after"></div><div id="view"></div></body></html>', {
  pretendToBeVisual: true,
});
global.window = dom.window;
global.document = dom.window.document;
global.requestAnimationFrame = dom.window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
global.cancelAnimationFrame = dom.window.cancelAnimationFrame = (id) => clearTimeout(id);

const {
  createTerminalDock, planSides, planUnder, emptyRowsBelow, MAX_COLS, MIN_COLS, PAGE_LEAST, UNDER_COLUMN,
} = require('../src/terminal-dock');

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
    scrollToBottom() { this.scrolledBack = 0; this.emit('onScroll'); },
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
// What a side spends that is not cells: its padding, the gap to the
// terminal's scrollbar strip, the strip (10) and its border.
const CHROME = 41;
// A side's rows are counted from its sheet's height, which the view's
// layout gives: here, what the view says (data-side-height on its host).
// The left's sheet stops two rows short of the right's, for the line
// carried over from the right under it.
Object.defineProperty(dom.window.HTMLElement.prototype, 'clientHeight', {
  configurable: true,
  get() {
    if (!this.classList.contains('at-terminal-body')) return 0;
    const host = this.closest('[data-side-height]');
    return host ? Number(host.dataset.sideHeight) : 0;
  },
});
// A view `width` wide whose sides' sheets are `height` high: its host, the slot in
// it, and the document's column (680 at its full measure, in a scroller that
// keeps 11 either side for its scrollbar).
const viewOf = (width, height = 1020) => {
  const host = document.createElement('div');
  host.dataset.sideHeight = String(height);
  Object.defineProperty(host, 'clientWidth', { configurable: true, value: width });
  const scroller = host.appendChild(document.createElement('div'));
  Object.defineProperty(scroller, 'offsetWidth', { configurable: true, value: 702 });
  Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 680 });
  const column = scroller.appendChild(document.createElement('div'));
  column.style.maxWidth = '680px';
  const slot = host.appendChild(document.createElement('div'));
  document.getElementById('view').appendChild(host);
  return { host, slot, column };
};
const sidesIn = (view) => Array.from(view.slot.querySelectorAll('.at-terminal-side'));
const sideOf = (view, which) => view.slot.querySelector(`.at-terminal-side.${which}`);
const windowIn = (view) => view.slot.querySelector('.at-terminal-dock-rows');
const widths = (view) => [view.host.style.getPropertyValue('--at-terminal-left'), view.host.style.getPropertyValue('--at-terminal-right')].join();
const atHome = () => container.parentNode === document.body
  && container.previousElementSibling.id === 'search-bar' && container.nextElementSibling.id === 'after';

async function run() {
  // --- where a view's width puts the terminal ---
  {
    const plan = (width, cellWidth = 9.63) => planSides({ width, page: 702, cellWidth, chrome: CHROME });
    const of = (p) => (p ? `${p.sides}:${p.cols}:${p.side}` : 'none');
    const at = (p) => p && p.page;
    check('a display has it either side of the column', of(plan(1920)) === '2:58:600' && of(plan(1600)) === '2:42:446', [of(plan(1920)), of(plan(1600))]);
    check('each side to the pixel its columns need', plan(1920).side === Math.ceil(58 * 9.63) + CHROME);
    check('the column at its measure, the sides the rest', at(plan(1920)) === 720 && at(plan(1600)) === 708, [at(plan(1920)), at(plan(1600))]);
    check('a wide one at the reading measure, and no wider', plan(3200).cols === MAX_COLS && plan(3200).sides === 2, of(plan(3200)));
    check('from the least a CLI reads at, beside the column at its measure', of(plan(1478)) === `2:${MIN_COLS}:388` && at(plan(1478)) === 702, of(plan(1478)));
    const empty = (p) => p && p.empty;
    check('a laptop keeps the column in the middle, narrowed for the sides\' least',
      of(plan(1440)) === `2:${MIN_COLS}:388` && at(plan(1440)) === 664 && empty(plan(1440)) === 0, [of(plan(1440)), at(plan(1440))]);
    check('down to its least share of the measure', of(plan(1387)) === `2:${MIN_COLS}:388` && at(plan(1387)) === Math.ceil(702 * PAGE_LEAST), at(plan(1387)));
    check('under it, the right alone at its least, the column at its measure, the rest empty at the left',
      of(plan(1386)) === `1:${MIN_COLS}:388` && at(plan(1386)) === 702 && empty(plan(1386)) === 296
      && of(plan(1280)) === `1:${MIN_COLS}:388` && at(plan(1280)) === 702 && empty(plan(1280)) === 190,
      [of(plan(1386)), empty(plan(1386)), of(plan(1280)), empty(plan(1280))]);
    check('a small screen narrows the column for the terminal\'s least, nothing left empty',
      of(plan(1024)) === `1:${MIN_COLS}:388` && at(plan(1024)) === 636 && empty(plan(1024)) === 0, of(plan(1024)));
    check('down to the same least share of its measure', of(plan(999)) === `1:${MIN_COLS}:388` && at(plan(999)) === Math.ceil(702 * PAGE_LEAST), at(plan(999)));
    check('and one with no room for both has none', plan(998) === null && plan(960) === null && plan(600) === null);
    check('a larger text size counts the same screen in fewer columns', of(plan(1600, 12)) === `2:${MIN_COLS}:473` && at(plan(1600, 12)) === 654, of(plan(1600, 12)));
    check('nothing to measure, nothing planned', plan(0) === null && planSides({ width: 1600, page: 702, cellWidth: 0 }) === null);
  }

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
    check('a window as tall as the terminal is the whole of it', emptyRowsBelow(half, 42) === 0);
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
    // 2560 wide: 929 either side of the column, 88 columns of 10.
    const view = viewOf(2560);
    check('room is reserved before the terminal comes', dock.reserve(view.slot, { column: view.column }) === true && !dock.isDocked() && dock.isHeld());
    check('a side each side of the column', sidesIn(view).length === 2 && !!sideOf(view, 'left') && !!sideOf(view, 'right') && atHome());
    check('as wide as their columns need', sideOf(view, 'left').style.width === '921px' && sideOf(view, 'right').style.width === '921px',
      sideOf(view, 'left').style.width);
    check('and the view is told what they take', widths(view) === '921px,921px', widths(view));
    check('nothing is on them yet', sidesIn(view).every((el) => !el.classList.contains('ready')) && terminal.resizes.length === 0);
    check('the terminal is not the view\'s yet', !dock.owns(textarea));
    check('each says what it is', sideOf(view, 'left').querySelector('.at-terminal-strip-name').textContent === 'Scrollback'
      && sideOf(view, 'right').querySelector('.at-terminal-strip-name').textContent === 'Terminal');

    textarea.focus();
    // A side's rows are hidden until they are laid out, and what is hidden
    // cannot take the keyboard: when the terminal is given it back, they
    // have to be shown.
    const giveKeyboard = terminal.focus;
    const shownAtFocus = [];
    terminal.focus = function focus() { shownAtFocus.push(sidesIn(view).every((el) => el.classList.contains('ready'))); return giveKeyboard.call(this); };
    check('docked', dock.dock(view.slot, { column: view.column }) === true && dock.isDocked());
    terminal.focus = giveKeyboard;
    check('the keyboard is given back once its rows are shown', shownAtFocus.join() === 'true', shownAtFocus);
    const rows = windowIn(view);
    check('the terminal itself is in the right side', sideOf(view, 'right').contains(rows) && rows.contains(container) && container.classList.contains('at-docked'));
    check('one resize: narrower, as tall as it was', terminal.resizes.join() === '88x42', terminal.resizes);
    // A sheet 1020 high holds 49 rows: the terminal's 42 at the bottom.
    check('its window is its own rows, whole', rows.style.height === `${42 * CELL.height}px` && rows.style.width === `${88 * CELL.width + 18}px`,
      [rows.style.height, rows.style.width]);
    check('laid out at its full height', container.style.height === `${42 * CELL.height}px` && container.style.width === rows.style.width,
      [container.style.height, container.style.width]);
    check('with the rows above it drawn over it', sideOf(view, 'right').querySelector('.at-terminal-text').children.length === 7
      && sideOf(view, 'right').querySelector('.at-terminal-text').nextElementSibling === rows);
    check('and a side\'s worth down the left, two rows short', sideOf(view, 'left').querySelector('.at-terminal-body .at-terminal-text').children.length === 47);
    check('the sides are filled', sidesIn(view).every((el) => el.classList.contains('ready')));
    check('the keyboard came with it', document.activeElement === textarea && sidesIn(view).every((el) => el.classList.contains('focused')));
    check('a key in it is its own', dock.owns(textarea) && !dock.owns(view.slot) && dock.hasFocus());
    check('docking again asks nothing more', dock.dock(view.slot) === true && terminal.resizes.length === 1 && terminal.listeners() === 2,
      [terminal.resizes, terminal.listeners()]);
    check('the window is on the last rows', container.style.bottom === '0px', container.style.bottom);

    textarea.blur();
    check('with the keyboard elsewhere it is not marked', sidesIn(view).every((el) => !el.classList.contains('focused')) && !dock.hasFocus());
    dock.focus();
    check('focus() brings the keyboard to it', document.activeElement === textarea && sideOf(view, 'right').classList.contains('focused'));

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
    check('the sides are gone, and the view has its width back', !view.slot.firstChild && widths(view) === ',' && terminal.listeners() === 0, widths(view));
    check('the keyboard is still in it', document.activeElement === textarea);
    dock.release();
    check('under the pages it keeps the view\'s width', dock.isHeld() && fits === 0 && terminal.cols === 88, [fits, terminal.cols]);
    terminal.emit('onRender');
    await sleep(10);
    check('and nothing follows its output any more', container.style.bottom === '');

    // The column again from those pages.
    view.host.remove();
    const again = viewOf(2560);
    dock.hold();
    check('shown again', dock.dock(again.slot, { column: again.column }) === true && again.slot.contains(container));
    check('at the width it kept: no resize', terminal.resizes.length === 1, terminal.resizes);
    dock.undock();
    dock.release();
    check('still held under the pages', dock.isHeld() && fits === 0);

    // The band rolls up: the terminal is in sight.
    covered = false;
    dock.settle();
    check('in sight again it is fitted, once', !dock.isHeld() && fits === 1 && terminal.cols === 154, [fits, terminal.cols]);
    // Its box at home is the size it was, so the grid is the one the view
    // found, asked for as that: a fit from the view's width can land a
    // column off and be corrected, two changes where one was owed.
    check('and is given back the very grid it had', terminal.resizes.join() === '88x42,154x42', terminal.resizes);
    dock.settle();
    check('and only once', fits === 1 && terminal.resizes.length === 2);

    // Leaving for the terminal itself.
    const third = viewOf(1200);
    dock.hold();
    dock.dock(third.slot, { column: third.column });
    check('a narrower view gives it its least', terminal.resizes[2] === `${MIN_COLS}x42`, terminal.resizes);
    dock.undock();
    check('undocked, the view still holds it', dock.isHeld() && fits === 1);
    dock.release();
    check('released in sight, it is fitted at once', !dock.isHeld() && fits === 2, fits);
    check('and has its grid back', terminal.resizes.join() === '88x42,154x42,36x42,154x42', terminal.resizes);

    // The window came back another size: the grid is the fit's to choose.
    const fourth = viewOf(1200);
    dock.hold();
    dock.dock(fourth.slot, { column: fourth.column });
    dock.undock();
    Object.defineProperty(container, 'clientWidth', { value: 1200, configurable: true });
    terminal.resizes.length = 0;
    dock.release();
    check('in a box of another size, the fit alone sizes it', !dock.isHeld() && fits === 3 && terminal.resizes.length === 0, [fits, terminal.resizes]);
    delete container.clientWidth;
  }

  // --- a fit that finds the hold's reason gone ---
  {
    const terminal = fakeTerminal();
    let fits = 0;
    let covered = true;
    const dock = createTerminalDock({ terminal, container, fit: () => { fits += 1; }, covered: () => covered, measure: () => CELL });
    const view = viewOf(2560);
    dock.hold();
    dock.dock(view.slot, { column: view.column });
    dock.undock();
    dock.release();
    covered = false; // nobody announced it
    check('the next fit asked of the terminal frees it', dock.isHeld() === false && fits === 1, fits);
  }

  // --- a page that is not an element (a review's, in a <webview>), and two views ---
  {
    const terminal = fakeTerminal();
    const dock = createTerminalDock({ terminal, container, fit: () => {}, covered: () => false, measure: () => CELL });
    // The same room as beside a document's column of 702: 921 a side.
    const review = viewOf(2560);
    review.column.remove(); // nothing of the page's to measure
    check('a view says what its page needs across', dock.dock(review.slot, { page: 702 }) === true && dock.isDocked()
      && widths(review) === '921px,921px', widths(review));
    // A document opened from the terminal beside the review takes the terminal...
    const doc = viewOf(2560);
    check('another view takes the terminal', dock.dock(doc.slot, { column: doc.column }) === true && sidesIn(doc).length === 2
      && sidesIn(review).length === 0, [sidesIn(doc).length, sidesIn(review).length]);
    // ...and the review, leaving after, takes nothing from it.
    check('a view that leaves after takes away its own sides only', dock.undock(review.slot) === false && dock.isDocked()
      && sidesIn(doc).length === 2);
    check('the view that has it does', dock.undock(doc.slot) === true && !dock.isDocked() && atHome());
    // The number is the view's that gave it: the next view's column is measured.
    const next = viewOf(2560);
    dock.dock(next.slot, { column: next.column });
    check('the next view is planned from its own column', widths(next) === '921px,921px', widths(next));
    dock.undock();
    dock.release();
  }

  // --- a terminal in use somewhere else (the Chrome panel has it) ---
  {
    const terminal = fakeTerminal();
    let isAway = false;
    let made = 0;
    const says = () => { made += 1; return Object.assign(document.createElement('div'), { className: 'says' }); };
    const dock = createTerminalDock({ terminal, container, fit: () => { terminal.cols = 154; }, covered: () => false, measure: () => CELL, away: () => (isAway ? says : null) });
    const covers = (view) => sidesIn(view).map((el) => { const one = el.querySelector('.at-terminal-away'); return one ? (one.querySelector('.says') ? 'says' : 'blank') : 'none'; }).join();
    const view = viewOf(2560);
    dock.hold();
    dock.dock(view.slot, { column: view.column });
    check('a terminal that is here is in sight', covers(view) === 'none,none', covers(view));
    const were = widths(view);
    isAway = true;
    dock.cover();
    check('gone from beside a document, both sides are covered and one says so', covers(view).split(',').sort().join() === 'blank,says'
      && sideOf(view, 'right').querySelector('.says') !== null, covers(view));
    check('and the document stays where it is', widths(view) === were, widths(view));
    dock.cover();
    dock.rearrange();
    check('said once', made === 1 && view.slot.querySelectorAll('.at-terminal-away').length === 2, made);
    const cover = sideOf(view, 'right').querySelector('.at-terminal-away');
    const focuses = terminal.focuses;
    cover.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));
    cover.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true }));
    check('a press there gives the terminal no keyboard', terminal.focuses === focuses);
    isAway = false;
    dock.cover();
    check('back, it is in sight', covers(view) === 'none,none', covers(view));
    dock.undock();
    dock.release();
    // A document opened while it is away: the grid it has is the panel's.
    isAway = true;
    terminal.cols = 45;
    dock.hold();
    const next = viewOf(2560);
    dock.reserve(next.slot, { column: next.column });
    check('covered from the start in a view that comes later', covers(next).split(',').sort().join() === 'blank,says', covers(next));
    isAway = false;
    dock.cover();
    dock.undock();
    dock.release();
    check('and home again it is fitted, not given the panel\'s width back', terminal.cols === 154, terminal.cols);
  }

  // --- a view left for one that is not ready yet (a review, rendered before it is shown) ---
  {
    const terminal = fakeTerminal();
    let fits = 0;
    const dock = createTerminalDock({ terminal, container, fit: () => { fits += 1; terminal.cols = 154; }, covered: () => false, measure: () => CELL });
    const doc = viewOf(2560);
    dock.hold();
    dock.dock(doc.slot, { column: doc.column });
    const inView = terminal.cols;
    // The document's view is left; the next is on its way.
    dock.expectView(80);
    dock.undock(doc.slot);
    dock.release();
    dock.settle(); // and every fit asked meanwhile
    check('left for a view that is coming, the grid keeps the view\'s width', dock.isHeld() && fits === 0 && terminal.cols === inView && inView < 154,
      [fits, terminal.cols]);
    // The next view comes, and has the grid as it was.
    const review = viewOf(2560);
    review.column.remove();
    const sizes = terminal.resizes.length;
    dock.hold();
    dock.dock(review.slot, { page: 702 });
    check('and the view that comes finds it so, with no change of size', dock.isDocked() && terminal.resizes.length === sizes && fits === 0,
      [terminal.resizes, fits]);
    await sleep(140);
    check('the wait ending changes nothing under a view', dock.isHeld() && dock.isDocked() && fits === 0, fits);
    dock.undock(review.slot);
    dock.release();
    check('left with nothing coming, it is fitted at once', !dock.isHeld() && fits === 1, fits);

    // No view comes (the review could not be rendered): the grid goes back by itself.
    dock.hold();
    dock.dock(doc.slot, { column: doc.column });
    dock.expectView(60);
    dock.undock(doc.slot);
    dock.release();
    check('a view awaited holds it', dock.isHeld() && fits === 1, fits);
    await sleep(160);
    check('and one that never comes gives it back when the wait is over', !dock.isHeld() && fits === 2, fits);
    // Nothing is awaited where no view had the terminal.
    dock.expectView(60);
    dock.hold();
    dock.release();
    check('a wait asked for with no view up is nothing', !dock.isHeld() && fits === 3, fits);
  }

  // --- a side shorter than the terminal, a short terminal, and one not laid out ---
  {
    // 580 high holds 27 rows of the terminal's 42: a window on the last 27.
    const terminal = fakeTerminal({ lines: Array.from({ length: 42 }, () => 'text'), cursorY: 41 });
    const dock = createTerminalDock({ terminal, container, fit: () => {}, covered: () => false, measure: () => CELL });
    const low = viewOf(2560, 580);
    dock.dock(low.slot, { column: low.column });
    check('a side shorter than the terminal shows its last rows', windowIn(low).style.height === `${27 * CELL.height}px`
      && container.style.height === `${42 * CELL.height}px` && container.style.bottom === '0px' && terminal.resizes.join() === '88x42',
      [windowIn(low).style.height, container.style.height, terminal.resizes]);
    check('with nothing drawn over them', sideOf(low, 'right').querySelector('.at-terminal-text').children.length === 0
      && sideOf(low, 'left').querySelector('.at-terminal-text').children.length === 25);
    // What the CLI draws moves the window.
    terminal.lines = ['$ '];
    terminal.cursorY = 0;
    terminal.emit('onRender');
    await sleep(10);
    check('a cleared screen is shown from its top', container.style.bottom === `${-(42 - 27) * CELL.height}px`, container.style.bottom);
    terminal.scrolledBack = 30;
    terminal.emit('onScroll');
    await sleep(10);
    check('and scrolling back shows the rows scrolled to', container.style.bottom === '0px', container.style.bottom);
    dock.undock();
    dock.release();

    const short = fakeTerminal({ rows: 10, lines: ['$ '] });
    const small = createTerminalDock({ terminal: short, container, fit: () => {}, covered: () => false, measure: () => CELL });
    const view = viewOf(2560);
    small.dock(view.slot, { column: view.column });
    check('a terminal of few rows is shown whole, the rest drawn over it', windowIn(view).style.height === `${10 * CELL.height}px`
      && container.style.bottom === '0px' && sideOf(view, 'right').querySelector('.at-terminal-text').children.length === 39,
      [windowIn(view).style.height, container.style.bottom]);
    small.undock();
    small.release();

    const none = createTerminalDock({ terminal: short, container, fit: () => {}, covered: () => false, measure: () => null });
    const empty = viewOf(2560);
    check('with nothing to measure it stays home', none.dock(empty.slot, { column: empty.column }) === false && !none.isDocked() && atHome() && !empty.slot.firstChild);
    none.release();
    check('and the hold it took is given back', !none.isHeld());
  }

  // --- one view's slot for another's ---
  {
    const terminal = fakeTerminal();
    const dock = createTerminalDock({ terminal, container, fit: () => {}, covered: () => false, measure: () => CELL });
    const first = viewOf(2560);
    const second = viewOf(2560);
    dock.dock(first.slot, { column: first.column });
    dock.dock(second.slot, { column: second.column });
    check('a second slot takes it from the first', second.slot.contains(container) && !first.slot.firstChild && widths(first) === ','
      && terminal.resizes.length === 1, terminal.resizes);
    dock.undock();
    check('and home is still home', atHome());
    dock.release();
  }

  // --- what the sides show ---
  {
    // A buffer whose row y reads "row y", 500 rows of it scrolled out above a
    // screen of 42.
    const BASE = 500;
    const lineOf = (y) => {
      const text = `row ${y}`;
      const cellAt = (x) => ({
        getChars: () => text[x] || ' ',
        getWidth: () => 1,
        getFgColor: () => -1,
        getBgColor: () => -1,
        isFgRGB: () => false, isFgPalette: () => false, isBgRGB: () => false, isBgPalette: () => false, isBgDefault: () => true,
        isBold: () => 0, isItalic: () => 0, isDim: () => 0, isUnderline: () => 0, isStrikethrough: () => 0, isOverline: () => 0,
        isInverse: () => 0, isInvisible: () => 0,
      });
      return { length: 200, getCell: cellAt, translateToString: () => text };
    };
    const terminal = fakeTerminal({ cols: 264, rows: 42, cursorY: 41 });
    terminal.scrolls = [];
    terminal.scrollLines = (n) => { terminal.scrolls.push(n); terminal.scrolledBack = Math.max(0, terminal.scrolledBack - n); terminal.emit('onScroll'); };
    Object.defineProperty(terminal, 'buffer', {
      value: {
        get active() {
          return { baseY: BASE, viewportY: BASE - terminal.scrolledBack, cursorY: terminal.cursorY, getLine: (y) => (y < BASE + 42 ? lineOf(y) : undefined), getNullCell: () => undefined };
        },
      },
    });
    let found = null; // what a search has picked out, by buffer row
    let docks = 0;
    let undocks = 0;
    const asked = []; // the rows the marks were asked for
    const dock = createTerminalDock({
      terminal, container, fit: () => { terminal.cols = 264; }, covered: () => false, measure: () => CELL,
      marks: (first, last) => { asked.push([first, last]); return found; }, onDock: () => { docks += 1; }, onUndock: () => { undocks += 1; },
      toEnd: () => { terminal.scrollToBottom(); terminal.focus(); },
    });
    // 2560 wide, sheets 1020 high: 88 columns, 49 rows on the right and 47 on the left.
    const wide = viewOf(2560);
    dock.dock(wide.slot, { column: wide.column });
    check('the terminal going into a view is told', docks === 1, docks);
    const left = () => sideOf(wide, 'left').querySelector('.at-terminal-text');
    const right = () => sideOf(wide, 'right').querySelector('.at-terminal-text');
    const note = (which) => sideOf(wide, which).querySelector('.at-terminal-strip-note').textContent;
    const latest = () => sideOf(wide, 'right').querySelector('.at-terminal-strip button');
    const text = (pane, index) => Array.from(pane.children).at(index).textContent;
    check('the grid is as wide as a side holds', terminal.resizes.join() === '88x42', terminal.resizes);
    // The terminal's own rows are 500 to 541, at the bottom of the right.
    check('over the terminal, the rows just above it', right().children.length === 7 && text(right(), 0) === 'row 493' && text(right(), -1) === 'row 499',
      [text(right(), 0), text(right(), -1)]);
    check('down the left, the rows above those', left().children.length === 47 && text(left(), 0) === 'row 446' && text(left(), -1) === 'row 492',
      [text(left(), 0), text(left(), -1)]);
    check('on the terminal\'s grid, in its letters', left().style.width === '880px' && left().style.fontSize === '15px'
      && left().style.getPropertyValue('--at-cell-h') === '20px', [left().style.width, left().style.fontSize]);
    check('the left says how much is above it', note('left') === '446 lines above' && note('right') === '', [note('left'), note('right')]);
    // Under the left's sheet, the line the right begins with.
    const carry = () => sideOf(wide, 'left').querySelector('.at-terminal-carry');
    check('under the left, the right\'s first line again', carry().parentNode === sideOf(wide, 'left') && carry().children.length === 1
      && carry().textContent === 'row 493' && carry().innerHTML === `<div>${right().children[0].innerHTML}</div>`, carry().textContent);
    check('set as the rows are', carry().style.width === left().style.width && carry().style.fontSize === left().style.fontSize
      && carry().style.letterSpacing === left().style.letterSpacing && carry().style.getPropertyValue('--at-cell-h') === '20px');
    check('and the right has none', !sideOf(wide, 'right').querySelector('.at-terminal-carry'));
    check('the sheets\' feet are counted in the terminal\'s rows', sidesIn(wide).every((el) => el.style.getPropertyValue('--at-cell-h') === '20px'));
    check('at the latest there is nowhere to jump to', latest().hidden === true);

    // The wheel over drawn rows scrolls the terminal by the distance turned.
    const wheel = new dom.window.WheelEvent('wheel', { deltaY: -200, bubbles: true, cancelable: true });
    left().dispatchEvent(wheel);
    await sleep(10);
    check('a wheel over the left scrolls the terminal', terminal.scrolls.join() === '-10' && wheel.defaultPrevented, terminal.scrolls);
    check('and both sides move together', text(right(), -1) === 'row 489' && text(left(), 0) === 'row 436' && note('left') === '436 lines above'
      && carry().textContent === 'row 483', [text(right(), -1), text(left(), 0), note('left'), carry().textContent]);
    check('scrolled back, the right offers the latest', latest().hidden === false && latest().textContent === 'Jump to latest');
    left().dispatchEvent(new dom.window.WheelEvent('wheel', { deltaY: -5, bubbles: true, cancelable: true }));
    left().dispatchEvent(new dom.window.WheelEvent('wheel', { deltaY: -15, bubbles: true, cancelable: true }));
    check('a turn too small for a row is kept for the next', terminal.scrolls.join() === '-10,-1', terminal.scrolls);
    right().dispatchEvent(new dom.window.WheelEvent('wheel', { deltaY: 3, deltaMode: 1, bubbles: true, cancelable: true }));
    check('a wheel that counts in lines scrolls lines', terminal.scrolls.at(-1) === 3, terminal.scrolls);
    // The frame under a side's sheet is the side's too.
    const under = new dom.window.WheelEvent('wheel', { deltaY: -40, bubbles: true, cancelable: true });
    sideOf(wide, 'left').dispatchEvent(under);
    check('a wheel under a sheet scrolls the terminal too', terminal.scrolls.at(-1) === -2 && under.defaultPrevented, terminal.scrolls);
    latest().click();
    await sleep(10);
    check('the jump is to where the CLI is writing', terminal.scrolledBack === 0 && latest().hidden === true && text(left(), 0) === 'row 446'
      && carry().textContent === 'row 493', [terminal.scrolledBack, text(left(), 0)]);

    // The middle button over a side is the middle button over the terminal:
    // to where the CLI is writing, with the keyboard in it.
    {
      const press = (el, button) => {
        const event = new dom.window.MouseEvent('mousedown', { button, bubbles: true, cancelable: true });
        el.dispatchEvent(event);
        return event;
      };
      textarea.blur();
      const focuses = terminal.focuses;
      // The pointer that turned the wheel over the sides has left them: they
      // do not wake for it, and the checks of their rest further on do not
      // race the wake. Scrolled back by the terminal from here, not the wheel.
      for (const el of sidesIn(wide)) el.dispatchEvent(new dom.window.MouseEvent('pointerleave'));
      terminal.scrolledBack = 10;
      terminal.emit('onScroll');
      await sleep(10);
      check('scrolled back before the middle click', latest().hidden === false && text(left(), 0) === 'row 436', text(left(), 0));
      const middle = press(left().children[3], 1);
      await sleep(10);
      check('a middle click on the left goes to where the CLI is writing', terminal.scrolledBack === 0 && middle.defaultPrevented
        && latest().hidden === true && text(left(), 0) === 'row 446', [terminal.scrolledBack, middle.defaultPrevented]);
      check('with the keyboard in the terminal', terminal.focuses === focuses + 1 && document.activeElement === textarea, terminal.focuses - focuses);
      for (const [name, el] of [['the rows over the terminal', right().children[0]], ['the air under a sheet', sideOf(wide, 'left')]]) {
        terminal.scrolledBack = 10;
        terminal.emit('onScroll');
        await sleep(10);
        press(el, 1);
        check(`a middle click on ${name} does the same`, terminal.scrolledBack === 0, terminal.scrolledBack);
      }
      terminal.scrolledBack = 10;
      const plain = press(left().children[3], 0);
      const own = press(textarea, 1);
      check('another button, or the middle over the terminal itself, is not taken',
        terminal.scrolledBack === 10 && !plain.defaultPrevented && !own.defaultPrevented, [terminal.scrolledBack, plain.defaultPrevented, own.defaultPrevented]);
      terminal.scrolledBack = 0;
      terminal.emit('onScroll');
      await sleep(10);
    }

    // Near the top of the buffer the rows before its first are empty.
    terminal.scrolledBack = BASE - 30; // the viewport begins at row 30
    terminal.emit('onScroll');
    await sleep(10);
    check('before the buffer\'s first row a side is empty', text(right(), -1) === 'row 29' && text(right(), 0) === 'row 23'
      && text(left(), -1) === 'row 22' && text(left(), -23) === 'row 0' && text(left(), -24) === '' && text(left(), 0) === '',
      [text(right(), 0), text(left(), -1), text(left(), -24)]);
    check('and nothing is above it', note('left') === '', note('left'));
    check('and the line under the left is the right\'s first still', carry().textContent === 'row 23', carry().textContent);
    check('with rows on it, the left does not say what it is for', !sideOf(wide, 'left').classList.contains('empty'));
    terminal.scrolledBack = BASE - 5; // the viewport begins at row 5: nothing has scrolled out as far as the left
    terminal.emit('onScroll');
    await sleep(10);
    check('a left with nothing on it yet says what it is for', sideOf(wide, 'left').classList.contains('empty')
      && sideOf(wide, 'left').querySelector('.at-terminal-empty').textContent === 'What scrolls out of the terminal is shown here.'
      && text(left(), -1) === '' && text(right(), 0) === '' && text(right(), -1) === 'row 4' && carry().textContent === '',
      [text(left(), -1), text(right(), -1), carry().textContent]);
    terminal.scrolledBack = BASE - 55; // one row above the left's first
    terminal.emit('onScroll');
    await sleep(10);
    check('one line above is one line', note('left') === '1 line above', note('left'));
    terminal.scrolledBack = 0;
    terminal.emit('onScroll');
    await sleep(10);

    // What a search found in the buffer is picked out in the rows drawn of
    // it, on both sides and in the line carried over; the terminal marks
    // its own rows itself.
    found = new Map([[450, [{ start: 0, end: 3, cls: 'find' }]], [493, [{ start: 4, end: 7, cls: 'find current' }]], [505, [{ start: 0, end: 3, cls: 'find' }]]]);
    dock.repaint();
    await sleep(10);
    check('a search\'s matches are marked in the drawn rows', left().children[4].innerHTML === '<mark class="find">row</mark> 450'
      && right().children[0].innerHTML === 'row <mark class="find current">493</mark>', [left().children[4].innerHTML, right().children[0].innerHTML]);
    check('in the line carried over too', carry().firstChild.innerHTML === right().children[0].innerHTML);
    check('and nowhere else', wide.slot.querySelectorAll('mark').length === 3, wide.slot.querySelectorAll('mark').length);
    found = null;
    dock.repaint();
    await sleep(10);
    check('and unmarked when the search is over', wide.slot.querySelectorAll('mark').length === 0);

    // The cell of the buffer under a pointer on a drawn row: the row it
    // shows, and the column along it in the terminal's cells.
    {
      const at = (el, clientX) => dock.cellAt({ target: el, clientX });
      const cell = (found) => (found ? `${found.row}:${found.col}` : 'none');
      check('a pointer on a drawn row is on a cell of the buffer', cell(at(left().children[4], 25)) === '450:2' && cell(at(right().children[0], 0)) === '493:0',
        [cell(at(left().children[4], 25)), cell(at(right().children[0], 0))]);
      check('past the grid\'s last column it is on none', cell(at(left().children[4], 88 * 10 + 5)) === 'none');
      check('nor is one on the terminal itself, on the air round the rows, or on the line carried over', cell(at(container, 20)) === 'none'
        && cell(at(sideOf(wide, 'left').querySelector('.at-terminal-body'), 20)) === 'none' && cell(at(carry().firstChild, 61)) === 'none');

      // A link under the pointer is picked out by an element over its
      // cells: the row itself is not drawn again, which would lose text
      // picked out in it.
      const row = left().children[4];
      const node = row.firstChild;
      const picks = () => Array.from(wide.slot.querySelectorAll('.at-terminal-pick')).filter((el) => !el.hidden);
      dock.pick({ cells: [{ row: 450, start: 4, end: 7 }] });
      check('a link picked out is an element over its cells', picks().length === 1 && picks()[0].closest('.at-terminal-side') === sideOf(wide, 'left')
        && picks()[0].style.width === '30px' && picks()[0].style.left.endsWith('40px') && picks()[0].style.top.endsWith('80px')
        && !picks()[0].classList.contains('pending'), picks().map((el) => el.getAttribute('style')));
      check('the row under it is the row it was', left().children[4] === row && row.firstChild === node && !row.querySelector('mark'));
      check('and the pointer says it can be pressed', left().style.cursor === 'pointer' && right().style.cursor === '');
      dock.pick({ cells: [{ row: 450, start: 4, end: 7 }], pending: true });
      check('it shows its press waiting', picks().length === 1 && picks()[0].classList.contains('pending'));
      terminal.scrolledBack = 2;
      terminal.emit('onScroll');
      await sleep(10);
      check('it stays on its row when the rows move', picks().length === 1 && picks()[0].style.top.endsWith('120px'), picks().map((el) => el.style.top));
      terminal.scrolledBack = 0;
      terminal.emit('onScroll');
      await sleep(10);
      dock.pick({ cells: [{ row: 495, start: 0, end: 3 }] });
      check('one in the rows over the terminal is on the right', picks().length === 1 && picks()[0].closest('.at-terminal-side') === sideOf(wide, 'right')
        && right().style.cursor === 'pointer' && left().style.cursor === '');
      dock.pick({ cells: [{ row: 520, start: 0, end: 3 }] });
      check('one on a row the terminal shows itself is the terminal\'s to mark', picks().length === 0);
      dock.pick({ cells: [{ row: 450, start: 80, end: 88 }, { row: 451, start: 2, end: 6 }, { row: 493, start: 2, end: 5 }, { row: 520, start: 0, end: 3 }] });
      check('one broken over rows is picked out on each of them, on either side', picks().length === 3
        && picks().map((el) => el.style.width).join() === '80px,40px,30px' && picks()[2].closest('.at-terminal-side') === sideOf(wide, 'right')
        && left().style.cursor === 'pointer' && right().style.cursor === 'pointer', picks().map((el) => el.getAttribute('style')));
      dock.pick({ cells: [{ row: 450, start: 4, end: 7 }] });
      check('and the next one on its own', picks().length === 1 && picks()[0].style.width === '30px' && right().style.cursor === '');
      dock.pick(null);
      check('and none is none', picks().length === 0 && left().style.cursor === '' && right().style.cursor === '');
    }

    // A press on drawn rows is a press on the terminal: one begun there and
    // let go of there.
    const press = (el) => {
      el.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true }));
      el.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true }));
    };
    textarea.blur();
    let focuses = terminal.focuses;
    // A drag begun in the page and let go of over a side is the page's: the
    // keyboard stays where it is. (A review's press the window does not
    // hear at all: only its release.)
    document.body.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true }));
    left().dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true }));
    left().dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true }));
    check('a drag from the page let go of over a side leaves the keyboard where it is', terminal.focuses === focuses && document.activeElement !== textarea);
    press(left());
    check('a press on the left gives the terminal the keyboard', terminal.focuses === focuses + 1 && document.activeElement === textarea);
    check('and both sides are marked', sidesIn(wide).every((el) => el.classList.contains('focused')));
    textarea.blur();
    check('and unmarked together', sidesIn(wide).every((el) => !el.classList.contains('focused')));
    // Quiet with the keyboard in the page; awake while something calls the
    // reader there (a search, a reference marked), both at once, until
    // every call has rested.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const awake = () => sidesIn(wide).map((el) => el.classList.contains('awake'));
    check('quiet with the keyboard in the page', awake().every((on) => !on));
    dock.wake('search');
    check('a call wakes both sides', awake().every((on) => on) && dock.isAwake('search') && dock.isAwake());
    dock.wake('ref');
    dock.rest('search');
    check('they stay awake while another call stands', awake().every((on) => on) && !dock.isAwake('search'));
    dock.rest('ref');
    check('and go quiet when none does', awake().every((on) => !on) && !dock.isAwake());
    check('a side is not the page', dock.inSide(left()) && dock.inSide(right()) && !dock.inSide(document.body));
    {
      // Lit from a row (ref-line-light.js): a side showing rows after it is
      // lit, with the rows up to it under its veil; one showing none is not.
      // The left draws 446 to 492, the right 493 to 499 over the terminal's
      // own, and the line under the left is 493 again.
      const lit = () => sidesIn(wide).map((el) => el.classList.contains('lit'));
      const carry = () => sideOf(wide, 'left').querySelector('.at-terminal-carry');
      check('nothing is lit at first', lit().every((on) => !on) && dock.litFrom() === null);
      const marker = { line: 470, isDisposed: false };
      dock.light(marker);
      check('lit from a row on the left: both sides are lit', lit().every((on) => on) && dock.litFrom() === 470, lit());
      check('and the line carried under the left, which comes after it', carry().classList.contains('lit'));
      check('the right, all after it, has no veil over it', sideOf(wide, 'right').querySelector('.at-terminal-veil').style.height === '0px');
      marker.line = 495; // the output has scrolled it, or the light has moved on
      dock.repaint();
      await new Promise((resolve) => setTimeout(resolve, 5));
      check('lit from a row on the right: the left is all before it and at rest', lit().join() === 'false,true', lit());
      check('and the carried line, 493, is before it too', !carry().classList.contains('lit'));
      marker.line = 541;
      dock.repaint();
      await new Promise((resolve) => setTimeout(resolve, 5));
      check('lit from the terminal\'s last row: nothing comes after it yet', lit().every((on) => !on));
      marker.line = 470;
      dock.wake('ref');
      check('awake, the sides are whole and the light waits under it', awake().every((on) => on) && lit().every((on) => on));
      dock.rest('ref');
      marker.isDisposed = true; marker.line = -1; // its row trimmed away
      dock.repaint();
      await new Promise((resolve) => setTimeout(resolve, 5));
      check('a row gone takes the light with it', lit().every((on) => !on) && dock.litFrom() === null);
      dock.light(null);
      const style = document.getElementById('at-terminal-dock-style').textContent;
      check('the veil is as faint as the side at rest, over the terminal\'s ground',
        /\.at-terminal-side\.lit:not\(\.awake\) \.at-terminal-body > \.at-terminal-veil \{[^}]*opacity: calc\(1 - var\(--at-quiet-ink\)\)/.test(style)
        && /\.at-terminal-veil \{[^}]*background: var\(--at-terminal-ground/.test(style));
    }
    // What is picked out in the drawn rows is the terminal's own selection
    // (the renderer gives it as marks), so the rows are not the page's to
    // select, and a press that picked text out gives the terminal the
    // keyboard like any other: it is what copies and comments on it.
    focuses = terminal.focuses;
    press(right());
    check('a press on the right gives the terminal the keyboard too', terminal.focuses === focuses + 1);
    textarea.blur();
    check('the drawn rows are not the page\'s to select', /\.at-terminal-text \{[^}]*user-select: none/.test(document.getElementById('at-terminal-dock-style').textContent)
      && !/::selection/.test(document.getElementById('at-terminal-dock-style').textContent));
    check('the terminal\'s selection in them is a mark of its colour', /\.at-terminal-text mark\.sel \{ background: #26639f; \}/.test(document.getElementById('at-terminal-dock-style').textContent));
    check('the marks are asked for the rows drawn, from the left\'s first to the terminal\'s first', asked.length > 0 && asked.at(-1).join() === '446,500', asked.at(-1));
    {
      // Where a row is on the screen, for what is put beside it.
      const box = (row) => dock.rowBox(row);
      check('a drawn row has a place, in the terminal\'s cells', !!box(450) && box(450).cellWidth === CELL.width && box(450).cellHeight === CELL.height
        && !!box(493) && !!box(499), [box(450), box(493)]);
      check('a row above the left\'s first has none', box(445) === null && box(-1) === null);
    }
    // The air around the rows is the side's too: a press or a wheel there is
    // the terminal's, and one on the terminal itself is left to it.
    const air = sideOf(wide, 'left').querySelector('.at-terminal-body');
    focuses = terminal.focuses;
    press(air);
    check('a press on the air around the rows gives the terminal the keyboard', terminal.focuses === focuses + 1);
    let turns = terminal.scrolls.length;
    air.dispatchEvent(new dom.window.WheelEvent('wheel', { deltaY: -40, bubbles: true, cancelable: true }));
    check('and a wheel there scrolls it', terminal.scrolls.length === turns + 1 && terminal.scrolls.at(-1) === -2, terminal.scrolls);
    focuses = terminal.focuses;
    turns = terminal.scrolls.length;
    const own = new dom.window.WheelEvent('wheel', { deltaY: -40, bubbles: true, cancelable: true });
    container.dispatchEvent(own);
    press(container);
    check('a wheel or a press on the terminal itself is the terminal\'s own',
      terminal.scrolls.length === turns && !own.defaultPrevented && terminal.focuses === focuses, [terminal.scrolls.length, turns, terminal.focuses, focuses]);
    terminal.scrollToBottom();
    textarea.blur();
    // A side comes forward for a pointer that moves over it, not for one it
    // came up under.
    const leftSide = sideOf(wide, 'left');
    const move = (movementX, buttons = 0) => {
      const event = new dom.window.Event('pointermove', { bubbles: true });
      event.movementX = movementX;
      event.movementY = 0;
      event.buttons = buttons;
      air.dispatchEvent(event);
    };
    for (const el of sidesIn(wide)) el.classList.remove('pointed'); // the wheels above pointed at them
    move(0);
    check('a pointer that has not moved leaves a side at rest', !leftSide.classList.contains('pointed'));
    move(3);
    check('one that moves over it brings it forward', leftSide.classList.contains('pointed') && !sideOf(wide, 'right').classList.contains('pointed'));
    leftSide.dispatchEvent(new dom.window.Event('pointerleave'));
    check('and it rests again when the pointer leaves', !leftSide.classList.contains('pointed'));
    // A drag selecting in the page that runs over a side is reading the
    // page; one begun on the side is the side's.
    document.body.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true }));
    move(3, 1);
    check('one held in a press begun in the page leaves it at rest', !leftSide.classList.contains('pointed'));
    document.body.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true }));
    air.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true }));
    move(3, 1);
    check('one held in a press begun on it brings it forward', leftSide.classList.contains('pointed'));
    air.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true }));
    leftSide.dispatchEvent(new dom.window.Event('pointerleave'));
    air.dispatchEvent(new dom.window.WheelEvent('wheel', { deltaY: 0, bubbles: true, cancelable: true }));
    check('a wheel turned over it points at it too', leftSide.classList.contains('pointed'));
    leftSide.dispatchEvent(new dom.window.Event('pointerleave'));

    dock.undock();
    check('undocked, the sides are gone', sidesIn(wide).length === 0 && !wide.slot.firstChild);
    check('the terminal going home is told, and no row has a place', undocks === 1 && dock.rowBox(450) === null, undocks);
    dock.release();

    // A view with too little for a column in its middle: 1200 wide, two
    // sides at their least (401, 36 columns of 10) would leave the column
    // 398, under its least share of 702. The right has its least, the
    // column its measure beside it, and the 97 left over are empty at the
    // left, so the column is as near the middle as it can be.
    const narrow = viewOf(1200);
    terminal.resizes.length = 0;
    dock.dock(narrow.slot, { column: narrow.column });
    check('too little for the column between: the right side alone', sidesIn(narrow).length === 1 && !!sideOf(narrow, 'right')
      && 1200 - 2 * 401 < Math.ceil(702 * PAGE_LEAST), sidesIn(narrow).length);
    check('at its least, the rest empty at the left', terminal.resizes.join() === `${MIN_COLS}x42` && widths(narrow) === '97px,401px',
      [terminal.resizes, widths(narrow)]);
    {
      const pane = sideOf(narrow, 'right').querySelector('.at-terminal-text');
      check('all that is above the terminal is drawn over it', pane.children.length === 7 && text(pane, 0) === 'row 493');
      check('and its strip says how much more', sideOf(narrow, 'right').querySelector('.at-terminal-strip-note').textContent === '493 lines above');
    }
    dock.undock();
    dock.release();

    // The least both sides are used at: 1413 wide leaves the column 611,
    // its least share of 702, between two sides of 401, 36 columns.
    const least = viewOf(1413);
    terminal.resizes.length = 0;
    dock.dock(least.slot, { column: least.column });
    check('from the least a CLI reads at, both sides', sidesIn(least).length === 2 && terminal.resizes.join() === `${MIN_COLS}x42`
      && widths(least) === '401px,401px', [terminal.resizes, widths(least)]);

    // The view's size changes under it (another display, a new resolution):
    // the sides are laid out for the size it has now.
    const resizeTo = async (width, height) => {
      Object.defineProperty(least.host, 'clientWidth', { value: width, configurable: true });
      if (height) least.host.dataset.sideHeight = String(height);
      window.dispatchEvent(new dom.window.Event('resize'));
      await sleep(320);
    };
    terminal.resizes.length = 0;
    await resizeTo(1900);
    check('a view grown wider has wider sides, and the grid their width', terminal.resizes.join() === '55x42'
      && sidesIn(least).length === 2 && sideOf(least, 'left').style.width === '591px' && widths(least) === '591px,591px',
      [terminal.resizes, widths(least)]);
    check('with the rows above the terminal on them', text(sideOf(least, 'right').querySelector('.at-terminal-text'), -1) === 'row 499');
    terminal.resizes.length = 0;
    await resizeTo(1440);
    check('one grown narrower keeps both sides at their least, the column narrowed between them', terminal.resizes.join() === `${MIN_COLS}x42`
      && sidesIn(least).length === 2 && widths(least) === '401px,401px', [terminal.resizes, widths(least)]);
    terminal.resizes.length = 0;
    await resizeTo(1200);
    check('one grown narrow keeps the right alone, the terminal still in it', terminal.resizes.length === 0
      && sidesIn(least).length === 1 && least.slot.contains(container) && widths(least) === '97px,401px', [terminal.resizes, widths(least)]);
    terminal.resizes.length = 0;
    window.dispatchEvent(new dom.window.Event('resize'));
    await sleep(320);
    check('a size that changes nothing costs nothing', terminal.resizes.length === 0, terminal.resizes);
    await resizeTo(1200, 900);
    check('a shorter view has fewer rows a side, and the grid its own still', terminal.resizes.length === 0
      && sideOf(least, 'right').querySelector('.at-terminal-text').children.length === 1, terminal.resizes);
    terminal.resizes.length = 0;
    await resizeTo(900);
    const underShare = () => least.host.style.getPropertyValue('--at-terminal-under');
    check('one with no room beside the column has the terminal under it, at the golden split\'s minor share',
      dock.isDocked() && sidesIn(least).length === 1 && sideOf(least, 'right').classList.contains('under') && least.slot.contains(container)
      && underShare() === `${UNDER_COLUMN}fr` && widths(least) === ',' && terminal.resizes.join() === '85x42',
      [terminal.resizes, underShare(), widths(least)]);
    await resizeTo(900, 150);
    check('one too low for its rows there too sends it home', !dock.isDocked() && atHome() && !least.slot.firstChild && widths(least) === ',' && underShare() === '' && dock.isHeld(),
      [widths(least), underShare()]);
    terminal.resizes.length = 0;
    await resizeTo(1200, 1020);
    check('and one that grows again has it back', dock.isDocked() && least.slot.contains(container) && widths(least) === '97px,401px' && underShare() === ''
      && terminal.resizes.join() === `${MIN_COLS}x42`, [terminal.resizes, widths(least)]);
    dock.undock();
    terminal.resizes.length = 0;
    window.dispatchEvent(new dom.window.Event('resize'));
    await sleep(320);
    check('and out of the view a change of size is not the dock\'s', terminal.resizes.length === 0);
    dock.release();

    // A small screen: the column is narrowed for the terminal's least.
    const small = viewOf(1050);
    terminal.resizes.length = 0;
    dock.dock(small.slot, { column: small.column });
    check('a small screen gives the terminal its least', terminal.resizes.join() === `${MIN_COLS}x42` && widths(small) === '0px,401px', [terminal.resizes, widths(small)]);
    dock.undock();
    dock.release();

    // A view too low for a side's rows has none.
    const low = viewOf(2560, 150);
    check('nor sides too low to read', dock.dock(low.slot, { column: low.column }) === false && !dock.isDocked() && !low.slot.firstChild && atHome());
    dock.undock();
    dock.release();
  }

  // --- a view that fills the window: its room is planned for the window ---
  {
    const terminal = fakeTerminal({ lines: Array.from({ length: 42 }, () => 'text'), cursorY: 41 });
    // The host is still as wide as it is on the page when the room is made.
    const view = viewOf(2560);
    const screen = createTerminalDock({ terminal, container, fit: () => {}, covered: () => false, measure: () => CELL });
    screen.reserve(view.slot, { column: view.column });
    check('room for a view on its way to the screen is planned by what there is to go by', widths(view) === '921px,921px', widths(view));
    screen.undock();
    screen.release();
    const inWindow = createTerminalDock({ terminal, container, fit: () => {}, covered: () => false, measure: () => CELL, fillsWindow: true });
    dom.window.innerWidth = 1500;
    inWindow.reserve(view.slot, { column: view.column });
    check('room for a view that fills the window is planned for the window\'s width', widths(view) === '401px,401px', widths(view));
    inWindow.undock();
    inWindow.release();
  }

  // --- under a table: one side, as wide as the view ---
  {
    check('under a table the terminal has the columns the view\'s width holds',
      JSON.stringify(planUnder({ width: 1600, cellWidth: 9.63, chrome: CHROME })) === JSON.stringify({ under: true, sides: 1, cols: 161, side: 1600, share: 1 }),
      planUnder({ width: 1600, cellWidth: 9.63, chrome: CHROME }));
    check('under the column, the golden split\'s minor share of the height', planUnder({ width: 960, cellWidth: 9.63, chrome: CHROME, share: UNDER_COLUMN }).share === UNDER_COLUMN
      && planUnder({ width: 960, cellWidth: 9.63, chrome: CHROME, share: UNDER_COLUMN }).cols === 95);
    check('more than the reading measure a side beside the column stops at', planUnder({ width: 2560, cellWidth: 10, chrome: CHROME }).cols === 251 && MAX_COLS < 251);
    check('and none in a view too narrow for a side, or not laid out', planUnder({ width: MIN_COLS * 10 + CHROME - 1, cellWidth: 10, chrome: CHROME }) === null
      && planUnder({ width: 0, cellWidth: 10 }) === null && planUnder({ width: 1600, cellWidth: 0 }) === null);

    const terminal = fakeTerminal({ lines: Array.from({ length: 42 }, () => 'text'), cursorY: 41 });
    const dock = createTerminalDock({ terminal, container, fit: () => {}, covered: () => false, measure: () => CELL });
    const view = viewOf(2560);
    const told = (name) => view.host.style.getPropertyValue(name);
    const note = (which) => sideOf(view, which).querySelector('.at-terminal-strip-note').textContent;
    dock.dock(view.slot, { column: view.column });
    check('beside the column first', dock.isDocked() && sidesIn(view).length === 2 && terminal.resizes.join() === '88x42', terminal.resizes);
    check('where the left says how much is above', note('left') !== '' && note('right') === '', [note('left'), note('right')]);
    // A table opens over the column: its half of the view holds a sheet 440 high.
    view.host.dataset.sideHeight = '440';
    textarea.focus();
    check('the same slot, laid out for a table, is docked again', dock.dock(view.slot, { under: true }) === true && dock.isDocked());
    check('one side, the terminal\'s own, with the row the view gives it', sidesIn(view).length === 1 && sideOf(view, 'right').classList.contains('under')
      && sideOf(view, 'right').style.width === '' && sideOf(view, 'right').contains(container), sidesIn(view).map((el) => el.className));
    check('the view is told the terminal is under it, and no longer beside it', told('--at-terminal-under') === '1fr'
      && told('--at-terminal-left') === '' && told('--at-terminal-right') === '' && told('--at-terminal-top') === '0px',
      [told('--at-terminal-under'), widths(view), told('--at-terminal-top')]);
    check('one change of width: the view\'s, as tall as it was', terminal.resizes.join() === '88x42,251x42', terminal.resizes);
    // (440 - 16 - 10) / 20: 20 of the terminal's 42 rows through the window.
    check('its window is the last of its rows, the view\'s width across', windowIn(view).style.height === `${20 * CELL.height}px`
      && windowIn(view).style.width === `${251 * CELL.width + 18}px` && container.style.height === `${42 * CELL.height}px`,
      [windowIn(view).style.height, windowIn(view).style.width, container.style.height]);
    check('with no rows drawn over it', sideOf(view, 'right').querySelector('.at-terminal-text').children.length === 0);
    check('and the keyboard still in it', document.activeElement === textarea && dock.hasFocus());
    check('which says how much is above, being alone', note('right') !== '', note('right'));
    check('asked for again as it is, nothing is done', dock.dock(view.slot, { under: true }) === true && terminal.resizes.length === 2);
    // The table closes: the column again.
    view.host.dataset.sideHeight = '1020';
    check('laid out for the column again', dock.dock(view.slot, { column: view.column }) === true && sidesIn(view).length === 2
      && !sideOf(view, 'right').classList.contains('under') && sideOf(view, 'right').style.width === '921px', sidesIn(view).map((el) => el.className));
    check('the view is told so', widths(view) === '921px,921px' && told('--at-terminal-under') === '' && told('--at-terminal-top') === '',
      [widths(view), told('--at-terminal-under'), told('--at-terminal-top')]);
    check('one change of width back', terminal.resizes.join() === '88x42,251x42,88x42', terminal.resizes);
    check('and the left says how much is above again, the right nothing', note('left') !== '' && note('right') === '', [note('left'), note('right')]);
    // A table opened first, from the pages.
    dock.undock();
    check('home between views', atHome() && !dock.isDocked());
    view.host.dataset.sideHeight = '440';
    check('room under a table is reserved as one side', dock.reserve(view.slot, { under: true }) === true && sidesIn(view).length === 1
      && told('--at-terminal-under') === '1fr' && !dock.isDocked(), sidesIn(view).length);
    // Too little under a table for a side worth its rows: the table has it all.
    view.host.dataset.sideHeight = '150';
    check('a half too low for the terminal has none', dock.dock(view.slot, { under: true }) === false && sidesIn(view).length === 0
      && told('--at-terminal-under') === '' && atHome(), [sidesIn(view).length, told('--at-terminal-under')]);
    dock.undock();
    dock.release();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
