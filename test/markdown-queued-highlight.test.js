// The words a comment is about, driving the REAL src/markdown-viewer.js in
// jsdom. The comment being written wears the full yellow and a queued one a
// faint one, so two selections in one block are told apart; a queued mark
// under the pointer lifts its own words to the full yellow, which pairs a
// mark with its words when several rest under one block.

const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
  pretendToBeVisual: true,
});
global.window = dom.window;
global.document = dom.window.document;
global.requestAnimationFrame = dom.window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
global.cancelAnimationFrame = dom.window.cancelAnimationFrame = (id) => clearTimeout(id);
dom.window.matchMedia = dom.window.matchMedia || (() => ({
  matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
}));
if (!dom.window.CSS) dom.window.CSS = { escape: (s) => s };
if (!dom.window.CSS.highlights) dom.window.CSS.highlights = new Map();
// Keeps its ranges, so a test can read what a highlight covers.
dom.window.Highlight = class { constructor(...ranges) { this.ranges = ranges; } };
dom.window.Range.prototype.getClientRects = dom.window.Range.prototype.getClientRects
  || (() => [{ width: 10, height: 10, left: 0, right: 10, top: 0, bottom: 10 }]);
dom.window.Range.prototype.getBoundingClientRect = dom.window.Range.prototype.getBoundingClientRect
  || (() => ({ width: 10, height: 10, left: 0, right: 10, top: 0, bottom: 10 }));

const { createMarkdownViewer } = require('../src/markdown-viewer');

const PROMPT = 'In this project. Reuse matching clones. On macOS, run npm ci in the checkout.';
const disk = ['# Queued highlight', '', PROMPT, '', 'A plain paragraph.'].join('\n');
const noop = () => {};
const viewer = createMarkdownViewer({
  readMarkdownFile: async () => ({ success: true, path: '/fake/doc.md', content: disk, mtimeMs: 1, size: disk.length }),
  statMarkdownFile: async () => ({ success: true, mtimeMs: 1, size: disk.length }),
  submitMarkdownThreads: async () => ({ success: true, data: { version: 1, turn: 0, threads: [] } }),
  preflightMarkdownRunbook: async () => ({ runbook: '/fake/agent-threads/md/user-intent.md' }),
  readMarkdownThreads: async () => ({ success: true, data: { version: 1, turn: 0, threads: [] } }),
  addMarkdownThreadMessage: async () => ({ success: true, data: { version: 1, turn: 0, threads: [] } }),
  writeMarkdownFile: async () => ({ success: true, path: '/fake/doc.md', mtimeMs: 1, size: 0 }),
  showToast: noop,
  openURL: noop,
  openDocPath: noop,
  getTerminalMetrics: () => ({ cols: 80, rows: 24, cellWidth: 8, cellHeight: 16 }),
  focusTerminal: noop,
  openSearchBar: noop,
  closeSearchBar: noop,
  getSearchState: () => ({ isOpen: false }),
  onClose: noop,
  platform: 'darwin',
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const primary = () => document.querySelector('.md-viewer-body');
const find = (sel) => primary().querySelector(sel);
const click = (el) => el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
const key = (k) => document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: k }));
const block = (text) => Array.from(primary().querySelectorAll('[data-md-anchor-id]')).find((b) => b.textContent.includes(text));
// Each highlight's words, once per page copy (both copies carry every block).
const words = (name) => [...new Set((dom.window.CSS.highlights.get(name)?.ranges || []).map((r) => r.toString()))];
const strong = () => words('md-comment-selection');
const faint = () => words('md-queued-selection');
const mark = (text) => Array.from(primary().querySelectorAll('.md-queued-comment-mark')).find((m) => m.textContent.trim() === text);
const pointer = (el, type) => el.dispatchEvent(new dom.window.MouseEvent(type, { bubbles: false }));

async function commentOnWords(text, chosen, body) {
  const node = Array.from(block(text).childNodes).find((n) => n.nodeType === 3 && n.textContent.includes(chosen));
  const at = node.textContent.indexOf(chosen);
  const range = document.createRange();
  range.setStart(node, at);
  range.setEnd(node, at + chosen.length);
  const selection = dom.window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  primary().dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true }));
  await sleep(10);
  key('c');
  await sleep(20);
  const box = find('.md-comment-card textarea');
  box.value = body;
  box.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
}

let passed = 0;
let failed = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}  ${JSON.stringify(actual)} ≠ ${JSON.stringify(expected)}`); }
}

async function run() {
  await viewer.open({ filePath: '/fake/doc.md' });
  await sleep(60);

  await commentOnWords('Reuse matching', 'Reuse matching clones.', 'what is this for?');
  check('the words being written about wear the full yellow', [strong(), faint()], [['Reuse matching clones.'], []]);

  // A second selection queues the first draft.
  await commentOnWords('Reuse matching', 'On macOS, run npm ci', 'for');
  check('a queued comment\'s words go faint, the new one is full',
    [strong(), faint()], [['On macOS, run npm ci'], ['Reuse matching clones.']]);

  pointer(mark('what is this for?'), 'mouseenter');
  check('a queued mark under the pointer lifts its own words',
    [strong(), faint()], [['On macOS, run npm ci', 'Reuse matching clones.'], []]);
  pointer(mark('what is this for?'), 'mouseleave');
  check('and they fade again when it leaves', [strong(), faint()], [['On macOS, run npm ci'], ['Reuse matching clones.']]);

  // Click away: both queued under one block, both faint.
  click(block('Queued highlight'));
  await sleep(20);
  key('Escape');
  await sleep(20);
  check('with nothing open every queued comment is faint',
    [strong(), faint().sort()], [[], ['On macOS, run npm ci', 'Reuse matching clones.']]);

  pointer(mark('for'), 'mouseenter');
  check('of two marks under one block, the hovered one lifts only its words',
    [strong(), faint()], [['On macOS, run npm ci'], ['Reuse matching clones.']]);

  // Reopening the hovered mark takes it away under the pointer, with no
  // mouseleave: its words stay full as the composer's, the rest stay faint.
  click(mark('for'));
  await sleep(20);
  check('a reopened mark\'s words are the full yellow of its composer',
    [strong(), faint()], [['On macOS, run npm ci'], ['Reuse matching clones.']]);
  key('Escape');
  await sleep(20);
  check('put back by Esc, it is faint again with nothing under the pointer',
    [strong(), faint().sort()], [[], ['On macOS, run npm ci', 'Reuse matching clones.']]);

  viewer.close();
  console.log(`\n--- Results: ${passed} passed, ${failed} failed ---`);
  process.exit(failed ? 1 : 0);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
