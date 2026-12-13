// A message you send carries the threads on its block whose reply you had
// not seen when you began it (`unseen`, written to the store as
// `unseen_replies`: agent-threads format.md), so the agent does not read it
// as an answer to words it never showed you. Drives the REAL
// src/markdown-viewer.js in jsdom: comments, an edit and a reply, on a
// paragraph and on table cells, against a store whose replies arrive by the
// viewer's poll.

const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
  pretendToBeVisual: true,
});
global.window = dom.window;
global.document = dom.window.document;
global.Node = dom.window.Node;
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { platform: 'MacIntel' } });
global.requestAnimationFrame = dom.window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
global.cancelAnimationFrame = dom.window.cancelAnimationFrame = (id) => clearTimeout(id);
dom.window.matchMedia = dom.window.matchMedia || (() => ({
  matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
}));
if (!dom.window.CSS) dom.window.CSS = { escape: (s) => s };
if (!dom.window.CSS.highlights) dom.window.CSS.highlights = new Map();
if (!dom.window.Highlight) dom.window.Highlight = class { constructor() {} };
// jsdom has no layout: `aim` names the text spot the hit-test returns, and
// every range box holds the click point (x = 5).
const BOX = { width: 10, height: 10, left: 0, right: 10, top: 0, bottom: 10 };
dom.window.Range.prototype.getClientRects = () => [BOX];
dom.window.Range.prototype.getBoundingClientRect = () => BOX;
let aimed = null;
document.caretRangeFromPoint = () => {
  if (!aimed || !aimed.node.isConnected) return null;
  const r = document.createRange();
  r.setStart(aimed.node, aimed.offset);
  r.collapse(true);
  return r;
};

const { createMarkdownViewer } = require('../src/markdown-viewer');

const P1 = 'The poller reads the file once a second.';
const P2 = 'Second paragraph stays apart from it.';
const FIXTURE = [
  '# Unseen replies',
  '',
  P1,
  '',
  P2,
  '',
  '| Name | Role |',
  '| --- | --- |',
  '| Alice | Engineer |',
  '| Bob | Designer |',
].join('\n');

const T0 = Date.now();
let store = {
  version: 1,
  turn: 2,
  threads: [
    // Sent on the first paragraph, not answered yet.
    { id: 't-a', anchor: { snippet: P1 }, anchor_status: 'ok',
      messages: [{ author: 'user', body: 'Is this right?', ts: T0 - 5000, turn: 2 }] },
    // Answered long before the window opened.
    { id: 't-c', anchor: { snippet: P2 }, anchor_status: 'ok',
      messages: [
        { author: 'user', body: 'Shorter?', ts: T0 - 9000, turn: 1 },
        { author: 'agent', body: 'Shortened.', ts: T0 - 8000, turn: 1 },
      ] },
    // Sent on Alice's role, not answered yet.
    { id: 't-cell', anchor: { snippet: 'Engineer', context: 'Alice Engineer', column: 'Role' }, anchor_status: 'ok',
      messages: [{ author: 'user', body: 'Senior?', ts: T0 - 5000, turn: 2 }] },
  ],
};

const batches = [];
const replies = [];
let newIds = 0;
const viewer = createMarkdownViewer({
  readMarkdownFile: async () => ({ success: true, path: '/fake/unseen.md', content: FIXTURE, mtimeMs: 1, size: FIXTURE.length }),
  statMarkdownFile: async () => ({ success: true, mtimeMs: 1, size: FIXTURE.length }),
  submitMarkdownThreads: async (payload) => {
    batches.push(payload);
    const turn = store.turn + 1;
    const threads = store.threads.map((t) => {
      const f = (payload.followUps || []).find((x) => x.threadId === t.id);
      return f ? { ...t, messages: [...t.messages, { author: 'user', body: f.body, ts: Date.now(), turn }] } : t;
    });
    for (const t of payload.threads) {
      threads.push({ id: `t-new-${++newIds}`, anchor: t.anchor, anchor_status: 'ok',
        messages: [{ author: 'user', body: t.body, ts: Date.now(), turn }] });
    }
    store = { version: 1, turn, threads };
    return { success: true, data: store };
  },
  addMarkdownThreadMessage: async (payload) => {
    replies.push(payload);
    const turn = store.turn + 1;
    store = { version: 1, turn, threads: store.threads.map((t) => (t.id === payload.threadId
      ? { ...t, messages: [...t.messages, { author: 'user', body: payload.body, ts: Date.now(), turn }] } : t)) };
    return { success: true, data: store };
  },
  preflightMarkdownRunbook: async () => ({ runbook: '/fake/agent-threads/md/user-intent.md' }),
  requestRunbookClone: async () => ({ ok: true }),
  readMarkdownThreads: async () => ({ success: true, data: store }),
  writeMarkdownFile: async () => ({ success: false }),
  showToast: () => {},
  openURL: () => {},
  getTerminalMetrics: () => ({ cols: 80, rows: 24, cellWidth: 8, cellHeight: 16 }),
  focusTerminal: () => {},
  openSearchBar: () => {},
  closeSearchBar: () => {},
  getSearchState: () => ({ isOpen: false }),
  onClose: () => {},
  platform: 'darwin',
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const primary = () => document.querySelectorAll('.md-viewer-body')[0];
const click = (el, init = {}) => el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, clientX: 5, clientY: 5, detail: 1, ...init }));
const key = (k, target = document) => target.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: k }));
const block = (text) => Array.from(primary().querySelectorAll('[data-md-anchor-id]')).find((b) => b.textContent.includes(text));
const cell = (text) => Array.from(primary().querySelectorAll('td')).find((c) => c.textContent.trim() === text);
const button = (root, label) => root && Array.from(root.querySelectorAll('button')).find((b) => b.textContent.startsWith(label));
function aim(el, needle, delta = 0) {
  const walker = document.createTreeWalker(el, 4, null);
  let n;
  while ((n = walker.nextNode())) {
    const i = n.data.indexOf(needle);
    if (i >= 0) { aimed = { node: n, offset: i + delta }; return el; }
  }
  throw new Error(`no "${needle}"`);
}
function typeInto(ta, text) {
  ta.value = text;
  ta.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
}
// The agent answers every thread still waiting on it; the poll shows it.
async function agentAnswersAll() {
  store = { ...store, threads: store.threads.map((t) => (t.messages[t.messages.length - 1].author === 'user'
    ? { ...t, messages: [...t.messages, { author: 'agent', body: 'Done.', ts: Date.now(), turn: store.turn }] } : t)) };
  await sleep(1300);
}
// A comment on what `pick` returns, begun now, sent when `beforeSend` is done.
async function comment(pick, body, beforeSend = async () => {}) {
  aimed = null;
  click(pick());
  await sleep(10);
  key('x');
  await sleep(10);
  const ta = document.querySelector('.md-comment-card textarea');
  typeInto(ta, body);
  await beforeSend();
  click(button(document.querySelector('.md-comment-card'), 'Send'));
  await sleep(40);
  return batches[batches.length - 1];
}
const newIdsOn = (snippet) => store.threads.filter((t) => t.id.startsWith('t-new-') && t.anchor.snippet === snippet).map((t) => t.id);

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail !== undefined ? `  ${JSON.stringify(detail)}` : ''}`); }
}
const unseenOf = (batch) => (batch && batch.threads[0] && batch.threads[0].unseen) || [];

async function run() {
  await viewer.open({ filePath: '/fake/unseen.md' });
  await sleep(60);

  let batch = await comment(() => block('Second paragraph'), 'also the tone');
  check('a comment on a block whose answer was shown carries no stamp', batch && !('unseen' in batch.threads[0]), batch && batch.threads[0]);

  batch = await comment(() => block('The poller'), 'and the rate');
  check('a comment on a block with a thread still waiting names it', JSON.stringify(unseenOf(batch)) === '["t-a"]', unseenOf(batch));

  // A table: the cell is the block.
  batch = await comment(() => cell('Designer'), 'lead?');
  check('another cell of the table is apart from a waiting cell', batch && !('unseen' in batch.threads[0]), batch && batch.threads[0]);
  batch = await comment(() => cell('Engineer'), 'staff?');
  check('the waiting cell itself is named', JSON.stringify(unseenOf(batch)) === '["t-cell"]', unseenOf(batch));

  // Begun before the agent answered; sent after the answer showed.
  const waitingOnP1 = ['t-a', ...newIdsOn(P1)];
  batch = await comment(() => block('The poller'), 'one more thing', agentAnswersAll);
  check('a comment begun before the answers showed names every thread they answered',
    JSON.stringify(unseenOf(batch).slice().sort()) === JSON.stringify(waitingOnP1.slice().sort()), [unseenOf(batch), waitingOnP1]);

  await agentAnswersAll();
  batch = await comment(() => block('The poller'), 'thanks');
  check('begun after every answer on its block showed: no stamp', batch && !('unseen' in batch.threads[0]), batch && batch.threads[0]);

  // A reply on a thread still waiting names that thread.
  await agentAnswersAll();
  batch = await comment(() => block('The poller'), 'last one');
  const waiting = newIdsOn(P1).pop();
  await sleep(1300);
  const row = primary().querySelector(`[data-md-keep-key="thread:${waiting}"]`);
  check('the waiting thread rests as its row', !!row);
  if (row) {
    click(row);
    await sleep(20);
    const replyBtn = button(primary().querySelector(`[data-md-keep-key="thread:${waiting}"]`), 'Reply');
    check('its card offers Reply', !!replyBtn);
    if (replyBtn) {
      click(replyBtn);
      await sleep(20);
      typeInto(document.querySelector('.md-thread-reply textarea'), 'and the other half');
      click(button(document.querySelector('.md-thread-reply'), 'Send'));
      await sleep(40);
      const sent = replies[replies.length - 1];
      check('a reply on a thread still waiting names it', sent && JSON.stringify(sent.unseen) === JSON.stringify([waiting]), sent);
    }
  }

  // An edit on that block, begun while the follow-up waits.
  aim(block('The poller'), ' once');
  click(block('The poller'));
  await sleep(20);
  const editing = primary().querySelector('.md-rendered-editing');
  check('a gap opens an edit', !!editing);
  if (editing) {
    for (const ch of 'twice') {
      editing.dispatchEvent(new dom.window.InputEvent('beforeinput', { inputType: 'insertText', data: ch, bubbles: true, cancelable: true }));
    }
    click(button(document.querySelector('.md-editing-strip'), 'Send'));
    await sleep(40);
    batch = batches[batches.length - 1];
    const edit = batch && batch.threads.find((t) => /^\[Edit\]/.test(t.body));
    check('an edit names the thread waiting on its block', edit && JSON.stringify(edit.unseen) === JSON.stringify([waiting]), edit);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

run().catch((e) => { console.error(e); process.exit(1); });
