// The one place where the terminal's grid changes. A CLI that draws inline
// prints its screen again for a new width, and what the old width had of it in
// the scrollback is left there as a second copy (repaint.js). That copy is
// looked for here and taken out, whatever changed the width: the window, a view
// the terminal stands beside (terminal-dock.js), the Chrome panel (panel/page.js).
//
// The rows of a wider terminal are kept meanwhile, and are back where they were when it
// has that width again.

const { watchWidths, widthChanged } = require('./printed-widths');
const { dropStale, keepRows, markRow, mendRows, putBack, remember, restoreRows } = require('./repaint');

// A CLI answers a change of width within some 100 ms, and later on a machine
// that is busy. The old copy is looked for every LOOK_MS while output comes, once
// the print is whole: a part of it has little text, which may be like some other.
// Claude Code and ConPTY hide the cursor while they print and show it after, and
// Codex has each print marked as one (mode 2026). That end is waited for to
// DRAWN_MS, or until nothing came for PAUSE_MS: some hide the cursor for good.
// Without such a mark a print is whole when nothing came for QUIET_MS, or WHOLE_MS
// after it began where the CLI goes on printing. A panel waits for that START_MS
// where no output comes at all, and DONE_MS at most. Each time the screen is
// printed again leaves one old copy at most, so a find ends the search until the
// next: what comes after it may well say something again that was said above. That
// next one is waited for to LATE_MS, and a panel is given a new copy if it changes
// what it has: on Windows ConPTY prints the screen again too, before the CLI does
// and from another row. SETTLE_MS is for the second one; both may be there at the
// first look, which then goes on to the copy above.
const LOOK_MS = 80;
const QUIET_MS = 50;
const WHOLE_MS = 160;
const PAUSE_MS = 120;
const DRAWN_MS = 400;
const START_MS = 350;
const SETTLE_MS = 160;
const DONE_MS = 700;
const LATE_MS = 3000;
const MOST_KEPT = 3; // widths that rows are kept of

// moving(done): rows are about to be taken out or put back, and have been. What
// is kept by a row's marker goes with a row that does. rowsMoved(): what is kept
// by a row's number is wrong. conpty: as for watchWidths.
function createRegrid({ terminal, conpty = false, moving = () => {}, rowsMoved = () => {} }) {
  const resize = terminal.resize.bind(terminal);
  watchWidths(terminal, { conpty });
  let changing = false;
  let repaint = null; // the CLI's answer to a change of width, while it is awaited
  const wider = new Map(); // the rows of each wider terminal there was (keepRows), by its width
  terminal.resize = (cols, rows) => {
    if (changing || cols === terminal.cols) resize(cols, rows); // what a taller screen leaves is not looked for
    else change(() => resize(cols, rows));
  };
  const isAtEnd = () => terminal.buffer.active.viewportY === terminal.buffer.active.baseY;
  const moved = () => {
    terminal.refresh(0, terminal.rows - 1);
    moving(true);
    rowsMoved();
  };

  // Rows go, or come back, at the row that `change` gives: a mark that went with
  // them is made again there.
  function keepingMarks(change) {
    const marks = [...wider.values()].filter(({ base }) => !base.isDisposed).map((rows) => ({ rows, line: rows.base.line }));
    const at = change();
    if (at === null) return;
    for (const { rows, line } of marks) {
      if (!rows.base.isDisposed && line !== at) continue;
      rows.base.dispose();
      rows.base = markRow(terminal, at) || rows.base;
    }
  }
  function forget(isIt) {
    for (const [cols, { base }] of [...wider]) if (isIt(cols)) { base.dispose(); wider.delete(cols); }
  }
  // The width was `cols`, with `rows`. Has those of the width there is now back, and
  // gives what restoreRows does.
  function keepOrRestore(cols, rows) {
    if (terminal.cols < cols) {
      forget((one) => one <= cols);
      if (rows) wider.set(cols, rows);
      forget((one) => wider.size > MOST_KEPT && one === Math.min(...wider.keys()));
      return null;
    }
    if (rows) rows.base.dispose();
    const kept = wider.get(terminal.cols);
    let back = null;
    if (kept) {
      try { back = restoreRows(terminal, kept, () => moving(false)); } catch { /* xterm's own shape has changed */ }
      if (back && back.at !== null) moved();
    }
    forget((one) => one <= terminal.cols);
    return back;
  }

  // Changes the grid by `apply`, and calls `done` once the CLI has printed its
  // screen again for it and the old copy of that is gone, or without that when
  // it takes too long: `late` is then called if it comes to that. A change that
  // comes in the way of one still waited for is waited for in its place.
  function change(apply, next = () => {}, late = () => {}) {
    const { cols } = terminal;
    let done = next;
    if (repaint) repaint.lookAgain(); // what it printed is about to be laid out anew
    // While an old copy is still looked for, what was there before that one
    // came is what counts. Once it is out, what is there now does.
    const kept = repaint && !repaint.isClean() && repaint.before && !repaint.before.base.isDisposed ? repaint.before : null;
    let before = kept || remember(terminal);
    const rows = keepRows(terminal);
    changing = true;
    try { apply(); } finally { changing = false; }
    if (terminal.cols === cols) {
      if (rows) rows.base.dispose();
      if (before && before !== kept) before.base.dispose();
      if (repaint) repaint.serve(done, late); else done();
      return;
    }
    widthChanged(terminal, cols);
    if (repaint) {
      const owed = repaint.owed();
      if (owed) done = () => { owed(); next(); };
      repaint.end(kept);
    }
    const back = keepOrRestore(cols, rows);
    const isMoved = !!back && back.at !== null;
    if (isMoved && !kept) {
      if (before) before.base.dispose();
      before = remember(terminal);
    } else if (isMoved && before.base.isDisposed) before.base = markRow(terminal, back.at) || before.base;
    let isBack = !!back; // and whole, once the CLI has printed below them
    const began = Date.now();
    let heard = false; // any output since the change
    let heardAt = began; // the last of it
    let printAt = began; // when the screen began to be printed
    let drawing = false; // it says it is at it
    let drawn = false; // and that it is done, since
    let news = false; // and since the last look
    let found = 0; // when the last find was
    let out = []; // what was taken out since the screen was last printed from its first row
    let gone = 0; // how much is, of all prints
    let given = 0; // and how many the panel's copy is without
    let waiting = true; // done is still to be called
    const much = (drops) => drops.reduce((sum, { lines, cut }) => sum + lines.length + (cut ? 1 : 0), 0);
    let prints = 1; // of the screen whose old copy is not out: each leaves one at most
    let homed = false; // it has gone to the screen's first row, to print it again
    let mark = null; // the row it prints from: the screen's first
    const markScreen = () => {
      if (mark) mark.dispose();
      mark = terminal.registerMarker(-terminal.buffer.active.cursorY);
    };
    const hasText = () => {
      const { active } = terminal.buffer;
      for (let y = active.baseY; y < active.length; y += 1) if (active.getLine(y).translateToString(true)) return true;
      return false;
    };
    const look = () => {
      if (!mark || mark.isDisposed) return false;
      try {
        const atEnd = isAtEnd();
        let drop = null;
        keepingMarks(() => {
          drop = dropStale(terminal, mark.line, before, homed, () => moving(false));
          return drop && drop.from;
        });
        if (!drop) return false;
        if (atEnd) terminal.scrollToBottom();
        out = [drop, ...out];
        gone += much([drop]);
      } catch { return false; }
      moved();
      return true;
    };
    const isWhole = (now) => {
      const [quiet, long] = drawing ? [PAUSE_MS, DRAWN_MS] : [QUIET_MS, WHOLE_MS];
      return drawn || now - heardAt >= quiet || now - printAt >= long;
    };
    const search = (now) => {
      news = false;
      if (isBack && homed && mark && !mark.isDisposed) {
        const atEnd = isAtEnd();
        let isMended = false;
        try { isMended = mendRows(terminal, mark.line, back, () => moving(false)); } catch { /* xterm's own shape has changed */ }
        if (isMended) {
          isBack = false;
          if (atEnd) terminal.scrollToBottom();
          moved();
        }
      }
      const were = prints;
      while (prints && look()) prints -= 1;
      if (prints < were) { found = now; prints = 0; }
    };
    const tick = () => {
      const now = Date.now();
      const took = now - began;
      if (news && isWhole(now)) search(now);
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
      isClean: () => !prints,
      heard() { heard = true; news = true; heardAt = Date.now(); },
      lookAgain() { if (news && (drawn || Date.now() - printAt >= LOOK_MS)) search(Date.now()); },
      print(isDone) { drawing = !isDone; drawn = isDone; },
      // It has gone to the screen's first row, to print from there. What it
      // printed before that, still for the old width, has moved the screen on.
      // It may print from a later row than the time before, over the only copy
      // of what was taken out for that one: those rows are put back first.
      home() {
        const { baseY } = terminal.buffer.active;
        const rows = out.reduce((sum, { lines }) => sum + lines.length, 0);
        if (out.length && mark && !mark.isDisposed && mark.line + rows > baseY) {
          moving(false);
          const at = mark.line;
          try { keepingMarks(() => { putBack(terminal, at, out, before); return at; }); gone -= much(out); } catch { /* xterm's own shape has changed */ }
          moved();
        }
        out = []; // or their copy has left the screen, and is safe
        if (!prints || (homed && hasText())) prints += 1; // else it goes there again, having cleared it
        homed = true;
        printAt = Date.now();
        drawn = false;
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

  for (const isSet of [true, false]) {
    terminal.parser.registerCsiHandler({ prefix: '?', final: isSet ? 'h' : 'l' }, (params) => {
      if (repaint && params.includes(25)) repaint.print(isSet); // the cursor is shown
      if (repaint && params.includes(2026)) repaint.print(!isSet); // the screen is held back
      return false;
    });
  }

  // heard: output has been read.
  return { change, heard: () => { if (repaint) repaint.heard(); } };
}

module.exports = { createRegrid };
