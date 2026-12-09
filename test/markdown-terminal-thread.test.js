// A thread the agent took to the terminal, in the REAL src/markdown-viewer.js
// under jsdom: its row in the document is the way to the passage in the
// terminal and says nothing twice, and a reference pressed in the terminal
// shows its thread (viewer.showThread). The terminal's side, and the two
// together in the app, are test/e2e/md-terminal-thread.mjs.

const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { pretendToBeVisual: true });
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
  || (() => ({ width: 10, height: 10, left: 0, right: 10, top: 0, bottom: 10 }));

const { createMarkdownViewer } = require('../src/markdown-viewer');
const { mergeStoreWithJournal } = require('../src/agent-journal');

const FIXTURE = [
  '# Launch plan',
  '',
  'The retry budget is three attempts.',
  '',
  'The fallback covers the offline case.',
  '',
  'The rollout is staged over a week.',
  '',
  'The limit is counted per tenant.',
  '',
  'Nothing is attached to this paragraph.',
].join('\n');

// The store as main writes it and the journal as the agent appends to it,
// merged as every reader merges them.
const raw = {
  version: 1,
  turn: 3,
  threads: [
    { id: 't-asked', ref: 14, anchor: { snippet: 'The retry budget is three attempts.' }, anchor_status: 'ok',
      messages: [{ author: 'user', body: 'Per request or per session?', ts: 10, turn: 3 }] },
    { id: 't-settled', ref: 9, anchor: { snippet: 'The fallback covers the offline case.' }, anchor_status: 'ok',
      messages: [{ author: 'user', body: 'Do we still need this?', ts: 1, turn: 1 }] },
    // Sent before threads were numbered.
    { id: 't-unnumbered', anchor: { snippet: 'The rollout is staged over a week.' }, anchor_status: 'ok',
      messages: [{ author: 'user', body: 'Why a week?', ts: 11, turn: 3 }] },
    { id: 't-shown', ref: 21, anchor: { snippet: 'The limit is counted per tenant.' }, anchor_status: 'ok',
      messages: [{ author: 'user', body: 'Show me the change.', ts: 12, turn: 3 }] },
  ],
};
const journal = [
  { thread: 't-settled', status: 'asked', ts: 2, turn: 1 },
  { thread: 't-settled', body: 'Kept: it is the only offline path.', status: 'resolved', ts: 3, turn: 1 },
  { thread: 't-asked', status: 'asked', ts: 20, turn: 3 },
  { thread: 't-unnumbered', body: 'Two reasons, laid out there.', ts: 21, turn: 3 },
  { thread: 't-unnumbered', status: 'asked', ts: 22, turn: 3 },
  // Something shown there, with nothing asked: the reply carries the way to it.
  { thread: 't-shown', body: 'Tightened it; the diff is there.', via: 'terminal', ts: 30, turn: 3 },
  { thread: 't-shown', status: 'resolved', ts: 31, turn: 3 },
];
const store = mergeStoreWithJournal(raw, journal);

const noop = () => {};
const reveals = [];
let inTerminal = true; // the reference is still in the terminal's output
const toasts = [];
const viewer = createMarkdownViewer({
  terminalRefs: { reveal: (number) => { reveals.push(number); return inTerminal; } },
  readMarkdownFile: async () => ({ success: true, path: '/fake/plan.md', content: FIXTURE, mtimeMs: 1, size: FIXTURE.length }),
  statMarkdownFile: async () => ({ success: true, mtimeMs: 1, size: FIXTURE.length }),
  submitMarkdownThreads: async () => ({ success: true, data: store }),
  preflightMarkdownRunbook: async () => ({ runbook: '/fake/agent-threads/md/user-intent.md' }),
  readMarkdownThreads: async () => ({ success: true, data: store }),
  addMarkdownThreadMessage: async () => ({ success: true, data: store }),
  writeMarkdownFile: async () => ({ success: false }),
  showToast: (message) => { toasts.push(String(message)); },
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
const row = (id) => primary().querySelector(`[data-md-keep-key="thread:${id}"]`);
const messages = (id) => Array.from(row(id).querySelectorAll('.md-thread-msg')).map((el) => el.textContent);
const click = (el) => el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail !== undefined ? `  ${JSON.stringify(detail)}` : ''}`); }
}

async function run() {
  await viewer.open({ filePath: '/fake/plan.md' });
  await sleep(60);

  // --- the thread the agent is asking about in the terminal ---
  const asked = row('t-asked');
  check('a thread asked about in the terminal shows its card, as any thread that needs the user does',
    !!asked && asked.classList.contains('md-thread-card'), asked && asked.className);
  check('the agent\'s message is the way there and no words of its own',
    messages('t-asked').join('|') === 'Per request or per session?|agentAsked in the terminal', messages('t-asked'));
  const way = asked.querySelector('.md-thread-via');
  check('it is a button, marked as waiting on the user', way.tagName === 'BUTTON' && way.classList.contains('waiting')
    && way.title === 'Show anchor:14 in the terminal', [way.tagName, way.className, way.title]);
  click(way);
  await sleep(20);
  check('pressed, the terminal is asked for the thread\'s reference', reveals.join() === '14', reveals);
  check('and the card stays open under the press', !!row('t-asked') && row('t-asked').classList.contains('md-thread-card') && toasts.length === 0, toasts);

  inTerminal = false;
  click(row('t-asked').querySelector('.md-thread-via'));
  await sleep(20);
  check('output that is gone is said, by the reference', toasts.join('|') === 'anchor:14 is not in the terminal\'s output', toasts);
  inTerminal = true;
  toasts.length = 0;
  reveals.length = 0;

  // --- a thread with no number, and words with the way ---
  const plain = row('t-unnumbered').querySelector('.md-thread-via');
  check('a thread sent before threads were numbered has the words and no button', plain.tagName === 'SPAN', plain.tagName);
  check('words the agent did give come before them', messages('t-unnumbered').join('|') === 'Why a week?|agentTwo reasons, laid out there.|agentAsked in the terminal', messages('t-unnumbered'));

  // --- a reference pressed in the terminal: its thread, opened ---
  check('a settled thread rests as a line', row('t-settled').classList.contains('md-thread-resolved-line'), row('t-settled').className);
  const shown = await viewer.showThread({ filePath: '/fake/plan.md', threadId: 't-settled' });
  await sleep(30);
  const settled = row('t-settled');
  check('shown from its reference, its card opens', shown === true && settled.classList.contains('md-thread-card'), [shown, settled.className]);
  check('with the way back and the outcome the agent recorded',
    messages('t-settled').join('|') === 'Do we still need this?|agentAsked in the terminal|agentKept: it is the only offline path.', messages('t-settled'));
  check('and is marked for a moment', settled.classList.contains('md-thread-shown'));
  check('the way back of a settled thread is not counted as waiting', !settled.querySelector('.md-thread-via').classList.contains('waiting'));
  click(settled.querySelector('.md-thread-via'));
  check('and still leads to the passage', reveals.join() === '9', reveals);

  // --- something shown in the terminal, with nothing asked ---
  check('a thread shown something rests as a line: it needs nothing from the user', row('t-shown').classList.contains('md-thread-resolved-line'), row('t-shown').className);
  reveals.length = 0;
  await viewer.showThread({ filePath: '/fake/plan.md', threadId: 't-shown' });
  await sleep(30);
  check('its reply has the way to what was shown, in those words',
    messages('t-shown').join('|') === 'Show me the change.|agentTightened it; the diff is there. Shown in the terminal', messages('t-shown'));
  const shownWay = row('t-shown').querySelector('.md-thread-via');
  check('a button that waits on nobody', shownWay.tagName === 'BUTTON' && !shownWay.classList.contains('waiting')
    && shownWay.title === 'Show anchor:21 in the terminal', [shownWay.tagName, shownWay.className, shownWay.title]);
  click(shownWay);
  check('and leads to the passage as a question\'s does', reveals.join() === '21', reveals);

  const again = await viewer.showThread({ filePath: '/fake/plan.md', threadId: 't-asked' });
  await sleep(30);
  check('a thread already open is shown where it is', again === true && row('t-asked').classList.contains('md-thread-shown'));
  // The rows are built again by every render of the threads (the band
  // coming up is one), and the mark has to be on the new row.
  const first = row('t-asked');
  viewer.hide();
  viewer.toggle();
  await sleep(30);
  check('the mark is on the row a later render builds', row('t-asked') !== first && row('t-asked').classList.contains('md-thread-shown'),
    [row('t-asked') !== first, row('t-asked').className]);

  check('a thread is shown in the column, where the terminal is beside it', viewer.isColumnView());
  const gone = await viewer.showThread({ filePath: '/fake/plan.md', threadId: 't-nowhere' });
  // In a view the notice is the view's (the window's are under it).
  const said = Array.from(document.querySelectorAll('.md-full-view-toast')).map((el) => el.textContent);
  check('a thread that is no longer with the document is said to be gone', gone === false
    && said.join('|') === 'That comment is no longer with this document', [gone, said, toasts]);

  console.log(`\n--- Results: ${passed} passed, ${failed} failed ---`);
  process.exit(failed ? 1 : 0);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
