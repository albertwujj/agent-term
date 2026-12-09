// A sent edit shows the user's marks until the agent is done with it, then
// the page shows the document as written, driving the REAL
// src/markdown-viewer.js in jsdom.
//
// The agent replies as soon as it is ready, before or after its change
// (contract.md). A change on the page ends the marks at once. A reply
// while the agent is still at work leaves them, so a suggestion never goes
// before its change; when the turn ends, an edit the agent declined clears.
// A write elsewhere in the document leaves an edit's marks alone.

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
if (!dom.window.Highlight) dom.window.Highlight = class { constructor(...ranges) { this.ranges = ranges; } };
dom.window.Range.prototype.getClientRects = dom.window.Range.prototype.getClientRects
  || (() => [{ width: 10, height: 10, left: 0, right: 10, top: 0, bottom: 10 }]);
dom.window.Range.prototype.getBoundingClientRect = dom.window.Range.prototype.getBoundingClientRect

const { createMarkdownViewer } = require('../src/markdown-viewer');
const { mergeStoreWithJournal } = require('../src/agent-journal');

const MID = ['The agent applies this edit here.', 'The agent applies this edit now.'];
const FIRST = ['First paragraph stays put.', 'First paragraph moves on.'];
const LAST = 'Last paragraph stays as written.';
const source = (first, mid) => ['# Heading', first, mid, LAST].join('\n\n');
let doc = { content: source(FIRST[0], MID[0]), mtimeMs: 5 };
const edit = (id, snippet, marked) => ({
  id, anchor: { snippet, context: '', heading: 'Heading' }, anchor_status: 'ok',
  messages: [{ author: 'user', body: `[Edit]\n${marked}\n[/Edit]`, ts: 10, turn: 1 }],
});
const store = {
  version: 1,
  turn: 1,
  threads: [
    edit('t-mid', MID[0], 'The agent applies this edit <del>here</del><ins>now</ins>.'),
    edit('t-first', FIRST[0], 'First paragraph <del>stays put</del><ins>moves on</ins>.'),
    edit('t-last', LAST, 'Last paragraph stays <del>as written</del><ins>unchanged</ins>.'),
  ],
};
const journal = [];
let working = false;

const noop = () => {};
const viewer = createMarkdownViewer({
  readMarkdownFile: async () => ({ success: true, path: '/fake/doc.md', content: doc.content, mtimeMs: doc.mtimeMs, size: doc.content.length }),
  statMarkdownFile: async () => ({ success: true, mtimeMs: doc.mtimeMs, size: doc.content.length }),
  submitMarkdownThreads: async () => ({ success: true, data: mergeStoreWithJournal(store, journal) }),
  preflightMarkdownRunbook: async () => ({ runbook: '/fake/agent-threads/md/user-intent.md' }),
  readMarkdownThreads: async () => ({ success: true, data: mergeStoreWithJournal(store, journal) }),
  addMarkdownThreadMessage: async () => ({ success: true, data: mergeStoreWithJournal(store, journal) }),
  writeMarkdownFile: async () => ({ success: true, path: '/fake/doc.md', mtimeMs: doc.mtimeMs, size: 0 }),
  agentWorking: () => working,
  showToast: noop,
  openURL: noop,
  getTerminalMetrics: () => ({ cols: 80, rows: 24, cellWidth: 8, cellHeight: 16 }),
  focusTerminal: noop,
  openSearchBar: noop,
  closeSearchBar: noop,
  getSearchState: () => ({ isOpen: false }),
  onClose: noop,
  platform: 'darwin',
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const primary = () => document.querySelectorAll('.md-viewer-body')[0];
const find = (sel) => primary().querySelector(sel);
const shownText = (text) => Array.from(primary().querySelectorAll('p'))
  .some((p) => p.textContent.includes(text) && !p.closest('.md-pending-diff'));
// Is the block that starts with these words wearing its sent marks?
const marked = (start) => Array.from(primary().querySelectorAll('p.md-sealed'))
  .some((p) => p.textContent.startsWith(start));
const row = (id) => primary().querySelector(`[data-md-keep-key="thread:${id}"]`);
const isLine = (id) => !!row(id) && row(id).classList.contains('md-thread-resolved-line');
// One store poll, or one doc poll and its debounce.
const POLL = 1400;

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail !== undefined ? `  ${JSON.stringify(detail)}` : ''}`); }
}

async function run() {
  await viewer.open({ filePath: '/fake/doc.md' });
  await sleep(40);
  check('the sent edits show their marks in place', marked('The agent') && marked('First') && marked('Last'));

  // The change first, then its anchor and reply.
  doc = { content: source(FIRST[0], MID[1]), mtimeMs: 30 };
  await sleep(POLL);
  check('a change shows at once, before its reply', shownText(MID[1]));
  check('with no marks or box over it', !marked('The agent') && !find('.md-pending-diff.sent'));
  check('a write elsewhere leaves the other edits marked', marked('First') && marked('Last'));
  journal.push({ thread: 't-mid', anchor: { snippet: MID[1] }, ts: 31, turn: 1 });
  journal.push({ thread: 't-mid', body: 'Using "now": the sentence is about the present step.', ts: 32, turn: 1 });
  await sleep(POLL);
  check('its reply answers the thread, over the change', isLine('t-mid') && shownText(MID[1]));

  // The reply first, while the agent is still at work, then the change.
  working = true;
  viewer.agentWorkingChanged();
  journal.push({ thread: 't-first', body: 'Moving it on, as you marked.', ts: 40, turn: 1 });
  await sleep(POLL);
  check('a reply ahead of its change leaves the marks while the agent works', marked('First'));
  doc = { content: source(FIRST[1], MID[1]), mtimeMs: 50 };
  await sleep(POLL);
  check('the change replaces them when it lands', shownText(FIRST[1]) && !marked('First') && !find('.md-pending-diff.sent'));

  // A declined edit: the reply, and no change.
  journal.push({ thread: 't-last', body: 'Keeping "as written": it is the phrase the spec uses.', ts: 60, turn: 1 });
  await sleep(POLL);
  check('a declined edit keeps its marks while the agent works', marked('Last'));
  working = false;
  viewer.agentWorkingChanged();
  await sleep(100);
  check('and clears when the turn ends', !marked('Last') && shownText(LAST) && !find('.md-pending-diff.sent'));
  check('every thread answered, none waiting', !find('.md-thread-waiting-line') && ['t-mid', 't-first', 't-last'].every(isLine));

  viewer.close();
  console.log(`\n--- Results: ${passed} passed, ${failed} failed ---`);
  process.exit(failed ? 1 : 0);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
