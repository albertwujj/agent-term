// The window's watch on its terminal for a thread's reference alone on a row
// (src/ref-line-watch.js), as the agent prints it before what it says about
// that thread (contract.md, Thread or terminal), and the two things that
// read it: where the terminal is lit from beside a view
// (src/ref-line-light.js), the first such row since the reader was last in
// the page; and when each thread's reference last reached the terminal,
// which a thread's row that leads there waits for (src/agent-journal.js,
// passageToCome).

const assert = require('assert');
const { createRefLineLight } = require('../src/ref-line-light');
const { createRefLineWatch } = require('../src/ref-line-watch');
const { threadRefLine } = require('../src/thread-ref');

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`PASS ${name}`);
}

// A terminal as the light reads it: rows of text, a cursor on the last,
// markers that follow their row as the oldest rows are trimmed away, and a
// hook after each write.
function fakeTerminal({ rows = 6, keep = 1000 } = {}) {
  const lines = [''];
  const markers = new Set();
  let parsed = null;
  const buffer = {
    type: 'normal',
    get baseY() { return Math.max(0, lines.length - rows); },
    get cursorY() { return lines.length - 1 - this.baseY; },
    getLine: (row) => (row >= 0 && row < lines.length ? { translateToString: () => lines[row] } : undefined),
  };
  const term = {
    rows,
    buffer: { active: buffer },
    registerMarker(offset) {
      const marker = {
        line: lines.length - 1 + offset,
        isDisposed: false,
        dispose() { this.isDisposed = true; this.line = -1; markers.delete(this); },
      };
      markers.add(marker);
      return marker;
    },
    onWriteParsed(fn) { parsed = fn; return { dispose() { parsed = null; } }; },
    // Rows written: each but the last is left by the cursor.
    write(...texts) {
      lines[lines.length - 1] = texts[0];
      for (const text of texts.slice(1)) lines.push(text);
      lines.push('');
      while (lines.length > keep) {
        lines.shift();
        for (const m of Array.from(markers)) { m.line -= 1; if (m.line < 0) m.dispose(); }
      }
      if (parsed) parsed();
    },
    // Text on the cursor's row, which it has not left.
    partial(text) { lines[lines.length - 1] = text; if (parsed) parsed(); },
    // A row drawn again with something else (a CLI's live area).
    redraw(row, text) { lines[row] = text; if (parsed) parsed(); },
    row: (text) => lines.indexOf(text),
  };
  return term;
}

function lit({ rows, keep } = {}) {
  const term = fakeTerminal({ rows, keep });
  const told = [];
  const watch = createRefLineWatch({ terminal: term });
  const light = createRefLineLight({ terminal: term, watch, onChange: (m) => told.push(m ? m.line : null) });
  const from = () => { light.scanNow(); const m = light.from(); return m ? m.line : null; };
  return { term, light, from, told };
}

// The watch alone, on a clock the test moves.
function watched({ rows, keep } = {}) {
  const term = fakeTerminal({ rows, keep });
  const clock = { at: 100 };
  const watch = createRefLineWatch({ terminal: term, now: () => clock.at });
  let told = 0;
  watch.onChange(() => { told += 1; });
  const at = (number) => { watch.scanNow(); return watch.arrivedAt(number); };
  return { term, watch, clock, at, told: () => told };
}

check('a reference alone on its row, with the marks a CLI keeps around it', () => {
  for (const text of ['anchor:14', '  anchor:14  ', '⏺ anchor:14', '`anchor:14`', '**anchor:14**', '⏺ `anchor:3`', '- anchor:5']) {
    assert.ok(threadRefLine(text) != null, text);
  }
  for (const text of ['anchor:14 Per request, or per session?', 'Worked anchor:9 and anchor:10.',
    '> anchor:3', '│ > anchor:3 │', 'anchor:14:', 'anchor:0', '#anchor:1', '`anchor:14*', '']) {
    assert.strictEqual(threadRefLine(text), null, text);
  }
  assert.strictEqual(threadRefLine('⏺ anchor:14'), 14);
});

check('the light starts after the first reference line written, not one in a sentence', () => {
  const { term, from } = lit();
  term.write('Worked 3 comments, anchor:9 among them. One needs you:', '', 'anchor:14', '', 'Per request, or per session?');
  assert.strictEqual(from(), term.row('anchor:14'));
  term.write('anchor:15', '', 'And this one?');
  assert.strictEqual(from(), term.row('anchor:14'), 'the first since the reader was in the page');
});

check('the reader back in the page puts it out, and what was written lights nothing again', () => {
  const { term, light, from, told } = lit();
  term.write('anchor:14', '', 'Which one?');
  assert.ok(from() != null);
  light.clear();
  assert.strictEqual(light.from(), null);
  assert.strictEqual(told[told.length - 1], null);
  term.write('thinking…');
  assert.strictEqual(from(), null, 'the old reference is above the floor');
  term.write('anchor:16', '', 'Next question.');
  assert.strictEqual(from(), term.row('anchor:16'));
});

check('output from before it started lights nothing', () => {
  const term = fakeTerminal();
  term.write('anchor:14', '', 'An old question.');
  const watch = createRefLineWatch({ terminal: term });
  const light = createRefLineLight({ terminal: term, watch });
  term.write('more output');
  light.scanNow();
  assert.strictEqual(light.from(), null);
});

check('the row the cursor is on is not read until it is left', () => {
  const { term, from } = lit();
  term.partial('anchor:1');
  // `anchor:1` with the cursor still on it may yet become anchor:14, or a sentence.
  assert.strictEqual(from(), null);
  term.write('anchor:14 is about the timeout', '');
  assert.strictEqual(from(), null);
});

check('a long write past the screen is read whole', () => {
  const { term, from } = lit({ rows: 4 });
  const rows = ['anchor:7', ''];
  for (let i = 0; i < 20; i += 1) rows.push(`line ${i}`);
  term.write(...rows);
  assert.strictEqual(from(), term.row('anchor:7'));
});

check('a row drawn again with something else lets its marker go', () => {
  const { term, from } = lit();
  term.write('anchor:14', 'spinner');
  const row = term.row('anchor:14');
  assert.strictEqual(from(), row);
  term.redraw(row, '✻ Working…');
  assert.strictEqual(from(), null);
});

check('the light follows its row as old rows are trimmed, and goes with it', () => {
  const { term, from } = lit({ rows: 3, keep: 8 });
  term.write('x', 'y', 'anchor:2', '', 'a');
  const at = from();
  assert.strictEqual(at, 2);
  term.write('b', 'c', 'd', 'e');
  assert.strictEqual(from(), at - 2, 'two rows trimmed above it');
  term.write('f');
  assert.strictEqual(from(), null, 'trimmed out of the scrollback');
});

check('the alternate screen is not read', () => {
  const { term, light } = lit();
  term.buffer.active.type = 'alternate';
  term.write('anchor:3', '');
  light.scanNow();
  assert.strictEqual(light.from(), null);
});

// --- when a thread's reference reached the terminal ---

check('a reference alone on its row arrives when it is read, one in a sentence does not', () => {
  const { term, clock, at, told } = watched();
  assert.strictEqual(at(14), 0);
  term.write('Worked 3 comments, anchor:9 among them. One needs you:', '', 'anchor:14', '', 'Per request, or per session?');
  assert.strictEqual(at(14), 100);
  assert.strictEqual(at(9), 0, 'named in passing');
  assert.strictEqual(told(), 1);
  clock.at = 200;
  term.write('more output');
  assert.strictEqual(at(14), 100, 'read again, it arrived when it first did');
  assert.strictEqual(told(), 1, 'and nothing is told for a look that changed nothing');
});

check('printed again, its time moves forward, and each number has its own', () => {
  const { term, watch, clock, at } = watched();
  term.write('anchor:14', '', 'First question.');
  assert.strictEqual(at(14), 100);
  clock.at = 300;
  term.write('anchor:15', '', 'Another thread.', 'anchor:14', '', 'The same thread again.');
  assert.strictEqual(at(14), 300);
  assert.strictEqual(at(15), 300);
  assert.deepStrictEqual(watch.arrivals(), { 14: 300, 15: 300 });
});

check('a row still being written, read as a reference, takes its time back', () => {
  const { term, clock, at } = watched();
  term.write('anchor:1', 'spinner');
  const row = term.row('anchor:1');
  assert.strictEqual(at(1), 100);
  clock.at = 150;
  term.redraw(row, 'anchor:14');
  assert.strictEqual(at(1), 0, 'it was never thread 1\'s');
  assert.strictEqual(at(14), 150);
  term.redraw(row, 'anchor:14 is about the timeout');
  assert.strictEqual(at(14), 0, 'nor a reference at all');
});

check('a row trimmed out of the scrollback was printed: its time stays', () => {
  const { term, watch, clock, at } = watched({ rows: 3, keep: 8 });
  term.write('anchor:2', '', 'a');
  assert.strictEqual(at(2), 100);
  clock.at = 400;
  term.write('b', 'c', 'd', 'e', 'f', 'g', 'h', 'i');
  assert.strictEqual(term.row('anchor:2'), -1, 'trimmed away');
  assert.strictEqual(at(2), 100);
  assert.deepStrictEqual(watch.arrivals(), { 2: 100 });
});

check('what was there before the watch began has not arrived', () => {
  const term = fakeTerminal();
  term.write('anchor:14', '', 'An old question.');
  const watch = createRefLineWatch({ terminal: term, now: () => 100 });
  term.write('more output');
  watch.scanNow();
  assert.strictEqual(watch.arrivedAt(14), 0);
  assert.deepStrictEqual(watch.arrivals(), {});
});

check('the reader back in the page puts the light out and leaves the arrival', () => {
  const term = fakeTerminal();
  const watch = createRefLineWatch({ terminal: term, now: () => 100 });
  const light = createRefLineLight({ terminal: term, watch });
  term.write('anchor:14', '', 'Which one?');
  light.scanNow();
  assert.ok(light.from() != null);
  light.clear();
  assert.strictEqual(light.from(), null);
  assert.strictEqual(watch.arrivedAt(14), 100);
});

console.log(`\n${passed} passed`);
