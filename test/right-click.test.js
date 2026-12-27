// What a right-click takes of the text under the pointer (src/right-click.js). The
// rest of it is in the app: test/e2e/terminal-right-click.mjs in the window and
// test/e2e/chrome-panel-surface.mjs in Chrome's panel.
const test = require('node:test');
const assert = require('node:assert/strict');
const { tokenAt, trimTokenEdges } = require('../src/right-click');

test('punctuation around a word is not part of it', () => {
  for (const [token, word] of [
    ['path/to/file.js,', 'path/to/file.js'], ['"word"', 'word'], ['(see', 'see'], ['func()', 'func()'],
    ['[tag]', '[tag]'], ['./scripts', './scripts'], ['.env', '.env'], ['done!?', 'done'], ['...', ''],
  ]) assert.equal(trimTokenEdges(token), word, token);
});

test('a word is read whole over the rows it wraps on, and there is none beside the text', () => {
  const rows = [['see src/pan', false], ['el/server.j', true], ['s, please  ', true], ['next       ', false]];
  const buffer = { length: rows.length, getLine: (row) => rows[row] && { isWrapped: rows[row][1], translateToString: (trim) => (trim ? rows[row][0].trimEnd() : rows[row][0]) } };
  for (const [row, col] of [[0, 5], [1, 0], [2, 0]]) assert.equal(tokenAt(buffer, row, col), 'src/panel/server.js', `${row},${col}`);
  assert.equal(tokenAt(buffer, 3, 1), 'next');
  assert.equal(tokenAt(buffer, 0, 3), '');
  assert.equal(tokenAt(buffer, 3, 9), '');
});
