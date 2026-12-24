// A passage of the output is found again in a terminal of another width.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Terminal } = require('@xterm/xterm');
const { describePassage, findPassage } = require('../src/terminal-passage');

function terminalWith(cols, text) {
  const terminal = new Terminal({ cols, rows: 20, scrollback: 1000, allowProposedApi: true });
  return new Promise((resolve) => terminal.write(text, () => resolve(terminal)));
}
// The text of a range of cells, without the breaks of a width.
function textOf(terminal, { start, end }) {
  let text = '';
  for (let row = start.row; row <= end.row; row += 1) {
    text += terminal.buffer.active.getLine(row).translateToString(true, row === start.row ? start.column : 0, row === end.row ? end.column : terminal.cols);
  }
  return text.replace(/\s+/g, '');
}
const rowWith = (terminal, text, nth = 0) => {
  const rows = [];
  for (let y = 0; y < terminal.buffer.active.length; y += 1) if (terminal.buffer.active.getLine(y).translateToString(true).includes(text)) rows.push(y);
  return rows.at(nth);
};

test('found at another width, however the CLI broke its lines', async () => {
  const wide = await terminalWith(100, 'Before it.\r\n  The parser reads every byte twice, which is slow,\r\n  and 漢字 count as two cells.\r\nAfter it.');
  const text = 'reads every byte twice, which is slow,\n  and 漢字 count';
  const place = describePassage(wide, { text, row: 1 });
  const narrow = await terminalWith(20, 'Before it.\r\n  The parser reads\r\n  every byte twice,\r\n  which is slow, and\r\n  漢字 count as two\r\n  cells.\r\nAfter it.');
  const found = findPassage(narrow, place);
  assert.equal(textOf(narrow, found), text.replace(/\s+/g, ''));
  assert.deepEqual(found, { start: { row: 1, column: 13 }, end: { row: 4, column: 12 } });
  assert.equal(textOf(wide, findPassage(wide, place)), text.replace(/\s+/g, ''));
});

test('the same words elsewhere are told apart by what is around them, then by their order', async () => {
  const wide = await terminalWith(100, 'first: done\r\nsecond: done\r\nthird: done');
  const narrow = await terminalWith(20, 'x\r\nfirst: done\r\nsecond: done\r\nthird: done\r\nand more: done');
  for (const [row, name] of [[0, 'first'], [1, 'second'], [2, 'third']]) {
    const found = findPassage(narrow, describePassage(wide, { text: 'done', row }));
    assert.equal(found.start.row, rowWith(narrow, name), name);
  }
  const same = Array(60).fill('OK').join('\r\n');
  const [many, manyToo] = [await terminalWith(100, same), await terminalWith(20, same)];
  for (const row of [0, 30, 59]) assert.equal(findPassage(manyToo, describePassage(many, { text: 'OK', row })).start.row, row);
});

test('a passage that is not there is not found, and one of blanks has no place', async () => {
  const one = await terminalWith(40, 'some words');
  const other = await terminalWith(40, 'other text');
  assert.equal(findPassage(other, describePassage(one, { text: 'some words', row: 0 })), null);
  assert.equal(describePassage(one, { text: '  \n ', row: 0 }), null);
  assert.equal(findPassage(one, null), null);
});
