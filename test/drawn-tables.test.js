'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { drawnTables, saysOpen } = require('../src/drawn-tables');

// Rows as xterm gives them. One that starts with + goes on from the one above.
const bufferOf = (rows) => ({
  getLine: (y) => (rows[y] === undefined ? undefined : {
    isWrapped: rows[y][0] === '+',
    translateToString: () => rows[y].replace(/^\+/, ''),
  }),
});
const read = (rows, { from = 0, to = rows.length, known } = {}) => drawnTables(bufferOf(rows), from, to, known);
const textsOf = (tables) => [...tables.texts].map(([row, { end, text }]) => [row, end, text]);

const GRID = [
  '  ┌───────┬────────────────┐',
  '  │ Plant │ Where it grows │',
  '  ├───────┼────────────────┤',
  '  │       │ In the shade,  │',
  '  │ Fern  │ near water     │',
  '  ├───────┼────────────────┤',
  '  │ Cress │                │',
  '  └───────┴────────────────┘',
];

test('a row of a grid says what it does in a list', () => {
  const tables = read(['  Above.', '', ...GRID, '', '  Below.']);
  assert.deepEqual(textsOf(tables), [
    [3, 4, ''], // each row says the names
    [5, 7, 'Plant:FernWhereitgrows:Intheshade,nearwater'],
    [8, 9, 'Plant:CressWhereitgrows:'],
  ]);
  assert.deepEqual(tables.names, [['Plant', 'Whereitgrows']]);
  assert.deepEqual([...tables.tops], [[5, 2]]);
  assert.equal(tables.open, null);
});

test('a grid the terminal wrapped is read as the lines it was', () => {
  const rows = GRID.flatMap((row) => [row.slice(0, 16), `+${row.slice(16)}`]);
  assert.deepEqual(textsOf(read(rows)).map(([, , text]) => text), textsOf(read(GRID)).map(([, , text]) => text));
});

test('text of two columns a character does not hide a table', () => {
  const rows = ['  ┌──────┬──────┐', '  │ 植物 │ Soil │', '  ├──────┼──────┤', '  │ 蕨   │ Wet  │', '  └──────┴──────┘'];
  assert.deepEqual(textsOf(read(rows)).pop(), [3, 4, '植物:蕨Soil:Wet']);
});

test('what is not a table is left as it is', () => {
  for (const rows of [
    ['  ┌──────────┐     ┌──────────┐', '  │ renderer │────►│   main   │', '  └────┬─────┘     └──────────┘'],
    ['  src', '  ├── main.js', '  └── panel', '      └── host.js'],
    ['  ┌───────┬──────┐', '  │ a box │ of other widths │', '  └───────┴──────┘'],
    ['╭──────────────╮', '│ Claude Code  │', '╰──────────────╯'],
  ]) assert.deepEqual(textsOf(read(rows)), [], rows[0]);
});

test('a grid whose names are further up has them from the other copy', () => {
  const below = GRID.slice(5);
  assert.deepEqual(textsOf(read(below)), [], 'without them it says too little');
  const { names } = read(GRID);
  const known = { names, text: 'Plant:CressWhereitgrows:' };
  assert.deepEqual(textsOf(read(below, { known })), [[1, 2, 'Plant:CressWhereitgrows:']]);
  assert.deepEqual(textsOf(read(below, { known: { names, text: 'Plant:Moss' } })), [], 'another table');
});

test('a row that goes on below is open, and known by what is there of it', () => {
  const { texts, open } = read(GRID, { to: 4 });
  assert.equal(texts.get(3).text, '');
  assert.deepEqual(open, { from: 3, cells: ['Plant:', 'Whereitgrows:Intheshade,'] });
  assert.ok(saysOpen('Plant:FernWhereitgrows:Intheshade,nearwater', 0, open));
  assert.ok(!saysOpen('Plant:FernWhereitgrows:Inthesun', 0, open));
  assert.ok(!saysOpen('Fern', 0, open));
  // The terminal wrapped it, and what is below was printed over: half a line is not a
  // table of another width.
  const half = [...GRID.slice(0, 6), '  │ Cress │ By', '  Item 9: and on'];
  assert.deepEqual(read(half, { to: 7 }).open, { from: 6, cells: ['Plant:Cress', 'Whereitgrows:By'] });
});

test('the end of a row that is there again says nothing', () => {
  const rows = [...GRID.slice(0, 5), '  └───────┴────────────────┘', '', '  │ Fern  │ near water     │'];
  assert.deepEqual(textsOf(read(rows)).pop(), [7, 8, '']);
});

// Said for a narrow terminal, and printed again for a wide one from inside the table.
const LIST = ['  Plant: Moss', '  Where it grows: On stones', '  ──────────────────', '  Plant: Fern', '  Where it grows: In the shade,', '    near water'];

test('a grid below a list of the same table has its names', () => {
  const rows = [...LIST, ...GRID.slice(5)];
  const tables = read(rows);
  assert.deepEqual(tables.names, [['Plant', 'Whereitgrows']]);
  assert.deepEqual(textsOf(tables), [[7, 8, 'Plant:CressWhereitgrows:']]);
  const rest = [...LIST, '', '  │ Fern  │ near water     │', ...GRID.slice(5)];
  assert.deepEqual(textsOf(read(rest)), [[7, 8, ''], [9, 10, 'Plant:CressWhereitgrows:']], 'the end of its last row is not said again');
});

test('names without the line above them are names', () => {
  const tables = read(GRID.slice(1));
  assert.deepEqual(textsOf(tables).map(([, , text]) => text), textsOf(read(GRID)).map(([, , text]) => text));
  assert.deepEqual([...tables.tops], [[2, 0]]);
});
