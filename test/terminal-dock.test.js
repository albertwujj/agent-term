// The terminal shown inside a full-screen view (src/terminal-dock.js), in
// jsdom with a terminal that records what is asked of it.
//
// What the dock promises is about the grid's size: its height is never
// changed, its width changes when the terminal is shown in a view and back
// when the terminal itself is next in sight, and nothing re-fits it while a
// view has the screen. Beside a column with room on both sides, the rows
// above the terminal's window are drawn in the margins, older on the left.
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
  createTerminalDock, chooseCols, chooseRows, emptyRowsBelow, MAX_COLS, SHOWN_ROWS, SHOWN_MIN_ROWS, MARGIN_MIN_COLS,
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

  // --- the rows a screen gives it ---
  {
    const rowsOn = (screenHeight, rows = 44) => chooseRows({ screenHeight, cellHeight: 19, rows });
    check('a tall screen gives it the most rows', rowsOn(1440) === SHOWN_ROWS && rowsOn(900) === SHOWN_ROWS, [rowsOn(1440), rowsOn(900)]);
    check('a short one its share of the height, in whole rows', rowsOn(800) === 15 && rowsOn(720) === 13, [rowsOn(800), rowsOn(720)]);
    check('and never fewer than a prompt and a question need', rowsOn(400) === SHOWN_MIN_ROWS, rowsOn(400));
    check('a larger text size counts the same height in fewer rows', chooseRows({ screenHeight: 900, cellHeight: 24, rows: 36 }) === 13);
    check('a terminal with fewer rows shows them all', rowsOn(900, 6) === 6);
    check('a screen that cannot be measured gets the most', rowsOn(0) === SHOWN_ROWS && rowsOn(undefined) === SHOWN_ROWS);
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
    // Its box at home is the size it was, so the grid is the one the view
    // found, asked for as that: a fit from the view's width can land a
    // column off and be corrected, two changes where one was owed.
    check('and is given back the very grid it had', terminal.resizes.join() === '100x42,154x42', terminal.resizes);
    dock.settle();
    check('and only once', fits === 1 && terminal.resizes.length === 2);

    // Leaving for the terminal itself.
    const third = slotOf(700);
    dock.hold();
    dock.dock(third);
    check('a narrower view gives it what fits', terminal.resizes[2] === '67x42', terminal.resizes);
    dock.undock();
    check('undocked, the view still holds it', dock.isHeld() && fits === 1);
    dock.release();
    check('released in sight, it is fitted at once', !dock.isHeld() && fits === 2, fits);
    check('and has its grid back', terminal.resizes.join() === '100x42,154x42,67x42,154x42', terminal.resizes);

    // The window came back another size: the grid is the fit's to choose.
    dock.hold();
    dock.dock(slotOf(700));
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

  // --- the margins beside a column ---
  {
    // A buffer whose row y reads "row y", 500 rows of it scrolled out above a
    // screen of 42. The view is 2560 wide and its slot begins 1088 down; the
    // column of text is 680 wide in the middle.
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
    const dock = createTerminalDock({ terminal, container, fit: () => { terminal.cols = 264; }, covered: () => false, measure: () => CELL });
    const box = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
    const viewOf = (width, slotTop, textWidth) => {
      const slot = slotOf(width);
      slot.getBoundingClientRect = () => box(0, slotTop, width, 328);
      const scroller = document.createElement('div');
      const column = scroller.appendChild(document.createElement('div'));
      document.getElementById('view').appendChild(scroller);
      scroller.getBoundingClientRect = () => box(0, 0, width, slotTop);
      column.getBoundingClientRect = () => box((width - textWidth) / 2, 0, textWidth, 9000);
      return { slot, column };
    };
    const wide = viewOf(2560, 1088, 680);
    dock.dock(wide.slot, { column: wide.column });
    const panes = () => Array.from(wide.slot.querySelectorAll('.at-terminal-margin'));
    const left = () => wide.slot.querySelector('.at-terminal-margin.left');
    const right = () => wide.slot.querySelector('.at-terminal-margin.right');
    const text = (pane, index) => Array.from(pane.children).at(index).textContent;
    // A margin is 940 wide, less a gap each side and its padding: 89 columns
    // of 10; 1088 high, less a gap above and below and its padding: 52 rows.
    check('with room beside the column, the grid is as wide as a margin holds', terminal.resizes.join() === '89x42', terminal.resizes);
    check('and there is a margin each side', panes().length === 2 && !!left() && !!right());
    check('as wide as the grid, whole rows tall', left().style.width === '910px' && left().style.height === '1056px' && left().children.length === 52,
      [left().style.width, left().style.height, left().children.length]);
    check('each against the column, above the terminal', left().style.right === '1632px' && right().style.left === '1632px'
      && left().style.bottom === 'calc(100% + 12px)', [left().style.right, right().style.left, left().style.bottom]);
    check('the window under them is that wide too', wide.slot.querySelector('.at-terminal-dock-rows').style.width === '900px',
      wide.slot.querySelector('.at-terminal-dock-rows').style.width);
    // The window shows the screen's last 16 rows: 526 to 541.
    check('the right margin ends where the window begins', text(right(), -1) === 'row 525' && text(right(), 0) === 'row 474',
      [text(right(), 0), text(right(), -1)]);
    check('and the left one where the right begins', text(left(), -1) === 'row 473' && text(left(), 0) === 'row 422',
      [text(left(), 0), text(left(), -1)]);
    check('in the terminal\'s own letters', left().style.fontSize === '15px' && left().style.getPropertyValue('--at-cell-h') === '20px');

    // The wheel over a margin scrolls the terminal by the distance turned.
    const wheel = new dom.window.WheelEvent('wheel', { deltaY: -200, bubbles: true, cancelable: true });
    left().dispatchEvent(wheel);
    await sleep(10);
    check('a wheel over a margin scrolls the terminal', terminal.scrolls.join() === '-10' && wheel.defaultPrevented, terminal.scrolls);
    check('and all three move together', text(right(), -1) === 'row 515' && text(left(), 0) === 'row 412', [text(right(), -1), text(left(), 0)]);
    left().dispatchEvent(new dom.window.WheelEvent('wheel', { deltaY: -5, bubbles: true, cancelable: true }));
    left().dispatchEvent(new dom.window.WheelEvent('wheel', { deltaY: -15, bubbles: true, cancelable: true }));
    check('a turn too small for a row is kept for the next', terminal.scrolls.join() === '-10,-1', terminal.scrolls);
    right().dispatchEvent(new dom.window.WheelEvent('wheel', { deltaY: 3, deltaMode: 1, bubbles: true, cancelable: true }));
    check('a wheel that counts in lines scrolls lines', terminal.scrolls.at(-1) === 3, terminal.scrolls);

    // Near the top of the buffer the rows before its first are empty.
    terminal.scrolledBack = BASE - 30; // the viewport begins at row 30
    terminal.emit('onScroll');
    await sleep(10);
    check('before the buffer\'s first row a margin is empty', text(right(), -1) === 'row 55' && text(right(), 0) === 'row 4'
      && text(left(), -1) === 'row 3' && text(left(), -5) === '' && text(left(), 0) === '', [text(right(), 0), text(left(), -1), text(left(), -5)]);
    terminal.scrolledBack = 0;
    terminal.emit('onScroll');
    await sleep(10);

    // A press on a margin is a press on the terminal.
    textarea.blur();
    let focuses = terminal.focuses;
    left().dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true }));
    check('a press on a margin gives the terminal the keyboard', terminal.focuses === focuses + 1 && document.activeElement === textarea);
    check('and the three come forward together', panes().every((pane) => pane.classList.contains('focused'))
      && wide.slot.querySelector('.at-terminal-dock').classList.contains('focused'));
    textarea.blur();
    check('and recede together', panes().every((pane) => !pane.classList.contains('focused')));
    focuses = terminal.focuses;
    dom.window.getSelection().selectAllChildren(right().children[3]);
    right().dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true }));
    check('a press that picked out text leaves the keyboard where it was', terminal.focuses === focuses);
    dom.window.getSelection().removeAllRanges();

    dock.undock();
    check('undocked, the margins are gone with the frame', panes().length === 0 && !wide.slot.firstChild);
    dock.release();

    // A view with less beside its column shows the terminal under it alone:
    // 1400 wide leaves 360 a side, 31 columns of 10.
    const narrow = viewOf(1400, 560, 680);
    terminal.resizes.length = 0;
    dock.dock(narrow.slot, { column: narrow.column });
    check('margins too narrow for a CLI are not drawn', !narrow.slot.querySelector('.at-terminal-margin')
      && Math.floor((360 - 24 - 20) / CELL.width) < MARGIN_MIN_COLS);
    check('and the grid takes the reading measure', terminal.resizes.join() === '100x42', terminal.resizes);
    dock.undock();
    dock.release();

    // The least a margin is used at: 1500 wide leaves 410 a side, 36 columns.
    const least = viewOf(1500, 560, 680);
    terminal.resizes.length = 0;
    dock.dock(least.slot, { column: least.column });
    check('from the least a CLI reads at, the margins are used', least.slot.querySelectorAll('.at-terminal-margin').length === 2
      && terminal.resizes.join() === `${MARGIN_MIN_COLS}x42`, terminal.resizes);

    // The view's size changes under it (another display, a new resolution):
    // the split is laid out for the size it has now.
    const resizeTo = async (width, textWidth = 680) => {
      least.slot.getBoundingClientRect = () => box(0, 560, width, 328);
      Object.defineProperty(least.slot, 'clientWidth', { value: width, configurable: true });
      least.column.getBoundingClientRect = () => box((width - textWidth) / 2, 0, textWidth, 9000);
      window.dispatchEvent(new dom.window.Event('resize'));
      await sleep(320);
    };
    terminal.resizes.length = 0;
    await resizeTo(1900);
    check('a view grown wider has wider margins, and the grid their width', terminal.resizes.join() === '56x42'
      && least.slot.querySelectorAll('.at-terminal-margin').length === 2
      && least.slot.querySelector('.at-terminal-margin.left').style.width === '580px',
      [terminal.resizes, least.slot.querySelectorAll('.at-terminal-margin').length]);
    check('with the rows above the window in them', text(least.slot.querySelector('.at-terminal-margin.right'), -1) === 'row 525');
    terminal.resizes.length = 0;
    await resizeTo(1300);
    check('one grown narrow loses them, and the grid takes the reading measure', terminal.resizes.join() === '100x42'
      && !least.slot.querySelector('.at-terminal-margin'), terminal.resizes);
    terminal.resizes.length = 0;
    window.dispatchEvent(new dom.window.Event('resize'));
    await sleep(320);
    check('a size that changes nothing costs nothing', terminal.resizes.length === 0, terminal.resizes);
    dock.undock();
    terminal.resizes.length = 0;
    window.dispatchEvent(new dom.window.Event('resize'));
    await sleep(320);
    check('and out of the view a change of size is not the dock\'s', terminal.resizes.length === 0);
    dock.release();

    // The document's scrollbar keeps its strip: the right margin stops short
    // of it, and the left is no wider than the right.
    const barred = viewOf(2560, 1088, 680);
    Object.defineProperty(barred.column.parentElement, 'offsetWidth', { value: 2560, configurable: true });
    Object.defineProperty(barred.column.parentElement, 'clientWidth', { value: 2543, configurable: true });
    terminal.resizes.length = 0;
    dock.dock(barred.slot, { column: barred.column });
    {
      const pane = barred.slot.querySelector('.at-terminal-margin.right');
      const end = parseFloat(pane.style.left) + parseFloat(pane.style.width);
      check('a scrollbar\'s strip is left clear', terminal.resizes.join() === '87x42' && end <= 2560 - 17 - 12, [terminal.resizes, end]);
    }
    dock.undock();
    dock.release();

    // One too short for them, likewise.
    const short = viewOf(2560, 150, 680);
    dock.dock(short.slot, { column: short.column });
    check('nor margins too short', !short.slot.querySelector('.at-terminal-margin'));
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
