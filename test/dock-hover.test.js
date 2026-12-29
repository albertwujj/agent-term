// The Dock tile's words while the pointer is on it (src/dock-hover.js).
const { test } = require('node:test');
const assert = require('node:assert');
const { createDockHover, overDock, atTile, FADE_STEPS } = require('../src/dock-hover');
const { createImageUnderBar } = require('../src/dock-image');

// A display with the menu bar, and a Dock of `depth` points at `side` where it keeps one.
function display({ x = 0, y = 0, width = 1600, height = 900 } = {}, side = null, depth = 0) {
  const area = { x, y: y + 30, width, height: height - 30 };
  if (side === 'bottom') area.height -= depth;
  if (side === 'left') { area.x += depth; area.width -= depth; }
  if (side === 'right') area.width -= depth;
  return { bounds: { x, y, width, height }, workArea: area };
}

test('a Dock in view is where the work area leaves off, at any side and size', () => {
  for (const [width, height] of [[1280, 720], [1600, 900], [3440, 1440]]) {
    for (const depth of [30, 90, 150]) {
      const over = (side, x, y) => overDock({ x, y }, [display({ width, height }, side, depth)]);
      assert.equal(over('bottom', width / 2, height - 1), 'bottom');
      assert.equal(over('bottom', width / 2, height - depth + 1), 'bottom');
      assert.equal(over('bottom', width / 2, height - depth - 2), null);
      assert.equal(over('bottom', width - 1, height / 2), null, 'another edge is not the Dock');
      assert.equal(over('left', 1, height / 2), 'left');
      assert.equal(over('left', depth + 2, height / 2), null);
      assert.equal(over('right', width - 1, height / 2), 'right');
      assert.equal(over('right', width / 2, height - 1), null);
    }
  }
});

test('it is on one display, wherever the others lie', () => {
  const displays = [display(), display({ x: -1920, y: -100, width: 1920, height: 1080 }, 'bottom', 80)];
  assert.equal(overDock({ x: -900, y: 979 }, displays), 'bottom');
  assert.equal(overDock({ x: 800, y: 899 }, displays), null, 'the bottom of the other');
  assert.equal(overDock({ x: 5000, y: 0 }, displays), null);
});

test('a hidden Dock comes as the pointer meets the edge, until it leaves that', () => {
  for (const left of [0, 4]) { // a hidden Dock may leave a few points out
    const displays = [display({}, left ? 'bottom' : null, left)];
    const over = (y, was, x = 800) => overDock({ x, y }, displays, was);
    assert.equal(over(850, null), null, 'the bottom of the terminal is not the Dock');
    assert.equal(over(899, null), 'bottom');
    assert.equal(over(850, 'bottom'), 'bottom');
    assert.equal(over(600, 'bottom'), null);
    assert.equal(over(450, null, 0), 'left');
    assert.equal(over(450, null, 1599), 'right');
    assert.equal(over(0, null), null, 'the top has the menu bar');
  }
});

test('at the edge itself the pointer is on the tile above it', () => {
  const at = (point, side) => atTile(point, [display({}, side, 90)], side);
  assert.deepEqual(at({ x: 800, y: 899 }, 'bottom'), { x: 800, y: 886 });
  assert.deepEqual(at({ x: 800, y: 850 }, 'bottom'), { x: 800, y: 850 });
  assert.deepEqual(at({ x: 0, y: 400 }, 'left'), { x: 14, y: 400 });
  assert.deepEqual(at({ x: 1599, y: 400 }, 'right'), { x: 1586, y: 400 });
});

// The tile through a pointer's moves, with the clock in hand. The tile is from x 800 on.
function drive(t, { cannotTell = false } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const state = { point: { x: 700, y: 400 }, shown: [], fading: [], asked: 0, inDock: true };
  const hover = createDockHover({
    look: () => (state.inDock ? { point: state.point, displays: [display({}, 'bottom', 90)] } : null),
    isMine: ({ x }) => { state.asked += 1; return cannotTell ? null : x >= 800; },
    set: (image, fading = false) => { state.shown.push(image); state.fading.push(fading); },
    between: (a, b, n) => Array.from({ length: n }, (_, i) => `${a}>${b} ${i + 1}`),
  });
  const move = (x, y, ms = 600) => { state.point = { x, y }; state.shown.length = 0; for (let i = 0; i < ms; i += 10) t.mock.timers.tick(10); return [...state.shown]; };
  t.after(() => hover.stop());
  return { hover, state, move };
}

test('the words come over the tile alone, and go again, in a fade', (t) => {
  const { hover, state, move } = drive(t);
  hover.show('clean', 'words');
  assert.deepEqual(state.shown, ['clean']);
  assert.deepEqual(move(850, 400), [], 'in the window');
  assert.equal(state.asked, 0, 'where the Dock is not asked');
  assert.deepEqual(move(700, 850), [], 'on another tile');
  const there = ['clean>words 1', 'clean>words 2', 'clean>words 3', 'clean>words 4', 'words'];
  assert.deepEqual(move(850, 850), there);
  assert.equal(there.length, FADE_STEPS);
  assert.deepEqual(move(900, 899), [], 'and stay on all of it');
  assert.deepEqual(move(700, 850), [...there.slice(0, -1).reverse(), 'clean']);
});

test('they stay through a moment away', (t) => {
  const { hover, move } = drive(t);
  hover.show('clean', 'words');
  move(850, 850);
  assert.deepEqual(move(850, 800, 160), []);
  assert.deepEqual(move(850, 850), []);
});

test('all of the Dock counts where it cannot say what is there', (t) => {
  const { hover, move } = drive(t, { cannotTell: true });
  hover.show('clean', 'words');
  assert.equal(move(100, 850).at(-1), 'words');
  assert.equal(move(100, 400).at(-1), 'clean');
});

test('a new tile comes as the last one was, and one without words is clean', (t) => {
  const { hover, state, move } = drive(t);
  hover.show('clean', 'words');
  move(850, 850);
  state.shown.length = 0;
  hover.show('clean 2', 'words 2');
  hover.redraw();
  assert.deepEqual(state.shown, ['words 2', 'words 2']);
  assert.deepEqual(state.fading, [false, true, true, true, true, true, false, false], 'only the images of a fade are told as such');
  hover.show('picker');
  assert.equal(state.shown.at(-1), 'picker');
  assert.deepEqual(move(860, 850), []);
});

test('a window out of the Dock does not look', (t) => {
  const { hover, state, move } = drive(t);
  hover.show('clean', 'words');
  state.inDock = false;
  assert.deepEqual(move(850, 850), []);
  assert.equal(state.asked, 0);
});

test('an image that cannot go under the bar is said not to have', () => {
  const lines = [];
  let opened = 0;
  const image = { toPNG: () => Buffer.from('png') };
  const cannot = createImageUnderBar({ open: () => { opened += 1; throw new Error('no such library'); }, log: (line) => lines.push(line) });
  assert.equal(cannot(image), false);
  assert.equal(cannot(image), false);
  assert.equal(opened, 1, 'and it is not tried again');
  assert.equal(lines.length, 1);
  const put = [];
  assert.equal(createImageUnderBar({ open: () => (png) => { put.push(String(png)); return true; } })(image), true);
  assert.deepEqual(put, ['png']);
});

test('where a click was is known in the Dock alone', (t) => {
  const { hover, state } = drive(t);
  assert.equal(hover.pointed(), null);
  state.point = { x: 850, y: 899 };
  assert.deepEqual(hover.pointed(), { x: 850, y: 886 });
  state.inDock = false;
  assert.equal(hover.pointed(), null);
});
