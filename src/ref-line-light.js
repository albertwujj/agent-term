// Where the terminal is lit from, beside a document or a review: the first
// row the agent has printed a thread's reference alone on (thread-ref.js,
// threadRefLine) since the reader was last in the page. What it says under
// it is for the reader to read now (contract.md, Thread or terminal), so the
// dock shows the rows after it at full contrast and leaves the rest faint
// (terminal-dock.js, light). The reference itself carries nothing to read
// and stays faint with what came before it.
//
// The rows are watched as the terminal writes them: rows the cursor has left,
// and the screen above it again, since a CLI draws its live area over and
// over (Claude Code's spinner and prompt) and a row read once may be drawn
// again with something else. A reference is held by a marker on its row,
// which follows the row as the output scrolls and goes when the row is
// cleared away. A row that no longer holds a reference lets its marker go.
//
// What was there before the reader went back to the page is not looked at
// again: `clear` puts a floor at the cursor's row, and only rows written from
// there on count. The first floor is where the terminal is when this starts, so
// output from before the window opened lights nothing.

const { threadRefLine } = require('./thread-ref');

const SCAN_MS = 120;

function createRefLineLight({ terminal, onChange } = {}) {
  let floor = null; // marker: rows above it are not looked at
  let reached = null; // marker: where the cursor was at the last look
  let candidates = []; // markers on rows holding a reference alone
  let lit = null; // the marker the light starts after, as last told
  let timer = 0;

  const cursorRow = () => {
    const buffer = terminal.buffer.active;
    return buffer.baseY + buffer.cursorY;
  };
  const markAt = (row) => {
    try { return terminal.registerMarker(row - cursorRow()); } catch { return null; }
  };
  const alive = (marker) => !!marker && !marker.isDisposed && marker.line >= 0;

  function setFloor() {
    if (floor) { try { floor.dispose(); } catch {} }
    floor = markAt(cursorRow());
  }

  function tell() {
    const first = candidates.reduce((best, m) => (!best || m.line < best.line ? m : best), null);
    if (first === lit) return;
    lit = first;
    if (typeof onChange === 'function') { try { onChange(lit); } catch {} }
  }

  function scan() {
    timer = 0;
    const buffer = terminal.buffer.active;
    if (!buffer || buffer.type === 'alternate') return;
    candidates = candidates.filter((m) => {
      if (alive(m)) return true;
      try { m.dispose(); } catch {}
      return false;
    });
    const cursor = cursorRow();
    // The screen above the cursor, and everything since the last look,
    // which a long write may have taken past the screen.
    const since = alive(reached) ? reached.line : (alive(floor) ? floor.line : cursor);
    const from = Math.max(alive(floor) ? floor.line : 0, Math.min(since, cursor - terminal.rows));
    for (let row = from; row < cursor; row += 1) {
      const line = buffer.getLine(row);
      const isRef = !!line && threadRefLine(line.translateToString(true)) != null;
      const held = candidates.find((m) => m.line === row);
      if (isRef && !held) {
        const marker = markAt(row);
        if (marker) candidates.push(marker);
      } else if (!isRef && held) {
        try { held.dispose(); } catch {}
        candidates = candidates.filter((m) => m !== held);
      }
    }
    if (reached) { try { reached.dispose(); } catch {} }
    reached = markAt(cursor);
    tell();
  }

  function schedule() {
    if (!timer) timer = setTimeout(scan, SCAN_MS);
  }

  // The reader is back in the page: what was lit goes faint, and nothing
  // already written lights again.
  function clear() {
    if (timer) { clearTimeout(timer); timer = 0; }
    for (const m of candidates) { try { m.dispose(); } catch {} }
    candidates = [];
    setFloor();
    tell();
  }

  setFloor();
  const subscription = typeof terminal.onWriteParsed === 'function' ? terminal.onWriteParsed(schedule) : null;

  return {
    clear,
    scanNow: scan,
    // The marker on the row the light starts after, or null.
    from: () => (alive(lit) ? lit : null),
    dispose() {
      if (timer) clearTimeout(timer);
      if (subscription && subscription.dispose) subscription.dispose();
      for (const m of candidates) { try { m.dispose(); } catch {} }
      if (floor) { try { floor.dispose(); } catch {} }
      if (reached) { try { reached.dispose(); } catch {} }
    },
  };
}

module.exports = { createRefLineLight };
