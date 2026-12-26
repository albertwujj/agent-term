// The one place where the terminal's grid changes. A CLI that draws inline
// prints its screen again for a new width, and what the old width had of it in
// the scrollback is left there as a second copy (repaint.js). That copy is
// looked for here and taken out, whatever changed the width: the window, a view
// the terminal stands beside (terminal-dock.js), the Chrome panel (panel/page.js).

const { dropStale, putBack, remember } = require('./repaint');

// A CLI answers a change of width within some 100 ms, and later on a machine
// that is busy. The old copy is looked for every LOOK_MS while output comes. A
// panel waits for that START_MS where no output comes at all, and DONE_MS at
// most. Each time the screen is printed again leaves one old copy at most, so a
// find ends the search until the next: what comes after it may well say something
// again that was said above. That next one is waited for to LATE_MS, and a panel
// is given a new copy if it changes what it has: on Windows ConPTY prints the
// screen again too, before the CLI does and from another row. SETTLE_MS is for the
// second one.
const LOOK_MS = 80;
const START_MS = 350;
const SETTLE_MS = 160;
const DONE_MS = 700;
const LATE_MS = 3000;

// moving(done): rows are about to be taken out or put back, and have been. What
// is kept by a row's marker goes with a row that does. rowsMoved(): what is kept
// by a row's number is wrong.
function createRegrid({ terminal, moving = () => {}, rowsMoved = () => {} }) {
  const resize = terminal.resize.bind(terminal);
  let changing = false;
  let repaint = null; // the CLI's answer to a change of width, while it is awaited
  terminal.resize = (cols, rows) => {
    if (changing || cols === terminal.cols) resize(cols, rows); // a new height alone leaves none
    else change(() => resize(cols, rows));
  };
  const isAtEnd = () => terminal.buffer.active.viewportY === terminal.buffer.active.baseY;
  const moved = () => {
    terminal.refresh(0, terminal.rows - 1);
    moving(true);
    rowsMoved();
  };

  // Changes the grid by `apply`, and calls `done` once the CLI has printed its
  // screen again for it and the old copy of that is gone, or without that when
  // it takes too long: `late` is then called if it comes to that. A change that
  // comes in the way of one still waited for is waited for in its place.
  function change(apply, next = () => {}, late = () => {}) {
    const { cols } = terminal;
    let done = next;
    // While an old copy is still looked for, what was there before that one
    // came is what counts. Once it is out, what is there now does.
    const kept = repaint && !repaint.isClean() && repaint.before && !repaint.before.base.isDisposed ? repaint.before : null;
    const before = kept || remember(terminal);
    changing = true;
    try { apply(); } finally { changing = false; }
    if (terminal.cols === cols) {
      if (before && before !== kept) before.base.dispose();
      if (repaint) repaint.serve(done, late); else done();
      return;
    }
    if (repaint) {
      const owed = repaint.owed();
      if (owed) done = () => { owed(); next(); };
      repaint.end(kept);
    }
    const began = Date.now();
    let heard = false; // any output since the change
    let news = false; // and since the last look
    let found = 0; // when the last find was
    let out = []; // what was taken out since the screen was last printed from its first row
    let gone = 0; // how much is, of all prints
    let given = 0; // and how many the panel's copy is without
    let waiting = true; // done is still to be called
    const much = (drops) => drops.reduce((sum, { lines, cut }) => sum + lines.length + (cut ? 1 : 0), 0);
    let clean = false; // the old copy that print left is out
    let homed = false; // it has gone to the screen's first row, to print it again
    let mark = null; // the row it prints from: the screen's first
    const markScreen = () => {
      if (mark) mark.dispose();
      mark = terminal.registerMarker(-terminal.buffer.active.cursorY);
    };
    const look = () => {
      news = false;
      if (clean || !mark || mark.isDisposed) return false;
      try {
        const atEnd = isAtEnd();
        const drop = dropStale(terminal, mark.line, before, homed, () => moving(false));
        if (!drop) return false;
        clean = true;
        if (atEnd) terminal.scrollToBottom();
        out = [drop, ...out];
        gone += much([drop]);
      } catch { return false; }
      moved();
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
        const owed = mine.owed();
        late = nextLate;
        if (owed) done = () => { owed(); nextDone(); }; else nextDone();
      },
      owed: () => (waiting ? done : null),
      isClean: () => clean,
      heard() { heard = true; news = true; },
      // It has gone to the screen's first row, to print from there. What it
      // printed before that, still for the old width, has moved the screen on.
      // It may print from a later row than the time before, over the only copy
      // of what was taken out for that one: those rows are put back first.
      home() {
        const { baseY } = terminal.buffer.active;
        const rows = out.reduce((sum, { lines }) => sum + lines.length, 0);
        if (out.length && mark && !mark.isDisposed && mark.line + rows > baseY) {
          moving(false);
          try { putBack(terminal, mark.line, out, before); gone -= much(out); } catch { /* xterm's own shape has changed */ }
          moved();
        }
        out = []; // or their copy has left the screen, and is safe
        clean = false;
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

  // heard: output has been read.
  return { change, heard: () => { if (repaint) repaint.heard(); } };
}

module.exports = { createRegrid };
