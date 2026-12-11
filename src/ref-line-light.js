// Where the terminal is lit from, beside a document or a review: the first
// row the agent has printed a thread's reference alone on (thread-ref.js,
// threadRefLine) since the reader was last in the page. What it says under
// it is for the reader to read now (contract.md, Thread or terminal), so the
// dock shows the rows after it at full contrast and leaves the rest faint
// (terminal-dock.js, light). The reference itself carries nothing to read
// and stays faint with what came before it.
//
// The rows are the window's watch's (ref-line-watch.js), which reads them as
// the terminal writes them and holds each under a marker that follows its
// row and goes when the row is cleared away or drawn again with something
// else.
//
// What was there before the reader went back to the page lights nothing
// again: `clear` puts a floor at the cursor's row, and only rows from there
// on count. The first floor is where the terminal is when this starts.

function createRefLineLight({ terminal, watch, onChange } = {}) {
  let floor = null; // marker: rows above it light nothing
  let lit = null; // the marker the light starts after, as last told

  const alive = (marker) => !!marker && !marker.isDisposed && marker.line >= 0;

  function setFloor() {
    if (floor) { try { floor.dispose(); } catch {} }
    try { floor = terminal.registerMarker(0); } catch { floor = null; }
  }

  function tell() {
    const top = alive(floor) ? floor.line : 0;
    let first = null;
    for (const m of watch.markers()) {
      if (m.line >= top && (!first || m.line < first.line)) first = m;
    }
    if (first === lit) return;
    lit = first;
    if (typeof onChange === 'function') { try { onChange(lit); } catch {} }
  }

  // The reader is back in the page: what was lit goes faint, and nothing
  // already written lights again.
  function clear() {
    setFloor();
    tell();
  }

  setFloor();
  const unwatch = watch.onChange(tell);

  return {
    clear,
    scanNow() { watch.scanNow(); tell(); },
    // The marker on the row the light starts after, or null.
    from: () => (alive(lit) ? lit : null),
    dispose() {
      unwatch();
      if (floor) { try { floor.dispose(); } catch {} }
    },
  };
}

module.exports = { createRefLineLight };
