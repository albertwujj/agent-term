// A new height loses no row of a CLI that has its cursor above its last rows, and
// leaves none twice (src/rows-below-cursor.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { Terminal } = require('@xterm/xterm');
const { keepRowsBelowCursor } = require('../src/rows-below-cursor');

const write = (terminal, data) => new Promise((resolve) => terminal.write(data, resolve));
const rowsOf = (terminal) => Array.from({ length: terminal.buffer.active.length }, (_, y) => terminal.buffer.active.getLine(y).translateToString(true));

// As Claude Code draws: its rows, then a box with the cursor in it, three rows up
// from where the last one ends. For a new height it goes to the screen's first row,
// clears them all, and prints as many of its last rows as there is room for.
const box = ['──────', '❯', '──────', '  plan mode on'];
const drawn = (rows) => `${rows.join('\r\n')}\r\n\x1b[3A\x1b[2C`;
const again = (said, rows) => `\x1b[H${'\x1b[2K\x1b[1B'.repeat(rows)}\x1b[H${drawn([...said, ...box].slice(1 - rows))}`;

test('every line is there once, whatever the heights', async () => {
  const terminal = new Terminal({ cols: 80, rows: 30, scrollback: 1000, allowProposedApi: true });
  keepRowsBelowCursor(terminal);
  const said = Array.from({ length: 45 }, (_, i) => `item ${i + 1}`);
  await write(terminal, drawn([...said, ...box]));
  for (const rows of [22, 30, 29, 12, 41, 30]) {
    terminal.resize(80, rows);
    await write(terminal, again(said, rows));
    assert.deepEqual(rowsOf(terminal).filter(Boolean), [...said, ...box], `${rows} rows`);
    assert.equal(terminal.buffer.active.length, terminal.buffer.active.baseY + rows);
  }
});

test('a new width in the same step changes nothing of that', async () => {
  const terminal = new Terminal({ cols: 80, rows: 30, scrollback: 1000, allowProposedApi: true });
  keepRowsBelowCursor(terminal);
  const said = Array.from({ length: 45 }, (_, i) => `item ${i + 1}`);
  await write(terminal, drawn([...said, ...box]));
  for (const [cols, rows] of [[60, 22], [90, 30], [50, 35], [80, 30]]) {
    terminal.resize(cols, rows);
    await write(terminal, again(said, rows));
    assert.deepEqual(rowsOf(terminal).filter(Boolean), [...said, ...box], `${cols} by ${rows}`);
  }
});

test('where nothing is below the cursor, xterm does as it did', async () => {
  for (const text of [`${'a line\r\n'.repeat(50)}$ `, `${'a line\r\n'.repeat(50)}\x1b[2J\x1b[H$ `, 'a line\r\n$ ', `${'a line\r\n'.repeat(50)}\x1b[?1049h\x1b[Hone\r\ntwo\x1b[H`]) {
    const [one, other] = [0, 0].map(() => new Terminal({ cols: 80, rows: 30, scrollback: 1000, allowProposedApi: true }));
    keepRowsBelowCursor(one);
    for (const terminal of [one, other]) await write(terminal, text);
    for (const rows of [20, 35, 30]) {
      for (const terminal of [one, other]) terminal.resize(80, rows);
      assert.deepEqual(rowsOf(one), rowsOf(other));
      assert.deepEqual([one.buffer.active.baseY, one.buffer.active.cursorY], [other.buffer.active.baseY, other.buffer.active.cursorY]);
    }
  }
});
