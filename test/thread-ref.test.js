// A document thread's reference (src/thread-ref.js) and the numbers behind
// it (src/thread-ref-index.js): what counts as a reference in a row of the
// terminal, and one counter for the app that survives a restart, is safe
// between windows, and follows a document that moves.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { THREAD_REF_SOURCE, threadRefText, threadRefNumber, findThreadRefs } = require('../src/thread-ref');
const { threadRefDir, claimThreadRef, readThreadRef, keepThreadRefs, numberThreads } = require('../src/thread-ref-index');

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`PASS ${name}`);
}
const numbers = (text) => findThreadRefs(text).map((r) => r.number);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'thread-refs-'));

check('a reference is the word, a colon and a number', () => {
  assert.strictEqual(threadRefText(14), 'anchor:14');
  assert.deepStrictEqual(findThreadRefs('  anchor:14  "retry budget": per request?'), [{ number: 14, start: 2, end: 11 }]);
  assert.deepStrictEqual(numbers('On anchor:3 and anchor:120, see below.'), [3, 120]);
});

check('it reads as one in prose, in brackets, in code marks and at a sentence\'s end', () => {
  assert.deepStrictEqual(numbers('(anchor:7)'), [7]);
  assert.deepStrictEqual(numbers('`anchor:7`'), [7]);
  assert.deepStrictEqual(numbers('settled in anchor:7.'), [7]);
  assert.deepStrictEqual(numbers('anchor:7, anchor:8; anchor:9'), [7, 8, 9]);
  assert.deepStrictEqual(numbers('⏺ anchor:7 — which one?'), [7]);
});

check('and is not found inside something longer', () => {
  for (const text of [
    'anchor:', 'anchor:0', 'anchor:x', 'anchor: 7', 'Anchor:7',
    'myanchor:7', 'page.html#anchor:7', 'css/anchor:7', 'a.anchor:7', 'position-anchor:7', 'x:anchor:7',
    'anchor:7:8', 'anchor:7px', 'anchor:7.5', 'anchor:7-9', 'anchor:1234567890',
  ]) assert.deepStrictEqual(numbers(text), [], text);
  // The source is one pattern for the terminal's rows too.
  assert.ok(new RegExp(THREAD_REF_SOURCE, 'g').test('see anchor:41'));
});

check('a thread\'s number is a positive whole number or nothing', () => {
  assert.strictEqual(threadRefNumber(14), 14);
  for (const value of [0, -1, 1.5, '14', null, undefined, NaN]) assert.strictEqual(threadRefNumber(value), null);
});

check('numbers are one sequence across documents', () => {
  const dir = tmp();
  assert.strictEqual(claimThreadRef(dir, { doc: '/a/plan.md', thread: 't1' }), 1);
  assert.strictEqual(claimThreadRef(dir, { doc: '/a/plan.md', thread: 't2' }), 2);
  assert.strictEqual(claimThreadRef(dir, { doc: '/b/notes.md', thread: 't3' }), 3);
  assert.strictEqual(claimThreadRef(dir, { doc: '/a/plan.md', thread: 't4' }), 4);
  assert.deepStrictEqual(readThreadRef(dir, 3), { doc: '/b/notes.md', thread: 't3' });
  assert.deepStrictEqual(readThreadRef(dir, 4), { doc: '/a/plan.md', thread: 't4' });
  assert.strictEqual(readThreadRef(dir, 5), null);
  assert.strictEqual(readThreadRef(dir, 'x'), null);
});

check('the counter is on disk: another process goes on from it', () => {
  const dir = tmp();
  claimThreadRef(dir, { doc: '/a/plan.md', thread: 't1' });
  claimThreadRef(dir, { doc: '/a/plan.md', thread: 't2' });
  const other = execFileSync(process.execPath, ['-e', `
    const { claimThreadRef } = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'thread-ref-index.js'))});
    process.stdout.write(String(claimThreadRef(${JSON.stringify(dir)}, { doc: '/c/other.md', thread: 't9' })));
  `], { encoding: 'utf8' });
  assert.strictEqual(other, '3');
  assert.strictEqual(claimThreadRef(dir, { doc: '/a/plan.md', thread: 't3' }), 4);
  assert.deepStrictEqual(readThreadRef(dir, 3), { doc: '/c/other.md', thread: 't9' });
});

check('a counter file that is behind or gone costs no number twice', () => {
  const dir = tmp();
  for (let i = 0; i < 3; i += 1) claimThreadRef(dir, { doc: '/a/plan.md', thread: `t${i}` });
  fs.writeFileSync(path.join(dir, 'next'), '1'); // a window that read it early
  assert.strictEqual(claimThreadRef(dir, { doc: '/a/plan.md', thread: 'late' }), 4);
  fs.rmSync(path.join(dir, 'next'));
  assert.strictEqual(claimThreadRef(dir, { doc: '/a/plan.md', thread: 'later' }), 5);
});

check('a send numbers the threads that have none, and only those', () => {
  const dir = tmp();
  const threads = [{ id: 't1' }, { id: 't2', ref: 40 }, { id: 't3' }];
  assert.strictEqual(numberThreads(dir, '/a/plan.md', threads), true);
  assert.deepStrictEqual(threads.map((t) => t.ref), [1, 40, 2]);
  assert.strictEqual(numberThreads(dir, '/a/plan.md', threads), false);
  assert.deepStrictEqual(readThreadRef(dir, 2), { doc: '/a/plan.md', thread: 't3' });
});

check('a number that cannot be claimed leaves the thread without one, and the send goes on', () => {
  const blocked = path.join(tmp(), 'a-file');
  fs.writeFileSync(blocked, 'not a folder');
  const threads = [{ id: 't1' }];
  assert.strictEqual(numberThreads(path.join(blocked, 'refs'), '/a/plan.md', threads), false);
  assert.strictEqual(threads[0].ref, undefined);
});

check('a document that moved has its numbers follow it when it is next read', () => {
  const dir = tmp();
  const threads = [{ id: 't1' }, { id: 't2' }];
  numberThreads(dir, '/a/plan.md', threads);
  keepThreadRefs(dir, '/a/renamed.md', threads);
  assert.deepStrictEqual(readThreadRef(dir, 1), { doc: '/a/renamed.md', thread: 't1' });
  assert.deepStrictEqual(readThreadRef(dir, 2), { doc: '/a/renamed.md', thread: 't2' });
});

check('a store from elsewhere has its numbers taken up where they are free', () => {
  const dir = tmp();
  claimThreadRef(dir, { doc: '/a/plan.md', thread: 'mine' }); // 1
  keepThreadRefs(dir, '/b/brought.md', [{ id: 'theirs-1', ref: 1 }, { id: 'theirs-7', ref: 7 }, { id: 'unnumbered' }]);
  // 1 is another thread's here and stays so; 7 was free.
  assert.deepStrictEqual(readThreadRef(dir, 1), { doc: '/a/plan.md', thread: 'mine' });
  assert.deepStrictEqual(readThreadRef(dir, 7), { doc: '/b/brought.md', thread: 'theirs-7' });
  // And the counter goes round what is taken.
  for (let n = 2; n <= 6; n += 1) assert.strictEqual(claimThreadRef(dir, { doc: '/a/plan.md', thread: `t${n}` }), n);
  assert.strictEqual(claimThreadRef(dir, { doc: '/a/plan.md', thread: 't8' }), 8);
});

check('the records are in the app\'s data folder unless a test names another', () => {
  assert.strictEqual(threadRefDir('/data', {}), path.join('/data', 'thread-refs'));
  assert.strictEqual(threadRefDir('/data', { AGENT_TERM_THREAD_REFS_DIR: '/tmp/refs' }), '/tmp/refs');
});

console.log(`thread-ref: ${passed} checks passed`);
