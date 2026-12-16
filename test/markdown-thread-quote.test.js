// A thread's card says what each of your messages was about once the agent
// has rewritten it, driving the REAL src/markdown-viewer.js in jsdom.
//
// The agent rewrites the passage a thread quotes and repoints the thread, so
// its highlight follows the new words; the conversation still argues with
// the old ones. Each send stamps the quote on the message it hands over
// (thread-drafts.js stampSend, as main does), and the card shows it above
// the message, the words gone struck (thread-quote.js).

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
  || (() => ({ width: 10, height: 10, left: 0, right: 10, top: 0, bottom: 10 }));

const { createMarkdownViewer } = require('../src/markdown-viewer');
const { mergeStoreWithJournal } = require('../src/agent-journal');
const { stampSend, setDraftReply } = require('../src/thread-drafts');

const S0 = 'Retries back off for three seconds before the second try.';
const S1 = 'Retries back off for five seconds before the second try.';
const S2 = 'Retries wait five seconds.';
const KEPT = 'A request that fails twice is reported.';
const GONE = 'Each retry is logged with its attempt number.';
const para = (s) => `${s} ${KEPT}`;
const doc = (s, logged) => ['# Retries', '', para(s), '', ...(logged ? [GONE, ''] : []), '## Timeouts', '',
  'A request times out after ten seconds.'].join('\n');
let disk = doc(S0, true);
let mtime = 1;

const store = { version: 1, turn: 0, threads: [] };
const journal = [];
const merged = () => mergeStoreWithJournal(store, journal);
// A Send from this window, stamped as main stamps it.
function send(id, body, anchor) {
  let t = store.threads.find((x) => x.id === id);
  if (!t) {
    t = { id, anchor: { heading: 'Retries', ...anchor }, anchor_status: 'ok', messages: [{ author: 'user', body, ts: Date.now() }] };
    store.threads.push(t);
  } else {
    setDraftReply(store, t, body);
  }
  stampSend(store, [id], journal);
}
// The agent's answer: the document written, the thread repointed, a reply.
function answer(id, body, repoint) {
  const ts = Date.now();
  if (repoint) journal.push({ thread: id, anchor: repoint, ts, turn: store.turn });
  journal.push({ thread: id, body, ts: ts + 1, turn: store.turn });
}

const noop = () => {};
const viewer = createMarkdownViewer({
  readMarkdownFile: async () => ({ success: true, path: '/fake/doc.md', content: disk, mtimeMs: mtime, size: disk.length }),
  statMarkdownFile: async () => ({ success: true, mtimeMs: mtime, size: disk.length }),
  submitMarkdownThreads: async () => ({ success: true, data: merged() }),
  preflightMarkdownRunbook: async () => ({ runbook: '/fake/agent-threads/md/user-intent.md' }),
  readMarkdownThreads: async () => ({ success: true, data: merged() }),
  addMarkdownThreadMessage: async () => ({ success: true, data: merged() }),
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

const POLL = 1600; // the 1s poll, the 250ms debounce, and slack
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const primary = () => document.querySelectorAll('.md-viewer-body')[0];
const click = (el) => el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
const row = (id) => primary().querySelector(`[data-md-keep-key="thread:${id}"]`);
// The card's quotes, each as [message index, text, struck words].
function quotes(id) {
  const card = row(id);
  if (!card || !card.classList.contains('md-thread-card')) return null;
  return Array.from(card.querySelectorAll('.md-thread-quote')).map((q) => [
    Number(q.closest('[data-md-message-index]').getAttribute('data-md-message-index')),
    q.textContent,
    Array.from(q.querySelectorAll('del')).map((d) => d.textContent).join('|'),
  ]);
}
async function openCard(id) {
  if (row(id) && !row(id).classList.contains('md-thread-card')) click(row(id));
  await sleep(20);
}

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail !== undefined ? `  ${JSON.stringify(detail)}` : ''}`); }
}

async function run() {
  send('sel', 'Is three seconds enough?', { snippet: S0, context: para(S0) });
  send('kept', 'Say who it is reported to.', { snippet: KEPT, context: para(S0) });
  send('gone', 'Is this needed?', { snippet: GONE, wholeBlock: true });
  await viewer.open({ filePath: '/fake/doc.md' });
  await sleep(40);
  await openCard('sel');
  check('a thread whose words still read shows no quote', JSON.stringify(quotes('sel')) === '[]', quotes('sel'));

  // --- the agent rewrites the sentence and repoints the thread ---
  disk = doc(S1, false);
  mtime += 1;
  answer('sel', 'Five: the server restarts in four.', { snippet: S1 });
  answer('kept', 'To the job\'s owner, said in the Owners section.');
  answer('gone', 'No: dropped.');
  await sleep(POLL);
  await openCard('sel');
  check('the rewritten thread quotes the words it was about, the word gone struck',
    JSON.stringify(quotes('sel')) === JSON.stringify([[0, S0, 'three']]), quotes('sel'));
  const marked = dom.window.CSS.highlights.get('md-thread-anchor');
  const markedText = marked ? marked.ranges.map((r) => r.toString()).join('|') : '';
  check('while the highlight follows the new words', markedText.includes(S1), markedText);
  await openCard('kept');
  check('a thread on words the rewrite left shows no quote', JSON.stringify(quotes('kept')) === '[]', quotes('kept'));
  await openCard('gone');
  check('a thread whose block was deleted quotes it, nothing struck',
    JSON.stringify(quotes('gone')) === JSON.stringify([[0, GONE, '']]), quotes('gone'));

  // --- a follow-up on the new words, and a second rewrite ---
  send('sel', 'Now make it shorter.');
  check('the follow-up is stamped with the words the thread marked when sent',
    store.threads.find((t) => t.id === 'sel').messages[1].quote === S1);
  disk = doc(S2, false);
  mtime += 1;
  answer('sel', 'Shortened.', { snippet: S2 });
  await sleep(POLL);
  await openCard('sel');
  check('each message quotes the version it was written about',
    JSON.stringify(quotes('sel')) === JSON.stringify([[0, S0, 'back off for three|before the second try.'],
      [2, S1, 'back off for|before the second try.']]), quotes('sel'));

  viewer.close();
  console.log(`\n--- Results: ${passed} passed, ${failed} failed ---`);
  process.exit(failed ? 1 : 0);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
