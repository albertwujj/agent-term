// Where the terminal is lit from beside a view (src/ref-line-light.js): the
// first row since the reader was last in the page that holds a thread's
// reference alone, as the agent prints it before what it says about that
// thread (contract.md, Thread or terminal).

const assert = require('assert');
const { createRefLineLight } = require('../src/ref-line-light');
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
  const light = createRefLineLight({ terminal: term, onChange: (m) => told.push(m ? m.line : null) });
  const from = () => { light.scanNow(); const m = light.from(); return m ? m.line : null; };
  return { term, light, from, told };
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
  const light = createRefLineLight({ terminal: term });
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

console.log(`\n${passed} passed`);
