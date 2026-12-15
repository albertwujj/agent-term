// A new answer stands as its card until the next Send, then folds into its
// block's history, driving the REAL src/markdown-viewer.js in jsdom.
//
// The agent replies as soon as it is ready (contract.md), so the answer is
// what you came back for. An unread answer in the latest round, one to a
// Send from this window or one that came while you were here, keeps its
// card; an answer already there when the window first read the document
// starts folded. A Send folds the round before.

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

const A = 'Alpha paragraph was answered before this window opened it.';
const B = 'Bravo paragraph gets a comment sent from here.';
const C = 'Charlie paragraph gets the next one.';
const content = ['# Fresh answers', A, B, C].join('\n\n');
const thread = (id, snippet, body, ts, turn) => ({
  id, anchor: { snippet, heading: 'Fresh answers' }, anchor_status: 'ok',
  messages: [{ author: 'user', body, ts, turn }],
});
const store = { version: 1, turn: 1, threads: [thread('ta', A, 'Is this still true?', 10, 1)] };
const journal = [{ thread: 'ta', body: 'Yes, still true.', ts: 11, turn: 1 }];
const merged = () => mergeStoreWithJournal(store, journal);

const noop = () => {};
const viewer = createMarkdownViewer({
  readMarkdownFile: async () => ({ success: true, path: '/fake/doc.md', content, mtimeMs: 5, size: content.length }),
  statMarkdownFile: async () => ({ success: true, mtimeMs: 5, size: content.length }),
  submitMarkdownThreads: async () => ({ success: true, data: merged() }),
  preflightMarkdownRunbook: async () => ({ runbook: '/fake/agent-threads/md/user-intent.md' }),
  readMarkdownThreads: async () => ({ success: true, data: merged() }),
  addMarkdownThreadMessage: async () => ({ success: true, data: merged() }),
  writeMarkdownFile: async () => ({ success: true, path: '/fake/doc.md', mtimeMs: 5, size: 0 }),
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
const click = (el) => el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
// What each thread shows as: its card, or its line in the block's history.
function shape(id) {
  const el = primary().querySelector(`[data-md-keep-key="thread:${id}"]`);
  if (!el) return null;
  if (el.classList.contains('md-thread-card')) return el.classList.contains('waiting') ? 'waiting card' : 'card';
  if (el.classList.contains('md-thread-resolved-line')) return 'line';
  if (el.classList.contains('md-thread-waiting-line')) return 'waiting';
  return el.className;
}
const shapes = () => ['ta', 'tb', 'tc'].map(shape).join();
const POLL = 1400;
// A Send from this window: the user's words stamped with the next turn.
function send(t) {
  store.turn += 1;
  t.messages[t.messages.length - 1].turn = store.turn;
  if (!store.threads.includes(t)) store.threads.push(t);
}

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail !== undefined ? `  ${JSON.stringify(detail)}` : ''}`); }
}

async function run() {
  await viewer.open({ filePath: '/fake/doc.md' });
  await sleep(40);
  check('an answer already there at open starts folded', shape('ta') === 'line', shapes());

  // A reply that comes while you are here, with no Send from this window:
  // one to a correction typed in the terminal, say.
  journal.push({ thread: 'ta', body: 'Corrected, as you said in the terminal.', ts: Date.now(), turn: store.turn });
  await sleep(POLL);
  check('an answer that comes while you are here stands as its card', shape('ta') === 'card', shapes());

  send(thread('tb', B, 'Say why.', 20));
  await sleep(POLL);
  check('a thread sent from here waits on the agent', shape('tb') === 'waiting', shapes());

  journal.push({ thread: 'tb', body: 'Because the step runs once per session.', ts: 21, turn: store.turn });
  await sleep(POLL);
  check('its answer stands as its card', shape('tb') === 'card', shapes());
  check('the answer before that Send folded with it', shape('ta') === 'line', shapes());

  send(thread('tc', C, 'And this one?', 30));
  await sleep(POLL);
  check('the next Send folds the answer before it', shape('tb') === 'line' && shape('tc') === 'waiting', shapes());

  journal.push({ thread: 'tc', body: 'This one stays.', ts: 31, turn: store.turn });
  await sleep(POLL);
  check('the new answer stands as its card', shape('tc') === 'card', shapes());

  click(primary().querySelector('[data-md-keep-key="thread:tc"]'));
  await sleep(20);
  check('a click folds it by hand', shape('tc') === 'line', shapes());
  journal.push({ thread: 'tb', title: 'unrelated', ts: 32, turn: store.turn });
  await sleep(POLL);
  check('and it stays folded through the next read', shape('tc') === 'line', shapes());
  click(primary().querySelector('[data-md-keep-key="thread:tc"]'));
  await sleep(20);
  check('its line opens it again', shape('tc') === 'card', shapes());

  viewer.close();
  await sleep(20);
  await viewer.open({ filePath: '/fake/doc.md' });
  await sleep(40);
  check('reopened in the same window, the round\'s answer still stands', shape('tc') === 'card' && shape('tb') === 'line', shapes());

  tcFollowUp();
  await sleep(POLL);
  // Opened by hand, it was open until this Send; now it waits on the agent
  // as its line, as a reply sent from its card does.
  check('a follow-up sends it back to the agent', shape('tc') === 'waiting', shapes());

  viewer.close();
  console.log(`\n--- Results: ${passed} passed, ${failed} failed ---`);
  process.exit(failed ? 1 : 0);
}

function tcFollowUp() {
  const tc = store.threads.find((t) => t.id === 'tc');
  tc.messages.push({ author: 'user', body: 'Why?', ts: 40 });
  send(tc);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
