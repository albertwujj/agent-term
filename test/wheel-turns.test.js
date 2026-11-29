// Wheel → page turns (src/wheel-turns.js) against the event patterns real
// devices send: macOS wheel notches (4px when slow), Windows notches (100px at
// 3 lines, 33px at 1 line, a page in "one screen at a time"), hi-res wheels,
// and trackpad swipes with their momentum tails. Time is simulated.
const { createWheelTurns, wheelDeltaPx } = require('../src/wheel-turns');

let passed = 0;
let failed = 0;
const tests = [];
function test(name, fn) { tests.push({ name, fn }); }
function assertEqual(actual, expected, msg = '') {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${msg}\n    Expected: ${e}\n    Actual:   ${a}`);
}

// Feed [time, delta] events through a fresh handler on a simulated clock.
// Returns each turn as [time, direction].
function run(events) {
  let now = 0;
  const timers = new Map();
  let nextId = 1;
  const turns = [];
  const handler = createWheelTurns({
    turn: (direction) => turns.push([now, direction]),
    schedule: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    cancel: (id) => timers.delete(id),
  });
  const runTimersUntil = (t) => {
    for (;;) {
      const due = [...timers.entries()].filter(([, x]) => x.at <= t).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].fn();
    }
  };
  for (const [t, delta] of events) {
    runTimersUntil(t);
    now = t;
    handler.onWheel(delta, t);
  }
  runTimersUntil(Infinity);
  return turns;
}
const every = (count, gapMs, delta, start = 0) =>
  Array.from({ length: count }, (_, i) => [start + i * gapMs, typeof delta === 'function' ? delta(i) : delta]);
const directions = (turns) => turns.map(([, d]) => d);

const MAC_SLOW_NOTCH = 4.000244140625; // Chromium on macOS: 0.1 tick × 40px

test('macOS slow wheel: each notch turns one spread', () => {
  assertEqual(directions(run(every(6, 400, MAC_SLOW_NOTCH))), [1, 1, 1, 1, 1, 1]);
});

test('macOS wheel at a steady roll (150ms apart): still one per notch', () => {
  assertEqual(directions(run(every(6, 150, MAC_SLOW_NOTCH))), [1, 1, 1, 1, 1, 1]);
});

test('macOS notches that slow down are not mistaken for momentum', () => {
  assertEqual(directions(run([[0, 12.0007], [150, 8.0005], [300, MAC_SLOW_NOTCH]])), [1, 1, 1]);
});

test('a notch turns back when the wheel rolls back', () => {
  assertEqual(directions(run(every(3, 400, -MAC_SLOW_NOTCH))), [-1, -1, -1]);
});

test('a slow notch turns once the wheel has been quiet ~50ms', () => {
  const turns = run([[0, MAC_SLOW_NOTCH]]);
  assertEqual(turns, [[50, 1]]);
});

test('Windows wheel, 3 lines per notch (100px): one per notch, at once', () => {
  const turns = run(every(5, 400, 100));
  assertEqual(turns, [[0, 1], [400, 1], [800, 1], [1200, 1], [1600, 1]]);
});

test('Windows wheel rolled steadily (150ms apart): one per notch', () => {
  assertEqual(directions(run(every(5, 150, 100))), [1, 1, 1, 1, 1]);
});

test('Windows wheel, 1 line per notch (33px): one per notch', () => {
  assertEqual(directions(run(every(4, 400, 100 / 3))), [1, 1, 1, 1]);
});

test('Windows "one screen at a time" reports pages; a page is a notch', () => {
  const px = wheelDeltaPx({ deltaMode: 2, deltaY: 1 }, 27, 480);
  assertEqual(px, 480);
  assertEqual(directions(run([[0, px], [400, -px]])), [1, -1]);
});

test('line-mode deltas are scaled by the line height', () => {
  assertEqual(wheelDeltaPx({ deltaMode: 1, deltaY: 3 }, 27, 480), 81);
  assertEqual(wheelDeltaPx({ deltaMode: 0, deltaY: 4.5 }, 27, 480), 4.5);
});

test('hi-res wheel: a detent of several small events turns once', () => {
  const detent = (start) => every(4, 3, 25, start);
  assertEqual(directions(run([...detent(0), ...detent(300), ...detent(600)])), [1, 1, 1]);
});

test('trackpad swipe with its momentum tail turns once', () => {
  const push = [2, 4, 8, 14, 22, 30, 34];
  const momentum = Array.from({ length: 60 }, (_, i) => Math.max(1, Math.round(32 * 0.93 ** i)));
  const events = [...push, ...momentum].map((d, i) => [i * 12, d]);
  assertEqual(directions(run(events)), [1]);
});

test('trackpad swipe whose momentum starts after a short pause turns once', () => {
  const push = [3, 8, 16, 26, 34].map((d, i) => [i * 12, d]);
  const momentum = Array.from({ length: 40 }, (_, i) => [48 + 30 + i * 16, Math.max(1, Math.round(30 * 0.9 ** i))]);
  assertEqual(directions(run([...push, ...momentum])), [1]);
});

test('momentum that starts after a longer pause still does not turn again', () => {
  const push = [3, 8, 16, 26, 34].map((d, i) => [i * 12, d]);
  const momentum = Array.from({ length: 40 }, (_, i) => [48 + 60 + i * 16, Math.max(1, Math.round(30 * 0.9 ** i))]);
  assertEqual(directions(run([...push, ...momentum])), [1]);
});

test('a fast flick of accelerating macOS notches turns, without a turn per event', () => {
  const flick = [4.0002, 12.0007, 24.0015, 40.0024, 24.0015].map((d, i) => [i * 25, d]);
  const turns = directions(run(flick));
  assertEqual(turns.length >= 1 && turns.length <= 2, true, `turns: ${JSON.stringify(turns)}`);
});

test('two trackpad swipes turn twice', () => {
  const swipe = (start) => [4, 10, 18, 28, 36, 30, 20, 12, 6, 2].map((d, i) => [start + i * 12, d]);
  assertEqual(directions(run([...swipe(0), ...swipe(600)])), [1, 1]);
});

test('a small trackpad brush does not turn', () => {
  assertEqual(run([1, 2, 3, 2, 2, 1, 1].map((d, i) => [i * 12, d])), []);
});

test('resting-finger twitches (1px, far apart) do not turn', () => {
  assertEqual(run(every(6, 400, 1)), []);
});

test('a horizontal event between does not cancel a notch', () => {
  assertEqual(directions(run([[0, MAC_SLOW_NOTCH], [10, 0]])), [1]);
});

(async () => {
  for (const { name, fn } of tests) {
    try {
      await fn();
      passed += 1;
      console.log(`  ✓ ${name}`);
    } catch (error) {
      failed += 1;
      console.log(`  ✗ ${name}\n    ${error.message}`);
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})();
