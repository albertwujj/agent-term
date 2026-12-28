// What the phone view gets of the terminal (src/stream/renderer-watch.js,
// row-numbers.js): put together by the rows' numbers, as the hub does, it is what
// the terminal has, whatever was printed or changed in between, and however fast.

const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', { pretendToBeVisual: true });
global.window = dom.window;
global.document = dom.window.document;
global.window.matchMedia = () => ({ matches: false, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {} });

const { Terminal } = require('@xterm/xterm');
const watch = require('../src/stream/renderer-watch');
const { keepConptyScreen } = require('../src/conpty-screen');
const { keepRowsBelowCursor } = require('../src/rows-below-cursor');

// The hub's part of it: rows above the screen by number, and the screen.
function hub() {
  const it = { gen: null, rows: new Map(), base: 0, oldest: 0, screen: [], alt: false, pushes: 0, sent: 0 };
  it.take = ({ gen, oldest, first, base, rows, alt }) => {
    it.pushes += 1;
    it.sent += rows.length;
    if (gen !== it.gen) { it.gen = gen; it.rows.clear(); }
    for (const n of it.rows.keys()) if (n < oldest || n >= base) it.rows.delete(n);
    if (!alt) for (let n = first; n < base; n += 1) it.rows.set(n, (rows[n - first] || { text: '' }).text);
    Object.assign(it, { base, oldest, screen: rows.slice(base - first).map((row) => row.text), alt: !!alt });
  };
  it.fill = ({ gen, first, end, rows }) => {
    if (gen !== it.gen) return;
    for (let n = first; n < end; n += 1) if (n < it.base) it.rows.set(n, (rows[n - first] || { text: '' }).text);
  };
  // The highest rows it lacks, as a viewer that goes back comes to them.
  it.lacks = (most = 500) => {
    let to = it.base;
    while (to > it.oldest && it.rows.has(to - 1)) to -= 1;
    if (to <= it.oldest) return null;
    let from = to;
    while (from > it.oldest && to - from < most && !it.rows.has(from - 1)) from -= 1;
    return { gen: it.gen, from, to };
  };
  return it;
}

function open({ cols = 80, rows = 24, scrollback = 100000, before = () => {}, lose = () => false } = {}) {
  const terminal = new Terminal({ cols, rows, scrollback, allowProposedApi: true });
  before(terminal);
  const at = hub();
  // Once pushes were dropped, the first that is not has the terminal begin anew,
  // as client.js does it.
  let lost = false;
  const send = (push) => {
    if (lose()) { lost = true; return; }
    at.take(push);
    if (lost) { lost = false; watcher.renumber(); }
  };
  const { setInterval: real } = global;
  let poll;
  global.setInterval = (run) => { poll = run; return 0; };
  global.window.pty = {
    streamBufferUpdate: send,
    streamBufferFlip: ({ pushes }) => pushes.forEach(send),
    streamRows: (answer) => at.fill(answer),
  };
  const watcher = watch.start(terminal);
  global.setInterval = real;
  return { terminal, at, watcher, poll, write: (text) => new Promise((done) => { terminal.write(text, done); }) };
}

function repair({ at, watcher }) {
  let asked = 0;
  for (let want = at.lacks(); want; want = at.lacks()) {
    watcher.answer(want);
    asked += 1;
    assert.ok(asked < 1000, 'the hub asks for the same rows again and again');
  }
  return asked;
}

// Everything the terminal has, against everything the hub does.
function same({ terminal, at }, what) {
  const { normal, active } = terminal.buffer;
  const text = (buffer, y) => buffer.getLine(y).translateToString(true).trimEnd();
  const above = Array.from({ length: normal.baseY }, (_, y) => text(normal, y));
  const held = Array.from({ length: at.base - at.oldest }, (_, i) => at.rows.get(at.oldest + i));
  assert.deepEqual(held, above, what);
  const screen = Array.from({ length: terminal.rows }, (_, y) => text(active, active.baseY + y));
  while (screen.length && !screen[screen.length - 1]) screen.pop();
  assert.deepEqual(at.screen, screen, `${what}: the screen`);
}

const lines = (from, count, wide = 3) => Array.from({ length: count }, (_, i) => `out ${from + i} ${'word '.repeat((from + i) % 3 ? 3 : wide)}\r\n`).join('');

test('output that is faster than the polls arrives whole, each row once it is above the screen', async () => {
  const it = open();
  for (let i = 0; i < 40; i += 1) {
    await it.write(lines(i * 90, [3, 90, 1, 40, 0, 60][i % 6]));
    it.poll();
  }
  assert.equal(it.at.lacks(), null);
  same(it, 'after fast output');
});

test('a row that changes until it leaves the screen arrives as it was left', async () => {
  const it = open({ rows: 10 });
  await it.write(`${lines(0, 9)}Running…`);
  it.poll();
  await it.write(`\rDone.   \r\n${lines(9, 30)}`);
  it.poll();
  same(it, 'after the row was written over');
  assert.ok([...it.at.rows.values()].includes('Done.'));
});

test('nothing is sent where nothing changed, and what stands on the screen is not sent twice', async () => {
  const it = open();
  await it.write(lines(0, 60));
  it.poll();
  const { pushes } = it.at;
  it.poll();
  it.poll();
  assert.equal(it.at.pushes, pushes);
});

test('rows alike to the letter are told apart', async () => {
  const it = open({ rows: 10 });
  await it.write('same\r\n'.repeat(25));
  it.poll();
  await it.write('same\r\n'.repeat(15));
  it.poll();
  assert.equal(it.at.base, it.terminal.buffer.normal.baseY);
  same(it, 'after rows alike');
});

test('what was there before the hub had the run comes when it is asked for, the newest first', async () => {
  let registered = false;
  const it = open({ lose: () => !registered });
  await it.write(lines(0, 3000));
  it.poll();
  registered = true;
  it.watcher.renumber();
  it.poll();
  assert.ok(it.at.rows.size >= 400, 'a page comes at once');
  const newest = it.at.lacks();
  assert.equal(newest.to, it.at.base - it.at.rows.size);
  assert.ok(repair(it) >= 5);
  same(it, 'after all was asked for');
});

test('pushes that were lost are made good', async () => {
  let lost = 0;
  const it = open({ lose: () => lost > 0 && (lost -= 1, true) });
  await it.write(lines(0, 100));
  it.poll();
  lost = 3;
  for (let i = 1; i < 6; i += 1) { await it.write(lines(i * 100, 100)); it.poll(); }
  assert.ok(it.at.lacks(), 'the hub can tell');
  repair(it);
  same(it, 'after the lost rows came');
});

test('rows that changed in pushes that were lost are not kept as they were', async () => {
  let lost = 0;
  const it = open({ rows: 10, lose: () => lost > 0 && (lost -= 1, true) });
  await it.write(lines(0, 40));
  it.poll();
  lost = 2;
  it.terminal.resize(80, 30); // rows come back to the screen,
  await it.write('\x1b[20A\r\x1b[J'); // where they change
  it.poll();
  it.terminal.resize(80, 10);
  await it.write(lines(500, 60));
  it.poll();
  await it.write(lines(600, 30));
  it.poll();
  repair(it);
  same(it, 'after the lost rows came');
});

test('a full scrollback, whose oldest rows go', async () => {
  const it = open({ scrollback: 200 });
  for (let i = 0; i < 40; i += 1) { await it.write(lines(i * 35, 35)); it.poll(); }
  assert.ok(it.at.oldest > 0);
  assert.equal(it.at.lacks(), null);
  same(it, 'after rows went');
});

test('a full-screen program: what was printed before it is there, and what comes after goes on', async () => {
  const it = open();
  await it.write(lines(0, 50));
  it.poll();
  const { gen } = it.at;
  await it.write(`${lines(50, 80)}\x1b[?1049h\x1b[2J\x1b[Hpick one`);
  it.poll();
  assert.equal(it.at.alt, true);
  same(it, 'while it is on');
  await it.write(`\x1b[?1049l${lines(130, 80)}`);
  it.poll();
  assert.equal(it.at.alt, false);
  assert.equal(it.at.gen, gen, 'the numbers go on');
  assert.equal(it.at.lacks(), null);
  same(it, 'after it');
});

test('a new width under a full-screen program, and a scrollback cleared as it goes', async () => {
  const it = open({ cols: 60 });
  await it.write(`${lines(0, 120, 14)}\x1b[?1049h`);
  it.poll();
  it.terminal.resize(30, 24);
  it.poll();
  repair(it); // a viewer reads back meanwhile
  await it.write(`\x1b[?1049l\x1b[2J\x1b[3J\x1b[H${lines(400, 90, 14)}`);
  it.poll();
  repair(it);
  same(it, 'after it');
});

test('a cleared scrollback, a new width, and rows taken out each begin a new generation', async () => {
  const it = open({ cols: 60 });
  await it.write(lines(0, 120, 14));
  it.poll();
  const gens = [it.at.gen];
  const then = async (change) => { await change(); it.poll(); gens.push(it.at.gen); repair(it); same(it, String(change)); };
  await then(() => it.write(`\x1b[2J\x1b[3J\x1b[H${lines(200, 90, 14)}`));
  await then(() => it.terminal.resize(30, 24));
  await then(async () => { it.terminal.resize(60, 24); it.terminal.resize(30, 24); }); // between two polls
  await then(async () => {
    const { buffer } = it.terminal._core;
    buffer.lines.splice(10, 5);
    buffer.ybase -= 5;
    buffer.ydisp -= 5;
    it.watcher.renumber();
  });
  assert.equal(new Set(gens).size, gens.length);
  assert.deepEqual(gens, [...gens].sort((a, b) => a - b));
});

test('a new height begins none', async () => {
  const it = open({ rows: 24 });
  await it.write(lines(0, 100));
  it.poll();
  const { gen } = it.at;
  for (const rows of [40, 12, 24]) {
    it.terminal.resize(80, rows);
    it.poll();
    same(it, `${rows} rows`);
    await it.write(lines(100 + rows, 9));
    it.poll();
    same(it, `${rows} rows and output`);
  }
  assert.equal(it.at.gen, gen);
  assert.equal(it.at.lacks(), null);
});

test('rows asked for by an older generation are not answered', async () => {
  const it = open({ cols: 60 });
  await it.write(lines(0, 900, 14));
  it.poll();
  const want = it.at.lacks();
  assert.ok(want);
  let answers = 0;
  const { streamRows } = window.pty;
  window.pty.streamRows = (answer) => { answers += 1; streamRows(answer); };
  it.terminal.resize(30, 24); // no poll has seen it yet
  it.watcher.answer(want);
  assert.equal(answers, 0);
  assert.notEqual(it.at.gen, want.gen, 'the hub learns of the new one');
});

// The two modules that place xterm's own rows after a change of size: one is for
// Windows, where ConPTY prints its screen again.
for (const [name, before] of [
  ['as on macOS', (terminal) => keepRowsBelowCursor(terminal)],
  ['as on Windows', (terminal) => { keepRowsBelowCursor(terminal); keepConptyScreen(terminal); }],
]) {
  test(`anything in any order, ${name}`, async () => {
    for (let seed = 1; seed <= 12; seed += 1) {
      let state = seed * 7919;
      const random = (n) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor((state / 2147483648) * n); };
      let n = 0;
      let alt = false;
      const it = open({ cols: 60, rows: 20, scrollback: 400, before, lose: () => random(9) === 0 });
      const print = (count) => { n += count; return it.write(lines(n - count, count, 14)); };
      for (let i = 0; i < 120; i += 1) {
        const what = random(14);
        if (what < 6) await print(random(40));
        else if (what === 6) await it.write(`\x1b[${1 + random(12)}A\r\x1b[J`);
        else if (what === 7) await it.write('\x1b[2J\x1b[H');
        else if (what === 8 && random(3) === 0) await it.write('\x1b[2J\x1b[3J\x1b[H');
        else if (what === 9) it.terminal.resize(it.terminal.cols, 8 + random(30));
        else if (what === 10) it.terminal.resize(25 + random(60), it.terminal.rows);
        else if (what === 11) { await it.write(alt ? '\x1b[?1049l' : '\x1b[?1049h\x1b[Hfull screen'); alt = !alt; }
        else if (what === 12) await print(500);
        if (random(3)) it.poll();
      }
      for (const { pushes } = it.at; it.at.pushes < pushes + 3;) { it.watcher.renumber(); it.poll(); } // the last may be lost
      repair(it);
      same(it, `seed ${seed}`);
    }
  });
}
