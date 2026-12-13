// What is typed in a document and not sent stays with it when the viewer
// leaves it, driving the REAL src/markdown-viewer.js in jsdom.
//
// Opening a review closed the document's viewer, and opening another
// document replaced it; either way queued comments, edits, reply drafts and
// a comment still being typed were dropped without a word. Only a link in
// the document was held back, with a toast. Now the work is kept with its
// document (keepUnsentWork) and is there again when it opens. What the agent
// wrote meanwhile comes in as it opens, as a refresh does while the document
// is up: under queued comments, held behind an edit until Send. A link is
// followed whatever waits.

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

const A = '/fake/a.md';
const B = '/fake/b.md';
const disk = {
  [A]: [
    '# Plan',
    '',
    'Alpha paragraph carries the thread the agent asked about.',
    '',
    'Bravo paragraph takes the queued comment.',
    '',
    'Charlie paragraph takes the comment still being typed.',
    '',
    'Delta paragraph takes the edit.',
    '',
    'Echo paragraph links to [the notes](b.md).',
  ].join('\n'),
  [B]: ['# Notes', '', 'Notes paragraph is plain.'].join('\n'),
};
const mtime = { [A]: 1, [B]: 1 };
const asked = {
  id: 't-asked',
  anchor: { snippet: 'Alpha paragraph carries the thread the agent asked about.' },
  anchor_status: 'ok',
  messages: [
    { author: 'user', body: 'Is this right?', ts: 1, turn: 1 },
    { author: 'agent', body: 'Which half do you mean?', ts: 2, turn: 1 },
  ],
};
const stores = { [A]: { version: 1, turn: 1, threads: [asked] }, [B]: { version: 1, turn: 0, threads: [] } };

const batches = [];
const opened = [];
const toasts = [];
const noop = () => {};
const viewer = createMarkdownViewer({
  readMarkdownFile: async (p) => ({ success: true, path: p, content: disk[p], mtimeMs: mtime[p], size: disk[p].length }),
  statMarkdownFile: async (p) => ({ success: true, mtimeMs: mtime[p], size: disk[p].length }),
  submitMarkdownThreads: async (payload) => {
    batches.push(payload);
    const store = stores[A];
    stores[A] = {
      ...store,
      turn: store.turn + 1,
      threads: store.threads.concat(payload.threads.map((t, i) => ({
        id: `t-${batches.length}-${i}`, anchor: t.anchor, anchor_status: 'ok',
        messages: [{ author: 'user', body: t.body, ts: 3, turn: store.turn + 1 }],
      }))),
    };
    return { success: true, data: stores[A] };
  },
  preflightMarkdownRunbook: async () => ({ runbook: '/fake/agent-threads/md/user-intent.md' }),
  readMarkdownThreads: async ({ docPath }) => ({ success: true, data: stores[docPath] }),
  addMarkdownThreadMessage: async () => ({ success: true, data: stores[A] }),
  writeMarkdownFile: async (p) => ({ success: true, path: p, mtimeMs: 1, size: 0 }),
  showToast: (message) => toasts.push(message),
  openURL: noop,
  openDocPath: (p) => opened.push(p),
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
const primary = () => document.querySelector('.md-viewer-body');
const find = (sel) => primary().querySelector(sel);
const findAll = (sel) => Array.from(primary().querySelectorAll(sel));
const click = (el) => el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
const key = (k, init = {}) => document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: k, ...init }));
const block = (text) => findAll('[data-md-anchor-id]').find((b) => b.textContent.includes(text));
const shows = (text) => !!block(text);

function clickBlock(text) {
  const el = block(text);
  if (!el) throw new Error(`no block matching ${text}`);
  click(el);
  return el;
}
function typeInto(ta, text) {
  ta.value = text;
  ta.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
}
async function comment(text, body) {
  clickBlock(text);
  key('c');
  await sleep(20);
  typeInto(find('.md-comment-card textarea'), body);
}
async function restAway() {
  clickBlock('Plan');
  await sleep(20);
  key('Escape');
  await sleep(20);
}
async function openReplyOn(id) {
  const row = () => primary().querySelector(`[data-md-keep-key="thread:${id}"]`);
  if (row() && row().classList.contains('md-thread-resolved-line')) {
    click(row());
    await sleep(20);
  }
  click(Array.from(row().querySelectorAll('button')).find((b) => b.textContent === 'Reply'));
  await sleep(20);
}
// An edit open in a block: a selection, then ⌫ (markdown-held-refresh.test.js).
async function startEdit(text, replacement) {
  const el = block(text);
  const pick = document.createRange();
  pick.setStart(el.firstChild, 0);
  pick.setEnd(el.firstChild, text.length);
  dom.window.getSelection().removeAllRanges();
  dom.window.getSelection().addRange(pick);
  el.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true }));
  await sleep(10);
  key('Backspace');
  await sleep(5);
  const editor = find('.md-rendered-editing');
  editor.textContent = replacement;
  editor.dispatchEvent(new dom.window.Event('blur'));
  await sleep(10);
}
const queuedMarks = () => findAll('.md-queued-comment-mark').map((m) => m.textContent);
const draftRow = () => find('.md-thread-draft-mark');
const edited = () => !!block('Delta')?.querySelector('del.md-pending-del, ins.md-pending-ins')
  || findAll('del.md-pending-del, ins.md-pending-ins').length > 0;
let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail !== undefined ? `  ${JSON.stringify(detail)}` : ''}`); }
}

async function run() {
  await viewer.open({ filePath: A });
  await sleep(60);

  // Everything a Send would take, and a comment still being typed.
  await comment('Bravo', 'tighten this');
  await restAway();
  check('a comment rests queued', queuedMarks().length === 1, queuedMarks());
  await openReplyOn('t-asked');
  typeInto(find('.md-thread-reply textarea'), 'the second half');
  await restAway();
  check('a reply rests as its draft', !!draftRow());
  await startEdit('Delta', 'Delta paragraph takes the edit, as the user wrote it.');
  await restAway();
  check('an edit rests on its block', edited());
  await comment('Charlie', 'and this one, still typing');
  check('a comment is open as the viewer goes', !!find('.md-comment-card textarea'));

  // A review takes the band: the document's viewer closes.
  viewer.close();
  await sleep(20);
  check('the viewer closed', !viewer.isOpen());

  await viewer.open({ filePath: A });
  await sleep(60);
  check('opened again, both comments wait queued', queuedMarks().length === 2, queuedMarks());
  check('the comment being typed rested among them',
    queuedMarks().some((t) => t.includes('still typing')), queuedMarks());
  check('the reply draft rests in its card', !!draftRow() && draftRow().textContent.includes('second half'),
    draftRow() && draftRow().textContent);
  check('the edit is on its block', edited());
  check('the comments sit under their blocks',
    !!block('Bravo') && !!block('Charlie'));

  // Another document takes its place, and gives it back.
  await viewer.open({ filePath: B });
  await sleep(60);
  check('another document opens in its place', shows('Notes paragraph') && !shows('Bravo'));
  check('none of it shows there', queuedMarks().length === 0 && !draftRow());
  await viewer.open({ filePath: A });
  await sleep(60);
  check('back on the first, it is all there again', queuedMarks().length === 2 && !!draftRow() && edited(),
    { queued: queuedMarks().length, draft: !!draftRow(), edited: edited() });

  // Opening the same document again, as a click on one of its lines does,
  // keeps it too.
  await viewer.open({ filePath: A, line: 5 });
  await sleep(60);
  check('the same document opened again keeps it', queuedMarks().length === 2 && !!draftRow() && edited());

  // A link in the document is followed, and nothing is lost by it.
  const link = findAll('a').find((a) => a.textContent === 'the notes');
  link.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, metaKey: true, ctrlKey: true }));
  await sleep(20);
  check('a file link is followed whatever waits', opened.length === 1 && opened[0] === B, opened);
  check('with no toast to send first', !toasts.some((t) => /Send or discard/.test(t)), toasts);

  // The agent writes while the document is away. The edit holds its change
  // off, as it does while the document is up, and Send lands it.
  viewer.close();
  await sleep(20);
  disk[A] = disk[A].replace('Echo paragraph', 'Echo paragraph, rewritten by the agent,');
  mtime[A] += 1;
  await viewer.open({ filePath: A });
  await sleep(60);
  check('it opens on the text the work was written against', shows('Echo paragraph links') && !shows('rewritten by the agent'));
  await sleep(POLL);
  check('the edit holds the agent\'s change off', !shows('rewritten by the agent'));
  check('and the work is still there', queuedMarks().length === 2 && !!draftRow() && edited());

  click(find('.md-queued-comment-mark'));
  await sleep(20);
  const send = Array.from(find('.md-comment-card').querySelectorAll('button')).find((b) => b.textContent.startsWith('Send'));
  check('one Send takes all four', !!send && send.textContent.startsWith('Send all (4)'), send && send.textContent);
  click(send);
  await sleep(POLL);
  const batch = batches[batches.length - 1];
  check('they went in one batch', batches.length === 1 && batch.threads.length === 3 && batch.followUps.length === 1,
    batch && { threads: batch.threads.length, followUps: batch.followUps.length });
  check('and the agent\'s change came in', shows('rewritten by the agent'));

  // Sent, nothing is kept: closed and opened again, nothing waits.
  viewer.close();
  await sleep(20);
  await viewer.open({ filePath: A });
  await sleep(60);
  check('sent work is not kept', queuedMarks().length === 0 && !draftRow() && !edited(),
    { queued: queuedMarks(), draft: !!draftRow(), edited: edited() });

  // Only a queued comment waits: the agent's change elsewhere comes in under
  // it as the document opens, before the line asked for is landed on.
  await comment('Bravo', 'one more');
  await restAway();
  viewer.close();
  await sleep(20);
  disk[A] = disk[A].replace('Alpha paragraph', 'Alpha paragraph, also rewritten,');
  mtime[A] += 1;
  await viewer.open({ filePath: A });
  await sleep(60);
  check('a queued comment rides the agent\'s change as it opens', shows('also rewritten') && queuedMarks().length === 1,
    { rewritten: shows('also rewritten'), queued: queuedMarks() });
  await sleep(POLL);
  check('and is on its block still after a poll', queuedMarks().length === 1 && !!block('Bravo'), queuedMarks());

  viewer.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
