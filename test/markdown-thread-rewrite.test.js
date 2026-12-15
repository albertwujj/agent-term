// A block the agent rewrites keeps its threads while the agent works, and
// what you opened to read folds at your next Send, driving the REAL
// src/markdown-viewer.js in jsdom.
//
// The agent writes the document first and repoints the threads on the
// block it rewrote after (contract.md). In between, a thread whose words
// were gone went up to its heading: drawn above the block, apart from the
// block's other threads, the one just sent among them, until the agent's
// repoint brought it back down. Now it stays under the block that took its
// words' place. A card opened by hand, or a block's history unfolded,
// stayed open through every later Send; it now folds at the next one, as a
// fresh answer does.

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

const INTRO = 'AgentTerm is a terminal for Claude Code, Codex and other CLI agents. Each active session has its own window '
  + 'and a Dock tile or taskbar button for quick switching. Close the window and the session keeps running in the '
  + 'background. To bring it back, type part of a prompt or title in the picker and click a match. You can comment '
  + 'on terminal output or open a document in the same window and suggest edits directly on the page.';
// "It is too detailed": the agent drops the steps.
const SHORTER = 'AgentTerm is a terminal for Claude Code, Codex and other CLI agents. Each active session has its own window '
  + 'and a Dock tile or taskbar button for quick switching. The built-in picker brings back sessions you have left '
  + 'running in the background. You can comment on terminal output or open a document in the same window and suggest '
  + 'edits directly on the page.';
const PROMPTS = 'Every prompt you type is kept, so a search finds what you asked.';
const REVIEW = 'A review shows the diff with notes beside the lines they explain.';
const doc = (intro, prompts) => ['# AgentTerm', '', intro, '', ...(prompts ? [prompts, ''] : []), '## Reviews', '', REVIEW].join('\n');
let disk = doc(INTRO, PROMPTS);
let mtime = 1;

const thread = (id, anchor, body, ts, turn) => ({
  id, anchor: { heading: 'AgentTerm', ...anchor }, anchor_status: 'ok',
  messages: [{ author: 'user', body, ts, turn }],
});
const store = {
  version: 1,
  turn: 1,
  threads: [
    thread('older', { snippet: INTRO, wholeBlock: true }, 'Is the first sentence enough?', 10, 1),
    thread('quote', { snippet: 'open a document', context: INTRO }, 'How about "open a document page"?', 20, 1),
    thread('prompts', { snippet: PROMPTS, wholeBlock: true }, 'Keep this?', 30, 1),
  ],
};
const journal = [
  { thread: 'older', body: 'It names the CLIs, so yes.', ts: 11, turn: 1 },
  { thread: 'quote', body: 'I kept "open a document": the whole file opens.', ts: 21, turn: 1 },
  { thread: 'prompts', body: 'Yes, the search depends on it.', ts: 31, turn: 1 },
];
const merged = () => mergeStoreWithJournal(store, journal);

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
// The block a thread's row is drawn under, by its first words.
function under(id) {
  let el = row(id);
  if (!el) return 'no row';
  while (el && !el.hasAttribute('data-md-anchor-id')) el = el.previousElementSibling;
  return el ? el.textContent.trim().slice(0, 30) : 'no block';
}
// What is drawn under the block that starts with `text`, in order.
function after(text) {
  const block = Array.from(primary().querySelectorAll('[data-md-anchor-id]')).find((b) => b.textContent.startsWith(text));
  const out = [];
  for (let el = block && block.nextElementSibling; el && !el.hasAttribute('data-md-anchor-id'); el = el.nextElementSibling) {
    const key = el.getAttribute('data-md-keep-key');
    if (key) out.push(key.replace(/^thread:/, ''));
  }
  return out;
}
function shape(id) {
  const el = row(id);
  if (!el) return null;
  if (el.classList.contains('md-thread-card')) return 'card';
  if (el.classList.contains('md-thread-resolved-line')) return 'line';
  if (el.classList.contains('md-thread-waiting-line')) return 'waiting';
  return el.className;
}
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

const INTRO_START = 'AgentTerm is a terminal';

async function run() {
  await viewer.open({ filePath: '/fake/doc.md' });
  await sleep(40);
  check('the block\'s history rests under it as its newest line', shape('quote') === 'line' && under('quote').startsWith(INTRO_START),
    [shape('quote'), under('quote')]);

  // --- a card opened to read folds at the next Send ---
  click(row('quote'));
  await sleep(20);
  check('a click opens the line into its card', shape('quote') === 'card', shape('quote'));
  const now = thread('now', { snippet: INTRO, wholeBlock: true }, 'It is too detailed for here. Agree?', 40);
  send(now);
  await sleep(POLL);
  check('the Send folds the card opened by hand', shape('quote') === 'line', shape('quote'));
  check('and the thread just sent waits under the block, above its history',
    after(INTRO_START).join() === 'now,quote', after(INTRO_START));

  // --- the agent rewrites the block, and has not repointed yet ---
  disk = doc(SHORTER, null);
  mtime += 1;
  await sleep(POLL);
  check('the page shows the rewrite', !!Array.from(primary().querySelectorAll('p')).find((p) => p.textContent === SHORTER));
  check('the thread sent on the old words stays under the block that took their place',
    under('now').startsWith(INTRO_START), under('now'));
  check('so does the block\'s history, and the order under it holds',
    after(INTRO_START).join() === 'now,quote', after(INTRO_START));
  check('a thread on a block the write deleted goes up to its heading', under('prompts') === 'AgentTerm', under('prompts'));

  // --- the agent repoints and answers ---
  for (const id of ['now', 'older']) journal.push({ thread: id, anchor: { snippet: SHORTER }, ts: 41, turn: store.turn });
  journal.push({ thread: 'now', body: 'Agreed: the steps repeat the Sessions section.', ts: 42, turn: store.turn });
  await sleep(POLL);
  check('repointed and answered, it stands as its card under the same block',
    shape('now') === 'card' && under('now').startsWith(INTRO_START), [shape('now'), under('now')]);
  check('the order under the block is unchanged', after(INTRO_START).join() === 'now,quote', after(INTRO_START));

  // --- a block's history unfolded by hand folds at the next Send ---
  click(row('quote').querySelector('.md-resolved-caret'));
  await sleep(20);
  check('the caret unfolds the history', after(INTRO_START).join() === 'now,quote,older', after(INTRO_START));
  const next = thread('next', { snippet: REVIEW, wholeBlock: true, heading: 'Reviews' }, 'Say what a note is.', 50);
  send(next);
  await sleep(POLL);
  // The answer before the Send joins the history as its newest.
  const more = () => { const m = row('now') && row('now').querySelector('.md-resolved-more'); return m ? m.textContent : null; };
  check('the next Send folds the history, the answer before it with it, to the newest line and a count',
    after(INTRO_START).join() === 'now' && shape('now') === 'line' && more() === '+2 more',
    [after(INTRO_START), shape('now'), more()]);

  viewer.close();
  console.log(`\n--- Results: ${passed} passed, ${failed} failed ---`);
  process.exit(failed ? 1 : 0);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
