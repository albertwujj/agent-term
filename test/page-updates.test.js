const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Terminal } = require('@xterm/xterm');
const { createHint, updatedPagesIn } = require('../src/page-updates');
const { createSightings, REPAINT_MS, SETTLE_MS } = require('../src/sightings');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const page = 'https://gerrit.example.com/c/platform/frameworks/base/+/1234567/comment/9f3c2d1a_77e0b1c4/';
const mark = (text, id = 1) => `\x1b]8;id=${id};${page}\x07${text}\x1b]8;;\x07`;
const make = (cols = 120) => new Terminal({ cols, rows: 20, scrollback: 500, allowProposedApi: true });
const write = (terminal, text) => new Promise((resolve) => terminal.write(text, resolve));
async function pages(text, cols) {
  const terminal = make(cols);
  await write(terminal, text);
  return updatedPagesIn(terminal).map(({ key }) => key);
}

test('the line is read plain, marked, after a bullet, and with a full stop', async () => {
  assert.deepEqual(await pages(`Page updated: ${page}\r\n`), [page]);
  assert.deepEqual(await pages(`\u23fa Page updated: ${mark(page)}\r\n`), [page]);
  assert.deepEqual(await pages(`  page updated: ${page}.\r\n`), [page]);
});

test('an address broken over rows is read whole, by the terminal or by the CLI', async () => {
  assert.deepEqual(await pages(`Page updated: ${page}\r\n`, 44), [page]);
  const first = 44 - '  Page updated: '.length;
  assert.deepEqual(await pages(`  Page updated: ${mark(page.slice(0, first))}\r\n  ${mark(page.slice(first, first + 42))}\r\n  ${mark(page.slice(first + 42))}\r\n`, 44), [page]);
  assert.deepEqual(await pages(`  Page updated:\r\n  ${mark(page)}\r\n`), [page]);
});

test('a page that is only mentioned, and the line in a sentence or a prompt, are none', async () => {
  assert.deepEqual(await pages(`See ${page}\r\nI print Page updated: ${page}\r\n> Page updated: ${page}\r\n`), []);
  assert.deepEqual(await pages(`Page updated: ${page} and more\r\nPage updated: <url>\r\nPage updated:\r\n`), []);
});

test('the hint is seen over two pieces of output', () => {
  const hints = createHint();
  assert.equal(hints('Page\x1b[1Cupda'), false);
  assert.equal(hints('ted: x'), true);
  assert.equal(hints('more'), false);
});

function watch(cols) {
  const terminal = make(cols);
  const printed = [];
  const sightings = createSightings({
    terminal, find: (start) => updatedPagesIn(terminal, start), onPrinted: (key, { first }) => printed.push(first),
  });
  return { terminal, printed, sightings, async out(text) { sightings.sighted(); await write(terminal, text); sightings.wrote(); } };
}

test('printed is told, printed again is told, drawn again is not', async () => {
  const { printed, out } = watch();
  await out(`Page updated: ${page}\r\n`);
  await sleep(SETTLE_MS + 200);
  assert.deepEqual(printed, [true]);
  await out(`\x1b[1A\x1b[2KPage updated: ${page}\r\n`);
  await sleep(SETTLE_MS + 200);
  assert.deepEqual(printed, [true]);
  await out(`Page updated: ${page}\r\n`);
  await sleep(SETTLE_MS + 200);
  assert.deepEqual(printed, [true, false]);
});

test('a copy more after a change of size is not told, and one printed later is', async () => {
  const { terminal, printed, sightings, out } = watch();
  await out(`Page updated: ${page}\r\n`);
  await sleep(SETTLE_MS + 200);
  terminal.resize(100, 20);
  sightings.resized();
  await out(`Page updated: ${page}\r\n`);
  await sleep(REPAINT_MS + SETTLE_MS + 200);
  assert.deepEqual(printed, [true]);
  await out(`Page updated: ${page}\r\n`);
  await sleep(SETTLE_MS + 200);
  assert.deepEqual(printed, [true, false]);
});
