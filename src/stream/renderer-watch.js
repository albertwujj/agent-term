// Renderer-side buffer watcher.
//
// Polls the xterm buffer at a low cadence (default 500ms) and pushes what is new
// to main, for the hub. Rows go by their number (row-numbers.js):
//
//   { gen, oldest, first, base, rows, cols, alt? }
//
// rows are those from number `first` to the end of the screen, without the blank
// ones at the end. The screen begins at `base`; the rows before it can no longer
// change. `oldest` is the first row the terminal still has.
//
//   · Normal buffer: from the previous poll's screen top down. A fast burst can
//     scroll many screens between two polls, and a row can change until it is off
//     the screen, so everything that was on it then is sent again. The first push
//     of a generation has a page of what is above the screen too.
//   · Alternate buffer (alt): the screen as it is. A full-screen TUI repaints in
//     place and keeps no scrollback, so there is nothing else to send. Its numbers
//     are those of the normal buffer beneath.
//
// What a push did not carry (output from before the run began, a push that was
// lost, more than MAX_ROWS at once) the hub asks for when a viewer comes to it:
// answer().
//
// Each push also carries a `substantial` classification for the host's "agent
// active" clock (job-watch's idle gate): a scroll (real lines entered the
// scrollback) or a screen change with enough new text rows is substantial; a
// near-duplicate repaint — spinner frame, token counter, a status line clearing
// when a task finishes — is churn and must not read as the agent working (see
// isSubstantialChange in encoder.js). Buffer flips are substantial by definition:
// main treats streamBufferFlip that way without a flag.
//
// Text-only change detection is intentional — style-only changes are rare in
// practice and not worth the per-frame deep compare. They get picked up on the
// next text change, or when the row leaves the screen.

const { encodeRange, encodeViewport, rowsTextEqual, isSubstantialChange } = require('./encoder');
const { createRowNumbers } = require('./row-numbers');

const POLL_MS = 500;
const MAX_ROWS = 1000; // in one push or answer
const PAGE_ROWS = 500; // above the screen, with a generation's first push

function start(terminal, opts) {
  if (!terminal || !terminal.buffer) return { stop() {}, renumber() {}, answer() {} };
  const pollMs = (opts && opts.pollMs) || POLL_MS;

  const numbers = createRowNumbers(terminal);
  let now = null;
  let lastType = terminal.buffer.active.type;
  let lastBase = 0; // the number of the screen's first row, at the previous poll
  let lastScreen = null; // what was last pushed of the screen

  // What the normal buffer has since the previous poll, or null where that is
  // nothing.
  function readNormal({ gen, gone, begun }) {
    const buffer = terminal.buffer.normal;
    const { baseY } = buffer;
    const base = gone + baseY;
    const end = Math.min(buffer.length, baseY + terminal.rows);
    const since = begun ? baseY - PAGE_ROWS : Math.min(lastBase - gone, baseY);
    const from = Math.max(0, since, end - MAX_ROWS);
    const rows = encodeRange(buffer, from, end, terminal.cols);
    const screen = rows.slice(baseY - from);
    const isNews = begun || base !== lastBase || !rowsTextEqual(screen, lastScreen);
    const substantial = (!begun && base > lastBase) || lastScreen === null
      || isSubstantialChange(lastScreen, screen, terminal.rows);
    lastBase = base;
    lastScreen = screen;
    return isNews ? { gen, oldest: gone, first: gone + from, base, rows, cols: terminal.cols, substantial } : null;
  }

  function readAlternate({ gen, gone, begun }) {
    const base = gone + terminal.buffer.normal.baseY;
    const rows = encodeViewport(terminal.buffer.alternate, terminal.rows, terminal.cols);
    if (!begun && rowsTextEqual(rows, lastScreen)) return null;
    const substantial = lastScreen === null || isSubstantialChange(lastScreen, rows, terminal.rows);
    lastScreen = rows;
    return { gen, oldest: gone, first: base, base, rows, cols: terminal.cols, alt: true, substantial };
  }

  function tick() {
    try {
      const { type } = terminal.buffer.active;
      now = numbers.read();
      if (type === lastType) {
        const push = type === 'normal' ? readNormal(now) : readAlternate(now);
        if (push) window.pty.streamBufferUpdate(push);
        return;
      }
      // What was printed since the previous poll goes first: the full-screen
      // program covers it.
      const before = type === 'alternate' ? readNormal(now) : null;
      lastType = type;
      lastScreen = null;
      const after = type === 'normal' ? readNormal(now) : readAlternate({ ...now, begun: false });
      window.pty.streamBufferFlip({ pushes: [before, after].filter(Boolean) });
    } catch {}
  }

  const timer = setInterval(tick, pollMs);
  return {
    stop() { clearInterval(timer); numbers.dispose(); },
    // Rows of the scrollback were taken out or put back, or the hub lacks some of
    // what was pushed: the next push begins a generation.
    renumber: numbers.renumber,
    // The rows with these numbers, for the hub. None, where a new generation has
    // begun: its first push tells the hub so.
    answer({ gen, from, to }) {
      tick();
      if (!now || now.gen !== gen) return;
      const buffer = terminal.buffer.normal;
      const end = Math.min(to, now.gone + buffer.baseY);
      const first = Math.max(from, now.gone, end - MAX_ROWS);
      if (first >= end) return;
      const rows = encodeRange(buffer, first - now.gone, end - now.gone, terminal.cols);
      window.pty.streamRows({ gen, first, end, rows });
    },
  };
}

module.exports = { start };
