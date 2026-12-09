// The agent has asked (src/asked-wake.js): the terminal's sides wake when
// the agent's turn ends with a thread newly asked and the reader in the
// three columns; never for a question already there when a view opens.

const assert = require('assert');
const { createAskedWake, askedKeys } = require('../src/asked-wake');

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`PASS ${name}`);
}

function rig({ inView = true } = {}) {
  const r = { view: inView, wakes: 0 };
  r.w = createAskedWake({ inView: () => r.view, wake: () => { r.wakes += 1; } });
  return r;
}

check('an asked thread is its id and the time of its status; nothing else counts', () => {
  assert.deepStrictEqual(askedKeys([
    { id: 't1', status: 'asked', status_ts: 5 },
    { id: 't2', status: 'resolved', status_ts: 6 },
    { id: 't3' },
    null,
  ]), ['t1@5']);
  assert.deepStrictEqual(askedKeys(undefined), []);
});

check('what a view opens with wakes nothing, however many questions wait', () => {
  const r = rig();
  r.w.asked('doc', ['t1@5', 't2@6'], { baseline: true });
  r.w.working(false);
  assert.strictEqual(r.wakes, 0);
  // A source seen for the first time is its baseline too.
  r.w.asked('review', ['t9@1']);
  assert.strictEqual(r.wakes, 0);
});

check('a question asked during a turn wakes the sides when the turn is over, once', () => {
  const r = rig();
  r.w.asked('doc', [], { baseline: true });
  r.w.working(true);
  r.w.asked('doc', ['t1@5']);
  assert.strictEqual(r.wakes, 0, 'not while the agent is still working');
  r.w.working(false);
  assert.strictEqual(r.wakes, 1);
  r.w.working(true);
  r.w.working(false);
  r.w.asked('doc', ['t1@5']);
  assert.strictEqual(r.wakes, 1, 'the same question does not wake them again');
});

check('a question read after the turn is over wakes them at once', () => {
  const r = rig();
  r.w.asked('doc', [], { baseline: true });
  r.w.working(true);
  r.w.working(false);
  r.w.asked('doc', ['t1@5']);
  assert.strictEqual(r.wakes, 1);
});

check('asked again in the same thread is a new question', () => {
  const r = rig();
  r.w.asked('doc', ['t1@5'], { baseline: true });
  r.w.asked('doc', []); // the reader answered: the status is gone
  r.w.asked('doc', ['t1@9']);
  assert.strictEqual(r.wakes, 1);
});

check('out of the view at the turn\'s end, nothing wakes, then or later', () => {
  const r = rig({ inView: false });
  r.w.asked('doc', [], { baseline: true });
  r.w.working(true);
  r.w.asked('doc', ['t1@5']);
  r.w.working(false);
  assert.strictEqual(r.wakes, 0);
  r.view = true;
  r.w.working(true);
  r.w.working(false);
  assert.strictEqual(r.wakes, 0, 'coming back to the view starts quiet');
});

check('in the view when the turn ends counts, wherever the reader was when it asked', () => {
  const r = rig({ inView: false });
  r.w.asked('doc', [], { baseline: true });
  r.w.working(true);
  r.w.asked('doc', ['t1@5']);
  r.view = true;
  r.w.working(false);
  assert.strictEqual(r.wakes, 1);
});

check('a document opened again starts from what it holds then', () => {
  const r = rig();
  r.w.asked('doc', [], { baseline: true });
  r.w.asked('doc', ['t1@5', 't2@6'], { baseline: true });
  assert.strictEqual(r.wakes, 0);
  r.w.asked('doc', ['t1@5', 't2@6']);
  assert.strictEqual(r.wakes, 0);
});

console.log(`\n${passed} passed`);
