// Wheel events → page turns for the md viewer's spread, which never scrolls:
// every wheel gesture either turns a whole spread or does nothing.
//
// Two kinds of input arrive as the same DOM wheel events:
//   • Streams: a trackpad (or a Magic Mouse, a free-spinning or hi-res wheel)
//     sends an event every 8–16ms, then macOS keeps sending decaying
//     "momentum" events for a second or two after the fingers lift. Travel
//     adds up to TURN_PX for a turn; only rising or level deltas count (a
//     finger push raises them, momentum only decays), and a short cooldown
//     stops one push's rising edge from turning twice.
//   • Notches: a classic mouse wheel sends one event per notch. On macOS a
//     slow notch is a mere 4px (Chromium's 40px per tick times AppKit's
//     accelerated 0.1 tick), so travel alone would take ten notches; on
//     Windows a notch is 100px at the default 3 lines (33px at 1 line), and
//     a page per notch with "one screen at a time" (DOM_DELTA_PAGE).
//     One notch turns one spread.
// A notch is told from a stream by quiet: an event with no other wheel event
// within NOTCH_QUIET_MS before it starts a new push, and if none follows
// within NOTCH_QUIET_MS either, it was a notch on its own and turns (a big
// one, like a Windows notch, turns at once by travel). A stream's events are
// never that far apart, so a trackpad still needs its full travel. A lone
// movement under NOTCH_MIN_PX is a twitch (a resting finger), not a notch.

const STREAM_GAP_MS = 250; // a gap this long ends a gesture: its history goes
const NOTCH_QUIET_MS = 50; // quiet on both sides of a lone notch
const TURN_PX = 40;        // stream travel for one turn
const NOTCH_MIN_PX = 3;    // smallest lone movement that counts as a notch
const COOLDOWN_MS = 350;   // within one push, no second turn this soon

// A wheel event's vertical travel in CSS pixels, whatever unit it came in.
function wheelDeltaPx(event, lineHeight, pageHeight) {
  const dy = Number(event.deltaY) || 0;
  if (event.deltaMode === 1) return dy * lineHeight; // DOM_DELTA_LINE
  if (event.deltaMode === 2) return dy * pageHeight; // DOM_DELTA_PAGE
  return dy;
}

// turn(direction) is called with +1 (forward) or -1 (back). onWheel(deltaPx,
// now) takes each event's travel and a monotonic time in ms (the event's
// timeStamp). schedule/cancel are injectable for tests.
function createWheelTurns({ turn, schedule = setTimeout, cancel = clearTimeout }) {
  const recent = []; // |delta| of the last few events in this gesture
  let accum = 0;
  let lastAt = -Infinity;
  let cooldownUntil = -Infinity;
  let pendingNotch = null;

  function fire(direction, at) {
    accum = 0;
    cooldownUntil = at + COOLDOWN_MS;
    turn(direction);
  }

  function onWheel(delta, now) {
    if (!delta) return; // a purely horizontal event: no travel, no news
    // Another event: a pending notch was the start of a stream after all.
    if (pendingNotch !== null) { cancel(pendingNotch); pendingNotch = null; }
    const abs = Math.abs(delta);
    const gap = now - lastAt;
    lastAt = now;
    if (gap > STREAM_GAP_MS) { recent.length = 0; accum = 0; }
    const recentMax = recent.length ? Math.max(...recent) : 0;
    recent.push(abs);
    if (recent.length > 3) recent.shift();
    const decaying = abs < recentMax; // momentum only decays; a push rises
    // After quiet, a new push: the cooldown guarded the last one. Its travel
    // starts from zero, and only if it isn't decaying from that push (momentum
    // can resume after a pause); either way it may be a lone notch.
    if (gap >= NOTCH_QUIET_MS) {
      accum = 0;
      cooldownUntil = -Infinity;
      if (!decaying && travel(delta, now)) return;
      if (abs >= NOTCH_MIN_PX) {
        const direction = delta > 0 ? 1 : -1;
        pendingNotch = schedule(() => {
          pendingNotch = null;
          fire(direction, now + NOTCH_QUIET_MS);
        }, NOTCH_QUIET_MS);
      }
      return;
    }
    if (decaying) return;
    if (now < cooldownUntil) return;
    travel(delta, now);
  }

  // Add a push's travel; turn when it reaches TURN_PX. True when it turned.
  function travel(delta, now) {
    if (accum !== 0 && Math.sign(delta) !== Math.sign(accum)) accum = 0;
    accum += delta;
    if (Math.abs(accum) < TURN_PX) return false;
    fire(accum > 0 ? 1 : -1, now);
    return true;
  }

  return { onWheel };
}

module.exports = {
  createWheelTurns,
  wheelDeltaPx,
  STREAM_GAP_MS,
  NOTCH_QUIET_MS,
  TURN_PX,
  NOTCH_MIN_PX,
  COOLDOWN_MS,
};
