// Every Send is a Send all, and no Send moves the band, driving the REAL
// src/markdown-viewer.js in jsdom.
//
// A reply's Send used to carry only the reply: comments and edits waiting in
// the page stayed behind, though the comment composer's Send flushed them,
// and no Send carried a reply draft resting in its card. Now every Send takes
// everything waiting — queued comments, edits, resting reply drafts — in one
// batch and one turn, and a link followed leaves a resting draft with its
// document (markdown-store-drafts.test.js). Either way the Send leaves the band
// where it is, since the user may be reading on,
// and the agent's answer landing in the store brings a split picked by hand
// back up full (viewer-band.js; the decision is unit-tested in
// viewer-band.test.js, the wiring from the store here).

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
if (!dom.window.Highlight) dom.window.Highlight = class { constructor() {} };
dom.window.Range.prototype.getClientRects = dom.window.Range.prototype.getClientRects
  || (() => [{ width: 10, height: 10, left: 0, right: 10, top: 0, bottom: 10 }]);
dom.window.Range.prototype.getBoundingClientRect = dom.window.Range.prototype.getBoundingClientRect
  || (() => ({ width: 10, height: 10, left: 0, right: 10, top: 0, bottom: 10 }));

const { createMarkdownViewer } = require('../src/markdown-viewer');

const FIXTURE = [
  '# Heading Words Here',
  '',
  'First paragraph carries the thread blocked on the user.',
  '',
  'Second paragraph is plain text with nothing attached to it.',
  '',
  'Third paragraph is also plain text.',
  '',
  'Fourth paragraph links to [the notes](notes.md).',
].join('\n');

const blocked = {
  id: 't-needs',
  anchor: { snippet: 'First paragraph carries the thread blocked on the user.' },
  anchor_status: 'ok',
  messages: [
    { author: 'user', body: 'Is the first one right?', ts: 1, turn: 1 },
    { author: 'agent', body: 'Which half do you mean?', ts: 2, turn: 2 },
  ],
};
let store = { version: 1, turn: 2, threads: [blocked] };

const calls = { batches: [], replies: [], opened: [], toasts: [] };
let preflightResult = { runbook: '/fake/agent-threads/md/user-intent.md' };
let cloneRequests = 0;
const noop = () => {};
const viewer = createMarkdownViewer({
  readMarkdownFile: async () => ({ success: true, path: '/fake/doc.md', content: FIXTURE, mtimeMs: 1, size: FIXTURE.length }),
  statMarkdownFile: async () => ({ success: true, mtimeMs: 1, size: FIXTURE.length }),
  submitMarkdownThreads: async (payload) => {
    calls.batches.push(payload);
    const turn = store.turn + 1;
    const threads = store.threads.map((t) => {
      const f = (payload.followUps || []).find((x) => x.threadId === t.id);
      return f ? { ...t, messages: [...t.messages, { author: 'user', body: f.body, ts: 3, turn }] } : t;
    });
    payload.threads.forEach((t, i) => threads.push({
      id: `t-new-${i}`, anchor: t.anchor, anchor_status: 'ok',
      messages: [{ author: 'user', body: t.body, ts: 3, turn }],
    }));
    store = { version: 1, turn, threads };
    return { success: true, data: store };
  },
  preflightMarkdownRunbook: async () => preflightResult,
  requestRunbookClone: async () => { cloneRequests++; return { ok: true }; },
  readMarkdownThreads: async () => ({ success: true, data: store }),
  addMarkdownThreadMessage: async (payload) => {
    calls.replies.push(payload);
    if (!(preflightResult && preflightResult.runbook) && !payload.allowMissingRunbook) {
      return { success: false, error: 'agent-threads is not installed' };
    }
    return { success: true, data: store };
  },
  writeMarkdownFile: async () => ({ success: true, path: '/fake/doc.md', mtimeMs: 1, size: 0 }),
  showToast: (message) => calls.toasts.push(message),
  openURL: noop,
  openDocPath: (docPath) => calls.opened.push(docPath),
  getTerminalMetrics: () => ({ cols: 80, rows: 24, cellWidth: 8, cellHeight: 16 }),
  focusTerminal: noop,
  openSearchBar: noop,
  closeSearchBar: noop,
  getSearchState: () => ({ isOpen: false }),
  onClose: noop,
  platform: 'darwin',
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const articles = () => Array.from(document.querySelectorAll('.md-viewer-body'));
const primary = () => articles()[0];
const find = (sel) => primary().querySelector(sel);
const click = (el) => el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
const key = (k, target = document) => target.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: k }));
const shell = () => document.querySelector('.vb-shell.vb-md');
const isFull = () => shell().classList.contains('open') && shell().classList.contains('vb-full');
const isGolden = () => shell().classList.contains('open') && !shell().classList.contains('vb-full');

function clickBlock(matchText) {
  const el = Array.from(primary().querySelectorAll('[data-md-anchor-id]'))
    .find((b) => b.textContent.includes(matchText));
  if (!el) throw new Error(`no block matching ${matchText}`);
  click(el);
  return el;
}
function typeInto(ta, text) {
  ta.value = text;
  ta.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
}
function replyButton(label) {
  return Array.from(find('.md-thread-reply').querySelectorAll('button')).find((b) => b.textContent.startsWith(label));
}

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail !== undefined ? `  ${JSON.stringify(detail)}` : ''}`); }
}

// An answered thread rests as its line: open its card, then its Reply.
async function openReplyOn(id) {
  const row = () => primary().querySelector(`[data-md-keep-key="thread:${id}"]`);
  if (row() && row().classList.contains('md-thread-resolved-line')) {
    click(row());
    await sleep(20);
  }
  click(Array.from(row().querySelectorAll('button')).find((b) => b.textContent === 'Reply'));
}

async function run() {
  await viewer.open({ filePath: '/fake/doc.md' });
  await sleep(40);
  check('a doc opens at full', isFull());

  // Queue a comment: click a block, type, click away.
  clickBlock('Second paragraph');
  key('p');
  await sleep(20);
  const commentBox = find('.md-comment-card textarea');
  check('typing on the armed block opens the comment bubble', !!commentBox);
  typeInto(commentBox, 'please tighten this');
  clickBlock('Third paragraph');
  await sleep(20);
  key('Escape');
  await sleep(20);
  check('the comment rests queued', !find('.md-comment-card textarea'));

  // A reply typed while that waits is a Send all.
  await openReplyOn('t-needs');
  await sleep(20);
  const replyBox = find('.md-thread-reply textarea');
  check('Reply opens the composer', !!replyBox);
  check('its Send counts what goes with it', !!replyButton('Send all (2)'),
    Array.from(find('.md-thread-reply').querySelectorAll('button')).map((b) => b.textContent));
  typeInto(replyBox, 'the second half');
  click(replyButton('Send all'));
  await sleep(60);
  check('one batch went out', calls.batches.length === 1, calls.batches.length);
  check('carrying the queued comment', calls.batches[0] && calls.batches[0].threads.length === 1);
  check('and the reply as a follow-up', calls.batches[0]
    && JSON.stringify(calls.batches[0].followUps) === JSON.stringify([{ threadId: 't-needs', body: 'the second half' }]),
    calls.batches[0] && calls.batches[0].followUps);
  check('not a separate reply send', calls.replies.length === 0);
  check('the composer closed', !find('.md-thread-reply'));
  check('the Send left the band at full', isFull());

  // The agent answers both. Replies on both leave no thread waiting, the
  // round's last write, so a split picked by hand to watch the agent comes
  // back up full at once.
  viewer.toggleFullSize();
  check('the size chord drops to golden', isGolden());
  store = {
    version: 1,
    turn: store.turn,
    threads: store.threads.map((t) => (t.id === 't-needs'
      ? { ...t, messages: [...t.messages, { author: 'agent', body: 'Done.', ts: 4, turn: store.turn }] }
      : { ...t, messages: [...t.messages, { author: 'agent', body: 'Tightened it.', ts: 4, turn: store.turn }] })),
  };
  await sleep(1300); // the store poll
  check("the agent's last reply returns to full", isFull());

  // A reply with nothing waiting is a plain Send, and moves nothing either.
  await openReplyOn('t-needs');
  await sleep(20);
  check('with nothing waiting it is a plain Send', !!replyButton('Send') && !replyButton('Send all'));
  typeInto(find('.md-thread-reply textarea'), 'the verb');
  click(replyButton('Send'));
  await sleep(60);
  check('a plain reply goes as a reply', calls.replies.length === 1 && calls.batches.length === 1);
  check('and leaves the band at full too', isFull());

  // A reply draft resting in its card rides the next Send, whatever the Send.
  await sleep(1300); // the store poll picks up the sent reply
  await openReplyOn('t-needs');
  await sleep(20);
  typeInto(find('.md-thread-reply textarea'), 'a resting thought');
  clickBlock('Third paragraph');
  await sleep(20);
  check('the reply rests as a draft row', !!find('.md-thread-draft-mark'));

  // A file link is followed: the draft stays with this document.
  const link = Array.from(primary().querySelectorAll('a')).find((a) => a.textContent === 'the notes');
  link.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, metaKey: true, ctrlKey: true }));
  await sleep(20);
  check('a resting draft holds no file link back', calls.opened.length === 1, calls.opened);

  clickBlock('Second paragraph');
  key('p');
  await sleep(20);
  const box = find('.md-comment-card textarea');
  typeInto(box, 'one more');
  const send = Array.from(find('.md-comment-card').querySelectorAll('button')).find((b) => b.textContent.startsWith('Send'));
  check('the comment\'s Send counts the resting draft', send && send.textContent.startsWith('Send all (2)'), send && send.textContent);
  click(send);
  await sleep(60);
  const last = calls.batches[calls.batches.length - 1];
  check('one batch carries the comment and the draft', calls.batches.length === 2
    && last.threads.length === 1 && last.followUps.length === 1 && last.followUps[0].body === 'a resting thought',
    last && last.followUps);
  // The card the draft rested in is the thread the plain reply went to.
  check('to the thread it was written on', last.followUps[0].threadId === calls.replies[0].threadId,
    [last.followUps[0].threadId, calls.replies[0].threadId]);
  check('and the draft row is gone', !find('.md-thread-draft-mark'));

  viewer.close();

  // Standalone replies must offer the same missing-runbook choices as a batch.
  // Main's preflight only resolves; it no longer returns an `acked` flag.
  const strip = () => document.querySelector('.md-thread-reply .md-runbook-notice');
  const stripButton = (label) => Array.from(strip() ? strip().querySelectorAll('button') : [])
    .find((b) => b.textContent === label);
  // A reply the step before left unsent stays with the document as its
  // draft (markdown-store-drafts.test.js), and the reply goes on from it.
  async function freshReply() {
    viewer.close();
    store = { version: 1, turn: 2, threads: [blocked] };
    await viewer.open({ filePath: '/fake/doc.md' });
    await sleep(40);
    const draft = find('.md-thread-draft-mark');
    if (draft) {
      click(draft);
      await sleep(20);
    } else {
      await openReplyOn('t-needs');
    }
    typeInto(find('.md-thread-reply textarea'), 'the second half');
    check('the regression case is a standalone reply', !!replyButton('Send') && !replyButton('Send all'));
  }

  for (const result of [{ canceled: true }, null]) {
    preflightResult = result;
    await freshReply();
    const before = calls.replies.length;
    click(replyButton('Send'));
    await sleep(30);
    check('canceled or absent preflight sends no reply', calls.replies.length === before);
    check('and leaves the reply draft ready to retry', find('.md-thread-reply textarea').value === 'the second half'
      && !replyButton('Send').disabled && !strip());
  }

  for (const action of ['Send', 'To prompt']) {
    preflightResult = { runbook: null };
    await freshReply();
    const before = calls.replies.length;
    click(replyButton(action));
    await sleep(30);
    const buttons = strip() ? Array.from(strip().querySelectorAll('button')).map((b) => b.textContent) : [];
    check(`${action}: a missing runbook offers clone, send anyway and cancel`,
      JSON.stringify(buttons) === JSON.stringify(['Ask the agent to clone it into ai/', 'Send anyway', 'Cancel']), buttons);
    if (!strip()) throw new Error('Missing standalone reply runbook choices');
    check(`${action}: nothing is submitted before the decision`, calls.replies.length === before);
    stripButton('Cancel').click();
    await sleep(20);
    check(`${action}: cancel keeps the text and enables retry`, !strip()
      && find('.md-thread-reply textarea').value === 'the second half' && !replyButton('Send').disabled
      && calls.replies.length === before);
    click(replyButton(action));
    await sleep(30);
    stripButton('Send anyway').click();
    await sleep(40);
    const sent = calls.replies[calls.replies.length - 1];
    check(`${action}: send anyway allows the missing runbook and preserves the destination`, calls.replies.length === before + 1
      && sent.allowMissingRunbook === true && sent.toPrompt === (action === 'To prompt')
      && sent.docPath === '/fake/doc.md' && sent.threadId === blocked.id && sent.body === 'the second half', sent);
    check(`${action}: the reply composer and notice close`, !find('.md-thread-reply') && !strip());
  }

  preflightResult = { runbook: null };
  await freshReply();
  const beforeClone = calls.replies.length;
  click(replyButton('Send'));
  await sleep(30);
  stripButton('Ask the agent to clone it into ai/').click();
  await sleep(20);
  check('a standalone reply can ask for the clone and wait', cloneRequests === 1
    && strip() && /^Waiting for the agent to clone it\./.test(strip().textContent));
  check('the reply stays unsent while the clone is missing', calls.replies.length === beforeClone);
  preflightResult = { runbook: '/fake/agent-threads/md/user-intent.md' };
  await sleep(1300);
  check('the reply sends automatically when the clone lands', calls.replies.length === beforeClone + 1
    && calls.replies[calls.replies.length - 1].allowMissingRunbook === false);
  check('the clone wait and reply composer close after sending', !find('.md-thread-reply') && !strip());

  viewer.close();
  console.log(`\n--- Results: ${passed} passed, ${failed} failed ---`);
  process.exit(failed ? 1 : 0);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
