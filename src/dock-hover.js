// macOS: while the pointer is on a session's tile in the Dock, the tile has the user's
// words on it in place of their first letters; the rest of the time it is the clean
// tile. The letters fade over into the words and back. A window without a CLI has its
// folder's name there, as the tiles of several are the same otherwise.
//
// Nothing tells an app that the pointer is on its tile, but any app may ask where the
// pointer is, and the Dock whose tile is there (dock-tiles.js). Where the Dock cannot be
// asked, all of it counts, for every session.
//
// Where the Dock stays in view, a display's work area leaves its place out. Where
// it hides, as in a full-screen space, it comes when the pointer meets the edge it
// is at, and which edge that is no one says: meeting any of the three counts. A
// wrong guess is not seen, as the Dock is out of sight then.

const SIDES = ['bottom', 'left', 'right'];
const HIDDEN_LEAVES_PT = 10; // a hidden Dock can leave a few points of its edge out too
const EDGE_PT = 1.5;
const HIDDEN_DEPTH = 0.2;    // how far a Dock that slid in reaches at most, as a share of the display
const TILE_FROM_EDGE_PT = 14; // the pointer at the edge itself is on the tile above it, which starts a little in
const FADE_STEPS = 5;
const FADE_STEP_MS = 30;
const LOOK_MS = 80;
const STILL_LOOK_MS = 240;   // while the pointer rests elsewhere
const LINGER_MS = 250;       // away for this long before the words go, or passing the edge flickers

function fromEdge(point, { x, y, width, height }, side) {
  if (side === 'left') return point.x - x;
  if (side === 'right') return x + width - point.x;
  return y + height - point.y;
}

// The Dock's place on a display that keeps it in view: { side, depth }, or null.
function dockPlace({ bounds, workArea }) {
  const corner = { x: workArea.x, y: workArea.y };
  const far = { x: workArea.x + workArea.width, y: workArea.y + workArea.height };
  const depths = { bottom: fromEdge(far, bounds, 'bottom'), left: fromEdge(corner, bounds, 'left'), right: fromEdge(far, bounds, 'right') };
  const side = SIDES.reduce((most, one) => (depths[one] > depths[most] ? one : most));
  return depths[side] > HIDDEN_LEAVES_PT ? { side, depth: depths[side] } : null;
}

const isOn = (point, { x, y, width, height }) => point.x >= x && point.x <= x + width && point.y >= y && point.y <= y + height;

// The side the pointer is over the Dock at, or null. was: what this said the last time.
function overDock(point, displays, was = null) {
  const on = displays.find((one) => isOn(point, one.bounds));
  if (!on) return null;
  const kept = displays.find(dockPlace);
  if (kept) {
    const { side, depth } = dockPlace(kept);
    return kept === on && fromEdge(point, on.bounds, side) <= depth ? side : null;
  }
  const reach = (side) => HIDDEN_DEPTH * (side === 'bottom' ? on.bounds.height : on.bounds.width);
  if (was && fromEdge(point, on.bounds, was) <= reach(was)) return was;
  return SIDES.find((side) => fromEdge(point, on.bounds, side) <= EDGE_PT) || null;
}

// A point of the Dock, moved in from the edge as far as the tiles are.
function atTile(point, displays, side) {
  const { bounds } = displays.find((one) => isOn(point, one.bounds));
  const inward = Math.max(0, TILE_FROM_EDGE_PT - fromEdge(point, bounds, side));
  if (side === 'bottom') return { x: point.x, y: point.y - inward };
  return { x: point.x + (side === 'left' ? inward : -inward), y: point.y };
}

// look: { point, displays } as Electron's screen has them, or null while the tile is out
// of the Dock. isMine(point): whether this process's tile is there, null where that cannot
// be told. set(image, fading): puts an image on the tile, fading where it is one of a few
// in a row. between(a, b, n): the n images on the way.
function createDockHover({ look, isMine, set, between }) {
  let tile = null; // { clean, words, way }
  let at = 0;      // 0 is the clean tile, FADE_STEPS the words
  let side = null;
  let over = false;
  let lastOver = 0;
  let last = null;
  let looking = null;
  let fading = null;

  const image = () => {
    if (at === 0) return tile.clean;
    if (at === FADE_STEPS) return tile.words;
    tile.way = tile.way || between(tile.clean, tile.words, FADE_STEPS - 1);
    return tile.way[at - 1];
  };

  function fade() {
    if (fading) return;
    const step = () => {
      const to = over ? FADE_STEPS : 0;
      if (at === to) { fading = null; return; }
      at += Math.sign(to - at);
      set(image(), true);
      fading = setTimeout(step, FADE_STEP_MS);
    };
    step();
  }

  function tick() {
    const seen = look();
    let soon = false;
    if (seen) {
      const moved = !last || last.x !== seen.point.x || last.y !== seen.point.y;
      last = seen.point;
      side = overDock(seen.point, seen.displays, side);
      const on = !!side && isMine(atTile(seen.point, seen.displays, side)) !== false;
      if (on) lastOver = Date.now();
      const now = on || (over && Date.now() - lastOver < LINGER_MS);
      if (now !== over) { over = now; fade(); }
      soon = moved || over;
    }
    looking = setTimeout(tick, soon ? LOOK_MS : STILL_LOOK_MS);
  }

  function stop() {
    clearTimeout(looking);
    clearTimeout(fading);
    looking = fading = side = null;
    over = false;
    at = 0;
  }

  return {
    // words: the tile with the user's words, left out where they have none on it yet.
    show(clean, words = null) {
      tile = { clean, words, way: null };
      if (!words) stop();
      set(image());
      if (words && !looking) tick();
    },
    // A window that was hidden comes back with a new tile.
    redraw() { if (tile) set(image()); },
    // Where in the Dock the pointer is now, or null: a tile that is clicked is there.
    pointed() {
      const seen = look();
      const at = seen && overDock(seen.point, seen.displays, side);
      return at ? atTile(seen.point, seen.displays, at) : null;
    },
    stop,
  };
}

module.exports = { createDockHover, overDock, atTile, FADE_STEPS };
