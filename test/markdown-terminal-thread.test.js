// A thread the agent took to the terminal, in the REAL src/markdown-viewer.js
// under jsdom: its row in the document is the way to the passage in the
// terminal and says nothing twice, says the passage is coming until the
// agent has printed it, and a reference pressed in the terminal shows its
// thread (viewer.showThread). The terminal's side, and the two together in
// the app, are test/e2e/md-terminal-thread.mjs.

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
    { id: 't-there', ref: 14, anchor: { snippet: 'The retry budget is three attempts.' }, anchor_status: 'ok',
      messages: [{ author: 'user', body: 'Per request or per session?', ts: 10, turn: 3 }] },
    { id: 't-settled', ref: 9, anchor: { snippet: 'The fallback covers the offline case.' }, anchor_status: 'ok',
      messages: [{ author: 'user', body: 'Do we still need this?', ts: 1, turn: 1 }] },
    // Sent before threads were numbered.
    { id: 't-unnumbered', anchor: { snippet: 'The rollout is staged over a week.' }, anchor_status: 'ok',
      messages: [{ author: 'user', body: 'Why a week?', ts: 11, turn: 3 }] },
    { id: 't-shown', ref: 21, anchor: { snippet: 'The limit is counted per tenant.' }, anchor_status: 'ok',
      messages: [{ author: 'user', body: 'Show me the change.', ts: 12, turn: 3 }] },
    { id: 't-sent', ref: 22, anchor: { snippet: 'Nothing is attached to this paragraph.' }, anchor_status: 'ok',
      messages: [{ author: 'user', body: 'Attach something?', ts: 13, turn: 3 }] },
  ],
};
// The agent's replies (contract.md): the way to the terminal, with or
// without words of its own, and, for a talk settled there, the outcome
// after it.
const journal = [
  { thread: 't-settled', via: 'terminal', ts: 2, turn: 1 },
  { thread: 't-settled', body: 'Kept: it is the only offline path.', ts: 3, turn: 1 },
  { thread: 't-there', via: 'terminal', ts: 20, turn: 3 },
  { thread: 't-unnumbered', body: 'Two reasons, laid out there.', via: 'terminal', ts: 21, turn: 3 },
  { thread: 't-shown', body: 'Tightened it; the diff is there.', via: 'terminal', ts: 30, turn: 3 },
];
const store = mergeStoreWithJournal(raw, journal);

const noop = () => {};
const reveals = [];
let inTerminal = true; // the reference is still in the terminal's output
const toasts = [];
// What the window knows of its terminal (renderer.js, terminalPassages):
// when the agent's work under way began, and when each reference arrived.
let known = { workingSince: 0, arrived: {} };
const viewer = createMarkdownViewer({
  terminalRefs: { reveal: (number) => { reveals.push(number); return inTerminal; }, passages: () => known },
  agentWorking: () => false,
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

  // --- a thread the agent took to the terminal ---
  check('a thread answered in the terminal rests as a line, saying where',
    row('t-there').classList.contains('md-thread-resolved-line') && /Per request or per session\?\s*agent\s*in the terminal/.test(row('t-there').textContent),
    [row('t-there').className, row('t-there').textContent]);
  check('a thread the agent has not answered yet rests as its waiting line', row('t-sent').classList.contains('md-thread-waiting-line'), row('t-sent').className);
  click(row('t-there'));
  await sleep(20);
  check('opened, the agent\'s message is the way there and no words of its own',
    messages('t-there').join('|') === 'Per request or per session?|agentIn the terminal', messages('t-there'));
  const way = row('t-there').querySelector('.md-thread-via');
  check('it is a button', way.tagName === 'BUTTON' && way.title === 'Show anchor:14 in the terminal', [way.tagName, way.title]);
  click(way);
  await sleep(20);
  check('pressed, the terminal is asked for the thread\'s reference', reveals.join() === '14', reveals);
  check('and the card stays open under the press', !!row('t-there') && row('t-there').classList.contains('md-thread-card') && toasts.length === 0, toasts);

  inTerminal = false;
  click(row('t-there').querySelector('.md-thread-via'));
  await sleep(20);
  check('output that is gone is said, by the reference', toasts.join('|') === 'anchor:14 is not in the terminal\'s output', toasts);
  // The agent wrote the reply (ts 20) before it printed what it says: while
  // it is at work the row says the passage is coming, and leads nowhere.
  const via = (id) => row(id).querySelector('.md-thread-via');
  const terminalIs = async (next) => { known = next; viewer.terminalPassagesChanged(); await sleep(40); };
  toasts.length = 0;
  reveals.length = 0;
  await terminalIs({ workingSince: 15, arrived: {} });
  check('a passage the agent has yet to print is said to be coming',
    via('t-there').tagName === 'SPAN' && via('t-there').textContent === 'Coming in the terminal'
      && via('t-there').classList.contains('md-thread-via-coming') && via('t-there').title === 'anchor:14 is not in the terminal yet',
    [via('t-there').tagName, via('t-there').textContent, via('t-there').title]);
  click(via('t-there'));
  await sleep(20);
  check('and is not a way yet', reveals.length === 0 && toasts.length === 0, [reveals, toasts]);
  // The user sent their word at 10: a reference printed at 5 was for an
  // earlier reply on the thread.
  await terminalIs({ workingSince: 15, arrived: { 14: 5 } });
  check('a reference printed before the user sent their word is not this passage',
    via('t-there').textContent === 'Coming in the terminal', via('t-there').textContent);
  await terminalIs({ workingSince: 15, arrived: { 14: 5, 9: 26 } });
  check('nor is another thread\'s reference', via('t-there').textContent === 'Coming in the terminal', via('t-there').textContent);
  await terminalIs({ workingSince: 15, arrived: { 14: 26 } });
  check('printed, the row is the way there',
    via('t-there').tagName === 'BUTTON' && via('t-there').textContent === 'In the terminal' && via('t-there').title === 'Show anchor:14 in the terminal',
    [via('t-there').tagName, via('t-there').textContent]);
  // Printed first and replied to after is the same: nothing to wait for.
  await terminalIs({ workingSince: 15, arrived: { 14: 18 } });
  check('printed before the reply was written, it is the way from the start', via('t-there').tagName === 'BUTTON', via('t-there').tagName);
  // A reply from before the work under way is not waited for again.
  await terminalIs({ workingSince: 25, arrived: {} });
  check('a reply from before the work under way is not waited for', via('t-there').tagName === 'BUTTON', via('t-there').tagName);
  // The agent stopped without printing it: the row is plain, and says so
  // when pressed.
  await terminalIs({ workingSince: 0, arrived: {} });
  check('once the agent stops, nothing is coming', via('t-there').tagName === 'BUTTON' && via('t-there').textContent === 'In the terminal', via('t-there').textContent);
  click(via('t-there'));
  await sleep(20);
  check('and a press says it is not there', toasts.join('|') === 'anchor:14 is not in the terminal\'s output', toasts);
  inTerminal = true;
  toasts.length = 0;
  reveals.length = 0;

  // --- a thread with no number, and words with the way ---
  click(row('t-unnumbered'));
  await sleep(20);
  const plain = row('t-unnumbered').querySelector('.md-thread-via');
  check('a thread sent before threads were numbered has the words and no button', plain.tagName === 'SPAN', plain.tagName);
  check('words the agent did give come before them', messages('t-unnumbered').join('|') === 'Why a week?|agentTwo reasons, laid out there. In the terminal', messages('t-unnumbered'));

  // --- a reference pressed in the terminal: its thread, opened ---
  check('a settled thread rests as a line, with the outcome', row('t-settled').classList.contains('md-thread-resolved-line')
    && /Kept: it is the only offline path/.test(row('t-settled').textContent), row('t-settled').className);
  const shown = await viewer.showThread({ filePath: '/fake/plan.md', threadId: 't-settled' });
  await sleep(30);
  const settled = row('t-settled');
  check('shown from its reference, its card opens', shown === true && settled.classList.contains('md-thread-card'), [shown, settled.className]);
  check('with the way back and the outcome the agent recorded',
    messages('t-settled').join('|') === 'Do we still need this?|agentIn the terminal|agentKept: it is the only offline path.', messages('t-settled'));
  check('and is marked for a moment', settled.classList.contains('md-thread-shown'));
  click(settled.querySelector('.md-thread-via'));
  check('and still leads to the passage', reveals.join() === '9', reveals);

  // --- something shown in the terminal, with words ---
  reveals.length = 0;
  await viewer.showThread({ filePath: '/fake/plan.md', threadId: 't-shown' });
  await sleep(30);
  check('its reply has the way to what was shown, after its words',
    messages('t-shown').join('|') === 'Show me the change.|agentTightened it; the diff is there. In the terminal', messages('t-shown'));
  const shownWay = row('t-shown').querySelector('.md-thread-via');
  check('a button to the passage', shownWay.tagName === 'BUTTON' && shownWay.title === 'Show anchor:21 in the terminal', [shownWay.tagName, shownWay.title]);
  click(shownWay);
  check('and leads to it', reveals.join() === '21', reveals);

  const again = await viewer.showThread({ filePath: '/fake/plan.md', threadId: 't-there' });
  await sleep(30);
  check('a thread already open is shown where it is', again === true && row('t-there').classList.contains('md-thread-shown'));
  // The rows are built again by every render of the threads (the band
  // coming up is one), and the mark has to be on the new row.
  const first = row('t-there');
  viewer.hide();
  viewer.toggle();
  await sleep(30);
  check('the mark is on the row a later render builds', row('t-there') !== first && row('t-there').classList.contains('md-thread-shown'),
    [row('t-there') !== first, row('t-there').className]);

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
