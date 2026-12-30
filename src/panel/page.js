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
// screen again (regrid.js), each way, and before the panel gets its copy.

const { SerializeAddon } = require('@xterm/addon-serialize');
const { widthsIn } = require('../printed-widths');
const { linksIn } = require('./links');

// What a panel gets of the scrollback. The rest is here when it comes back.
const SCROLLBACK = 5000;
// Output that stops inside an escape sequence is waited on this long.
const WHOLE_MS = 400;
const TAIL_CHARS = 4096;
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
// onChange(taken, quiet): the page shows whose the terminal is. refit: the grid may
// be its container's again. box: the container's size, as a string. again():
// has the terminal taken anew, for a new copy.
function createPanelHold({ terminal, regrid, send, beforeTake, accept = () => {}, front = null, onChange, refit, box, again }) {
  const serializer = new SerializeAddon();
  terminal.loadAddon(serializer);

  // One rule for every way this page has of sizing the grid (the window, the
  // launcher strip, a view beside a document): while a panel has it, none do.
  const resize = terminal.resize.bind(terminal);
  let taken = null; // { id, cols, home, parsed, copied, timer }
  let lent = null; // the comments that went along, until they are back
  let stood = null; // and what stood in front
  let tail = '';
  terminal.resize = (cols, rows) => { if (!taken) resize(cols, rows); };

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
      widths: widthsIn(terminal, SCROLLBACK),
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
        regrid.heard();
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
        regrid.change(() => resize(cols, home.rows), () => copyWhenWhole(id), () => { if (taken && taken.id === id) again(); });
      });
    },
    // comments and what stands in front: what the panel had last, or null where it
    // never got them. picker: what a picker shows now, if one is open. quiet: it
    // comes back beside what the user is at, which keeps the keyboard.
    returned({ comments = null, front: stands = null, picker = null, quiet = false } = {}) {
      if (!taken) return;
      if (comments) lent = comments;
      if (front) front.accept(stands || stood, picker);
      stood = null;
      const { home, timer } = taken;
      clearTimeout(timer);
      taken = null;
      terminal.write('', () => {
        if (taken) return; // and taken again
        terminal.scrollToBottom(); // where it was last read in the panel, and not where it had been left here
        // In a box the size it was, the grid is the one it had (settle, in
        // terminal-dock.js, says why a fit alone is not the same).
        regrid.change(() => { if (box() === home.box) resize(home.cols, home.rows); else refit(); }, () => {
          if (taken) return; // the comments go along again
          refit();
          const list = lent;
          lent = null;
          accept(list);
        });
      });
      onChange(false, quiet);
    },
  };
}

module.exports = { createPanelHold, endsMidSequence };
