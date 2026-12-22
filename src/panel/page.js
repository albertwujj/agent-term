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
const { dropStale } = require('./repaint');

// What a panel gets of the scrollback. The rest is here when it comes back.
const SCROLLBACK = 5000;
// Output that stops inside an escape sequence is waited on this long.
const WHOLE_MS = 400;
const TAIL_CHARS = 4096;
// A CLI answers a change of width within some 100 ms, in a few pieces: it is
// done when it has been quiet for QUIET_MS. One that never starts is given
// START_MS, and one that is busy printing DONE_MS.
const QUIET_MS = 90;
const START_MS = 350;
const DONE_MS = 700;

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
// be its container's again. box: the container's size, as a string.
function createPanelHold({ terminal, send, beforeTake, onChange, refit, box }) {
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
  // screen again for it and the old copy of that is gone.
  function regrid(change, done) {
    if (repaint) repaint.finish();
    const { cols } = terminal;
    change();
    if (terminal.cols === cols) { done(); return; }
    const { baseY, cursorY } = terminal.buffer.active;
    const mark = terminal.registerMarker(-cursorY); // the screen's first row, where it prints from
    const began = Date.now();
    const mine = {
      timer: 0,
      wait(ms) { clearTimeout(mine.timer); mine.timer = setTimeout(mine.finish, ms); },
      heard() { mine.wait(Math.max(0, Math.min(QUIET_MS, began + DONE_MS - Date.now()))); },
      finish() {
        if (repaint !== mine) return;
        repaint = null;
        clearTimeout(mine.timer);
        const start = mark && !mark.isDisposed ? mark.line : baseY;
        if (mark) mark.dispose();
        try {
          if (dropStale(terminal, start)) {
            terminal.scrollToBottom();
            terminal.refresh(0, terminal.rows - 1);
          }
        } catch {}
        done();
      },
    };
    repaint = mine;
    mine.wait(START_MS);
  }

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
        else if (taken && taken.id === id && taken.timer) copyWhenWhole(id);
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
        regrid(() => resize(cols, home.rows), () => copyWhenWhole(id));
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
        regrid(() => { if (box() === home.box) resize(home.cols, home.rows); else refit(); }, () => refit());
      });
      onChange(false);
    },
  };
}

module.exports = { createPanelHold, endsMidSequence };
