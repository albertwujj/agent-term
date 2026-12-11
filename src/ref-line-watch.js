// The window's one watch on its terminal for a thread's reference alone on a
// row (thread-ref.js, threadRefLine): what an agent prints before what it
// says about that thread (contract.md, Thread or terminal). Two things read
// it. The terminal beside a view is lit from such a row (ref-line-light.js),
// and a thread's reply that leads to the terminal waits for its reference to
// be printed (agent-journal.js, passageToCome).
//
// The rows are watched as the terminal writes them: rows the cursor has left,
// and the screen above it again, since a CLI draws its live area over and
// over (Claude Code's spinner and prompt) and a row read once may be drawn
// again with something else. Rows from before the watch began are not read.
//
// It keeps the rows that hold a reference now, each under a marker, which
// follows its row as the output scrolls, with the thread's number and when
// the row was first read. From those it answers when a number's row last
// reached the terminal (arrivedAt). It is told nothing and counts nothing:
// the answer is read off the rows each time, so it does not depend on who
// asks first or how often a row is drawn.
//
// A row trimmed out of the scrollback was printed, and its time is kept. A
// row drawn again with something else was a line still being written (a
// reference read before the rest of its sentence came), and its time goes
// with it. Short of that, a number's time only moves forward.

const { threadRefLine } = require('./thread-ref');

const SCAN_MS = 120;

function createRefLineWatch({ terminal, now = Date.now } = {}) {
  let start = null; // marker: rows above it were there before the watch began
  let reached = null; // marker: where the cursor was at the last look
  let rows = []; // { marker, number, at }: rows holding a reference alone
  const trimmed = new Map(); // number → when a row since trimmed away had arrived
  const listeners = new Set();
  let timer = 0;

  const cursorRow = () => {
    const buffer = terminal.buffer.active;
    return buffer.baseY + buffer.cursorY;
  };
  const markAt = (row) => {
    try { return terminal.registerMarker(row - cursorRow()); } catch { return null; }
  };
  const alive = (marker) => !!marker && !marker.isDisposed && marker.line >= 0;

  function scan() {
    timer = 0;
    const buffer = terminal.buffer.active;
    if (!buffer || buffer.type === 'alternate') return;
    let changed = false;
    rows = rows.filter((r) => {
      if (alive(r.marker)) return true;
      trimmed.set(r.number, Math.max(trimmed.get(r.number) || 0, r.at));
      try { r.marker.dispose(); } catch {}
      changed = true;
      return false;
    });
    const cursor = cursorRow();
    const top = alive(start) ? start.line : 0;
    // The screen above the cursor, and everything since the last look,
    // which a long write may have taken past the screen.
    const since = alive(reached) ? reached.line : top;
    const from = Math.max(top, Math.min(since, cursor - terminal.rows));
    for (let row = from; row < cursor; row += 1) {
      const line = buffer.getLine(row);
      const number = line ? threadRefLine(line.translateToString(true)) : null;
      const held = rows.find((r) => r.marker.line === row);
      if (held && held.number === number) continue;
      if (held) {
        try { held.marker.dispose(); } catch {}
        rows = rows.filter((r) => r !== held);
        changed = true;
      }
      if (number == null) continue;
      const marker = markAt(row);
      if (!marker) continue;
      rows.push({ marker, number, at: now() });
      changed = true;
    }
    if (reached) { try { reached.dispose(); } catch {} }
    reached = markAt(cursor);
    if (changed) for (const fn of Array.from(listeners)) { try { fn(); } catch {} }
  }

  function schedule() {
    if (!timer) timer = setTimeout(scan, SCAN_MS);
  }

  start = markAt(cursorRow());
  const subscription = typeof terminal.onWriteParsed === 'function' ? terminal.onWriteParsed(schedule) : null;

  return {
    scanNow: scan,
    // The markers of the rows that hold a reference now.
    markers: () => rows.filter((r) => alive(r.marker)).map((r) => r.marker),
    // When this number's row last reached the terminal; 0 when none has.
    arrivedAt(number) {
      let at = trimmed.get(number) || 0;
      for (const r of rows) if (r.number === number && r.at > at) at = r.at;
      return at;
    },
    // The same for every number seen: { number: when }.
    arrivals() {
      const all = {};
      for (const [number, at] of trimmed) all[number] = at;
      for (const r of rows) if (!(all[r.number] >= r.at)) all[r.number] = r.at;
      return all;
    },
    // Told after a look that changed the rows; the return takes it back.
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    dispose() {
      if (timer) clearTimeout(timer);
      if (subscription && subscription.dispose) subscription.dispose();
      listeners.clear();
      for (const r of rows) { try { r.marker.dispose(); } catch {} }
      if (start) { try { start.dispose(); } catch {} }
      if (reached) { try { reached.dispose(); } catch {} }
    },
  };
}

module.exports = { createRefLineWatch };
