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
const { dropStale, putBack, remember } = require('./repaint');

// What a panel gets of the scrollback. The rest is here when it comes back.
const SCROLLBACK = 5000;
// Output that stops inside an escape sequence is waited on this long.
const WHOLE_MS = 400;
const TAIL_CHARS = 4096;
// A CLI answers a change of width within some 100 ms, and later on a machine
// that is busy. The old copy is looked for every LOOK_MS while output comes. A
// panel waits for that START_MS where no output comes at all, and DONE_MS at
// most. The search goes on to LATE_MS, also after a find, and a panel is given a
// new copy if that changes what it has: on Windows ConPTY prints the screen
// again too, before the CLI does and from another row. SETTLE_MS is for the
// second one.
const LOOK_MS = 80;
const START_MS = 350;
const SETTLE_MS = 160;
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

// send(copy): to main. beforeTake: lets go of whatever holds output back, and
// gives the comments that wait, which go along (terminal-comments.js).
// accept(comments): has them again, once the text is laid out as it was.
// front: what stands in front of the terminal, which goes along too, and is back
// at once (session-front.js). It goes and comes while the panel has the grid: the
// strip that starts a CLI has rows of the window's, and a change of height on
// the way would have the CLI print its screen once more.
// onChange(taken): the page shows whose the terminal is. refit: the grid may
// be its container's again. box: the container's size, as a string. again():
// has the terminal taken anew, for a new copy.
function createPanelHold({ terminal, send, beforeTake, accept = () => {}, front = null, onChange, refit, box, again }) {
  const serializer = new SerializeAddon();
  terminal.loadAddon(serializer);

  // One rule for every way this page has of sizing the grid (the window, the
  // launcher strip, a view beside a document): while a panel has it, none do.
  const resize = terminal.resize.bind(terminal);
  let taken = null; // { id, cols, home, parsed, copied, timer }
  let lent = null; // the comments that went along, until they are back
  let stood = null; // and what stood in front
  let repaint = null; // the CLI's answer to a change of width, while it is awaited
  let tail = '';
  terminal.resize = (cols, rows) => { if (!taken) resize(cols, rows); };

  // Changes the grid by `change`, and calls `done` once the CLI has printed its
  // screen again for it and the old copy of that is gone, or without that when
  // it takes too long: `late` is then called if it comes to that.
  function regrid(change, done, late) {
    const { cols } = terminal;
    // While an old copy is still looked for, what was there before that one
    // came is what counts.
    const kept = repaint && repaint.before && !repaint.before.base.isDisposed ? repaint.before : null;
    const before = kept || remember(terminal);
    change();
    if (terminal.cols === cols) {
      if (before && before !== kept) before.base.dispose();
      if (repaint) repaint.serve(done, late); else done();
      return;
    }
    if (repaint) repaint.end(kept);
    const began = Date.now();
    let heard = false; // any output since the change
    let news = false; // and since the last look
    let found = 0; // when the last find was
    let out = []; // what was taken out since the screen was last printed from its first row
    let gone = 0; // how much is, of all prints
    let given = 0; // and how many the panel's copy is without
    let waiting = true; // done is still to be called
    const much = (drops) => drops.reduce((sum, { lines, cut }) => sum + lines.length + (cut ? 1 : 0), 0);
    let homed = false; // it has gone to the screen's first row, to print it again
    let mark = null; // the row it prints from: the screen's first
    const markScreen = () => {
      if (mark) mark.dispose();
      mark = terminal.registerMarker(-terminal.buffer.active.cursorY);
    };
    const look = () => {
      news = false;
      if (!mark || mark.isDisposed) return false;
      try {
        const drop = dropStale(terminal, mark.line, before, homed);
        if (!drop) return false;
        out = [drop, ...out];
        gone += much([drop]);
      } catch { return false; }
      terminal.scrollToBottom();
      terminal.refresh(0, terminal.rows - 1);
      return true;
    };
    const tick = () => {
      const now = Date.now();
      const took = now - began;
      if (news && look()) found = now;
      const settled = found && now - found >= SETTLE_MS;
      if (waiting && (settled || took >= DONE_MS || (!heard && took >= START_MS))) {
        waiting = false;
        given = gone;
        done();
      } else if (!waiting && gone !== given) {
        given = gone;
        late();
      }
      if (took >= LATE_MS) mine.end();
    };
    const mine = {
      before,
      // Another asks for the width it has already: the search is for that one.
      serve(nextDone, nextLate) {
        done = nextDone;
        late = nextLate;
        if (!waiting) done();
      },
      heard() { heard = true; news = true; },
      // It has gone to the screen's first row, to print from there. What it
      // printed before that, still for the old width, has moved the screen on.
      // It may print from a later row than the time before, over the only copy
      // of what was taken out for that one: those rows are put back first.
      home() {
        const { baseY } = terminal.buffer.active;
        const rows = out.reduce((sum, { lines }) => sum + lines.length, 0);
        if (out.length && mark && !mark.isDisposed && mark.line + rows > baseY) {
          try { putBack(terminal, mark.line, out, before); gone -= much(out); } catch { /* xterm's own shape has changed */ }
        }
        out = []; // or their copy has left the screen, and is safe
        homed = true;
        markScreen();
      },
      end(keep) {
        clearInterval(timer);
        if (repaint === mine) repaint = null;
        if (mark) mark.dispose();
        mark = null;
        if (before && before !== keep) before.base.dispose();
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
      comments: lent,
      front: stood,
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
      if (!taken) lent = [...(lent || []), ...(beforeTake() || [])];
      const home = taken ? taken.home : { cols: terminal.cols, rows: terminal.rows, box: box() };
      if (taken) clearTimeout(taken.timer);
      const first = !taken;
      taken = { id, cols, home, parsed: 0, copied: false, timer: null };
      if (first && front) stood = front.give();
      if (first) onChange(true);
      terminal.write('', () => { // after all that is on its way in
        if (!taken || taken.id !== id) return;
        regrid(() => resize(cols, home.rows), () => copyWhenWhole(id), () => { if (taken && taken.id === id) again(); });
      });
    },
    // comments and what stands in front: what the panel had last, or null where it
    // never got them. picker: what a picker shows now, if one is open.
    returned({ comments = null, front: stands = null, picker = null } = {}) {
      if (!taken) return;
      if (comments) lent = comments;
      if (front) front.accept(stands || stood, picker);
      stood = null;
      const { home, timer } = taken;
      clearTimeout(timer);
      taken = null;
      terminal.write('', () => {
        if (taken) return; // and taken again
        // In a box the size it was, the grid is the one it had (settle, in
        // terminal-dock.js, says why a fit alone is not the same).
        regrid(() => { if (box() === home.box) resize(home.cols, home.rows); else refit(); }, () => {
          if (taken) return; // the comments go along again
          refit();
          const list = lent;
          lent = null;
          accept(list);
        }, () => {});
      });
      onChange(false);
    },
  };
}

module.exports = { createPanelHold, endsMidSequence };
