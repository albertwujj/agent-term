// Tells a line the agent printed from one the CLI drew again, for lines that
// AgentTerm acts on by itself: a review link printed again (renderer.js), a page
// the agent changed (page-updates.js).
//
// A sighting is bytes in the stream; whether they are a new copy of the line or
// a redraw of one shows in the terminal buffer, which exists only once xterm has
// parsed them. So the survey waits: a beat after the last output (a screen
// repainting every frame coalesces into one survey), then queued behind the
// parser through an empty write, so a repaint whose erase and rewrite landed in
// separate PTY chunks is surveyed whole. Output that is held is not yet written;
// letting it go writes it and schedules the survey then.
//
// A survey matches each line's copies in the buffer against its markers. A copy
// on its marker's row is the same copy; a marker whose row is gone or holds the
// line no more is a copy lost; a copy on a row without a marker is new. More new
// than lost means the agent printed the line again: a repaint only moves copies
// (one lost, one new) or redraws them in place (neither), except one that
// answers a change of the grid's size.
//
// That one can add a copy. The CLI repaints its screen while the terminal
// re-wraps the rows above, and where the two disagree a stale copy of part of
// the screen is in the scrollback (terminal-dock.js; md-editing-design.md has
// the measurements), until it is found and taken out (regrid.js). The three columns and the Chrome panel change the width on
// the way in and out. So for REPAINT_MS from a change of size what is found is
// recorded and not told, with a survey of its own at the end of that. The CLI
// answers in about a tenth of it. The cost is a line printed in just that time,
// which goes untold.

const SETTLE_MS = 1000;
const REPAINT_MS = 1500;
// How far up the buffer a survey reads. A repaint redraws the screen and a new
// print lands at the cursor, so everything that moves is within a few screens
// of the bottom; a copy above that only ever leaves, by trimming, which
// disposes its marker. Reading the whole scrollback would stall the renderer
// for hundreds of milliseconds at its 100k-line cap.
const ROWS = 2000;

// find(start): the lines there are from row `start` on, as { key, row }, one for
// each copy. onPrinted(key, { first }): the agent printed it; `first` is that no
// survey had seen it. held(): whether output is held back.
function createSightings({ terminal, find, onPrinted, held = () => false }) {
  const known = new Map(); // a key to the markers of its copies
  let pending = false;
  let settling = null;
  let repainting = null; // runs while the CLI may be answering a change of size
  let untold = false; // the next survey only records

  function survey() {
    if (held()) return;
    const quietly = untold;
    if (!repainting) untold = false;
    if (!pending) return;
    const buffer = terminal.buffer.active;
    // Markers live on the normal buffer: a TUI on the alternate screen is
    // surveyed once the normal buffer is back (the next chunk reschedules).
    if (buffer.type === 'alternate') return;
    pending = false;
    const start = Math.max(0, buffer.length - ROWS);
    const found = new Map(); // a key to the row of each copy
    for (const { key, row } of find(start)) {
      if (!found.has(key)) found.set(key, []);
      found.get(key).push(row);
    }
    for (const key of new Set([...known.keys(), ...found.keys()])) {
      const first = !known.has(key);
      const rows = found.get(key) || [];
      const kept = [];
      let lost = 0;
      for (const marker of known.get(key) || []) {
        if (marker.isDisposed) { lost += 1; continue; }
        if (marker.line < start) { kept.push(marker); continue; }
        const at = rows.indexOf(marker.line);
        if (at !== -1) { rows.splice(at, 1); kept.push(marker); continue; }
        lost += 1;
        marker.dispose();
      }
      for (const row of rows) {
        const marker = terminal.registerMarker(row - buffer.baseY - buffer.cursorY);
        if (marker) kept.push(marker);
      }
      known.set(key, kept);
      if (!quietly && rows.length > lost) onPrinted(key, { first });
    }
  }
  const afterParsing = () => { try { terminal.write('', survey); } catch {} };

  return {
    // Output may hold one of the lines.
    sighted() { pending = true; },
    // To be called after each piece of output.
    wrote() {
      if (!pending || held()) return;
      clearTimeout(settling);
      settling = setTimeout(afterParsing, SETTLE_MS);
    },
    resized() {
      untold = true;
      clearTimeout(repainting);
      repainting = setTimeout(() => { repainting = null; afterParsing(); }, REPAINT_MS);
    },
  };
}

module.exports = { createSightings, REPAINT_MS, SETTLE_MS };
