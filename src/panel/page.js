// The window's page while a Chrome panel has its terminal (server.js).
//
// The terminal here goes on reading all the output, on the panel's grid, so
// what is built on it (the session's state, the phone view, the search) goes on
// as before, and what the panel shows is this terminal's own state: copied
// once, when it is taken, and fed the same output after.
//
// The grid takes the panel's width and keeps its height. A CLI that draws
// inline leaves a stale copy of every row a taller screen uncovers
// (terminal-dock.js), so the panel shows this many rows, whatever its height.
// What a change of width leaves is taken out once the CLI has printed its
// screen again (repaint.js), each way, and before the panel gets its copy.

const { SerializeAddon } = require('@xterm/addon-serialize');
const { linksIn } = require('./links');
const { dropStale } = require('./repaint');

// What a panel gets of the scrollback. The rest is here when it comes back.
const SCROLLBACK = 5000;
// Output that stops inside an escape sequence is waited on this long.
const WHOLE_MS = 400;
const TAIL_CHARS = 4096;
// A CLI answers a change of width within some 100 ms, and later on a machine
// that is busy. The old copy is looked for every LOOK_MS while output comes. A
// panel waits for that START_MS where no output comes at all, and DONE_MS at
// most; the search goes on to LATE_MS, and a panel is given a new copy if it
// finds something after all.
const LOOK_MS = 80;
const START_MS = 350;
const DONE_MS = 700;
const LATE_MS = 3000;

// Output cut inside an escape sequence: the terminal here has read the start of
// it, which no copy of its rows carries, and the panel would print the rest.
function endsMidSequence(text) {
  const at = text.lastIndexOf('\x1b');
  if (at === -1) return false;
  const rest = text.slice(at + 1);
  if (!rest) return true;
  if (rest[0] === '[') return !/^\[[0-?]*[ -/]*[@-~]/.test(rest);
  // A string (OSC, DCS, APC, PM) runs to a bell or to ESC \, whose ESC would
  // have been the last one.
  if (rest[0] === ']') return !rest.includes('\x07');
  if (/^[P_^X]/.test(rest)) return true;
  return !/^[ -/]*[0-~]/.test(rest);
}

// What the addon leaves out and a CLI relies on: a scroll region, and a cursor
// that is hidden while the CLI draws its own.
function modesLeftOut(terminal) {
  let out = '';
  const core = terminal._core;
  const buffer = core && core.buffer;
  if (buffer && (buffer.scrollTop !== 0 || buffer.scrollBottom !== terminal.rows - 1)) {
    out += `\x1b7\x1b[${buffer.scrollTop + 1};${buffer.scrollBottom + 1}r\x1b8`; // setting it moves the cursor
  }
  if (core && core.coreService && core.coreService.isCursorHidden) out += '\x1b[?25l';
  return out;
}

// send(copy): to main. beforeTake: lets go of whatever holds output back.
// onChange(taken): the page shows whose the terminal is. refit: the grid may
// be its container's again. box: the container's size, as a string. again():
// has the terminal taken anew, for a new copy.
function createPanelHold({ terminal, send, beforeTake, onChange, refit, box, again }) {
  const serializer = new SerializeAddon();
  terminal.loadAddon(serializer);

  // One rule for every way this page has of sizing the grid (the window, the
  // launcher strip, a view beside a document): while a panel has it, none do.
  const resize = terminal.resize.bind(terminal);
  let taken = null; // { id, cols, home, parsed, copied, timer }
  let repaint = null; // the CLI's answer to a change of width, while it is awaited
  let tail = '';
  terminal.resize = (cols, rows) => { if (!taken) resize(cols, rows); };

  // Changes the grid by `change`, and calls `done` once the CLI has printed its
  // screen again for it and the old copy of that is gone, or without that when
  // it takes too long: `late` is then called if it comes to that.
  function regrid(change, done, late) {
    if (repaint) repaint.end();
    const { cols } = terminal;
    const screenRow = () => terminal.registerMarker(-terminal.buffer.active.cursorY);
    const was = screenRow(); // the screen's first row at the old width
    change();
    if (terminal.cols === cols) { if (was) was.dispose(); done(); return; }
    const began = Date.now();
    let heard = false; // any output since the change
    let news = false; // and since the last look
    let waiting = true; // done is still to be called
    let homed = false; // it has gone to the screen's first row, to print it again
    let mark = null; // the row it prints from: the screen's first
    const markScreen = () => {
      if (mark) mark.dispose();
      mark = screenRow();
    };
    const look = () => {
      news = false;
      if (!mark || mark.isDisposed) return false;
      try {
        if (!dropStale(terminal, mark.line, homed && was && !was.isDisposed ? was.line : -1)) return false;
      } catch { return false; }
      terminal.scrollToBottom();
      terminal.refresh(0, terminal.rows - 1);
      return true;
    };
    const tick = () => {
      const found = news && look();
      const took = Date.now() - began;
      if (found) mine.end();
      if (waiting && (found || took >= DONE_MS || (!heard && took >= START_MS))) { waiting = false; done(); }
      else if (found) late();
      if (took >= LATE_MS) mine.end();
    };
    const mine = {
      heard() { heard = true; news = true; },
      // It has gone to the screen's first row, to print from there. What it
      // printed before that, still for the old width, has moved the screen on.
      home() { homed = true; markScreen(); },
      end() {
        clearInterval(timer);
        if (repaint === mine) repaint = null;
        if (mark) mark.dispose();
        mark = null;
        if (was) was.dispose();
      },
    };
    const timer = setInterval(tick, LOOK_MS);
    markScreen();
    repaint = mine;
  }
  terminal.parser.registerCsiHandler({ final: 'H' }, (params) => {
    if (repaint && (params[0] || 1) === 1 && (params[1] || 1) === 1) repaint.home();
    return false; // the terminal's own to carry out
  });

  function copy(id) {
    if (!taken || taken.id !== id || taken.copied) return;
    clearTimeout(taken.timer);
    taken.copied = true;
    send({
      id,
      cols: terminal.cols,
      rows: terminal.rows,
      after: taken.parsed,
      data: serializer.serialize({ scrollback: SCROLLBACK }) + modesLeftOut(terminal),
      links: linksIn(terminal, SCROLLBACK),
    });
  }

  function copyWhenWhole(id) {
    if (!taken || taken.id !== id || taken.copied) return;
    if (!endsMidSequence(tail)) { copy(id); return; }
    if (!taken.timer) taken.timer = setTimeout(() => copy(id), WHOLE_MS);
  }

  return {
    isTaken: () => !!taken,
    // Goes with each piece of output written to the terminal: called once it
    // has been read, before any later piece is.
    wrote(data) {
      const id = taken ? taken.id : 0;
      return () => {
        tail = (tail + data).slice(-TAIL_CHARS);
        if (taken && taken.id === id) taken.parsed += 1;
        if (repaint) repaint.heard();
        if (taken && taken.id === id && taken.timer) copyWhenWhole(id);
      };
    },
    take({ id, cols }) {
      if (!taken) beforeTake();
      const home = taken ? taken.home : { cols: terminal.cols, rows: terminal.rows, box: box() };
      if (taken) clearTimeout(taken.timer);
      const first = !taken;
      taken = { id, cols, home, parsed: 0, copied: false, timer: null };
      if (first) onChange(true);
      terminal.write('', () => { // after all that is on its way in
        if (!taken || taken.id !== id) return;
        regrid(() => resize(cols, home.rows), () => copyWhenWhole(id), () => { if (taken && taken.id === id) again(); });
      });
    },
    returned() {
      if (!taken) return;
      const { home, timer } = taken;
      clearTimeout(timer);
      taken = null;
      terminal.write('', () => {
        if (taken) return; // and taken again
        // In a box the size it was, the grid is the one it had (settle, in
        // terminal-dock.js, says why a fit alone is not the same).
        regrid(() => { if (box() === home.box) resize(home.cols, home.rows); else refit(); }, () => refit(), () => {});
      });
      onChange(false);
    },
  };
}

module.exports = { createPanelHold, endsMidSequence };
