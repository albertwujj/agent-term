// What is typed in a document and not sent is a draft in its store, as a
// review's is, driving the REAL src/markdown-viewer.js in jsdom against a
// store kept by the same rules main.js keeps it with (src/thread-drafts.js).
//
// Opening a review closed the document's viewer, and opening another
// document replaced it; either way queued comments, edits, reply drafts and
// a comment still being typed were dropped without a word. Now each is a
// draft in the document's store from the moment it rests (a thread with no
// `turn`, which threads.py leaves out, or a reply's unsent words at a sent
// thread's end), and draws again when the document opens, however it was
// left: another view, ✕, a closed window. Reopened and rested again, a
// draft is rewritten in place; discarded, it leaves the store; a Send stamps
// them all. A draft whose text the document no longer holds waits at its
// end, to send as it stands or discard. A link is followed whatever waits.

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
const { applyDrafts, setDraftReply, stampSend, sentView, isDraftThread, draftReplyOf } = require('../src/thread-drafts');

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
    '',
    'Foxtrot paragraph takes a comment the agent will rewrite.',
  ].join('\n'),
  [B]: ['# Notes', '', 'Notes paragraph is plain.'].join('\n'),
};
// Drafts written before, on a table's cell and on words in a paragraph.
const C = '/fake/c.md';
disk[C] = ['# Tables', '', '| Part | Maker | State |', '| --- | --- | --- |', '| Wheel | Acme | Hold |', '',
  'Golf paragraph has words to select in it.'].join('\n');
const mtime = { [A]: 1, [B]: 1, [C]: 1 };
const asked = {
  id: 't-asked',
  anchor: { snippet: 'Alpha paragraph carries the thread the agent asked about.' },
  anchor_status: 'ok',
  messages: [
    { author: 'user', body: 'Is this right?', ts: 1, turn: 1 },
    { author: 'agent', body: 'Which half do you mean?', ts: 2, turn: 1 },
  ],
};
// The store as main keeps it on disk, one per document.
const stores = {
  [A]: { version: 1, turn: 1, threads: [asked] },
  [B]: { version: 1, turn: 0, threads: [] },
  [C]: { version: 1, turn: 0, threads: [
    { id: 'd-cell', title: '', anchor: { snippet: 'Acme', context: 'Wheel Acme Hold', wholeBlock: false, heading: 'Tables', column: 'Maker' },
      anchor_status: 'ok', messages: [{ author: 'user', body: '[Edit]\n<del>Acme</del><ins> Apex</ins>\n[/Edit]', ts: 10 }] },
    { id: 'd-words', title: '', anchor: { snippet: 'words to select', context: 'Golf paragraph has words to select in it.', wholeBlock: false, heading: 'Tables' },
      anchor_status: 'ok', messages: [{ author: 'user', body: 'about these words', ts: 11 }] },
  ] },
};
const copy = (x) => JSON.parse(JSON.stringify(x));
// main.js mdThreadAnchor
const mdAnchor = (a = {}) => ({
  snippet: a.snippet || '',
  context: a.context || '',
  wholeBlock: !!a.wholeBlock,
  heading: a.heading || '',
  ...(a.src ? { src: String(a.src) } : {}),
  ...(a.column ? { column: String(a.column) } : {}),
  ...(Number.isInteger(a.occurrence) && a.occurrence > 0 ? { occurrence: a.occurrence } : {}),
});

const batches = [];
const syncs = [];
let failNextSync = false;
// A read that takes its time: what the store held when it began, returned later.
let slowRead = false;
let onReadStart = null;
const opened = [];
const toasts = [];
const noop = () => {};
const viewer = createMarkdownViewer({
  readMarkdownFile: async (p) => ({ success: true, path: p, content: disk[p], mtimeMs: mtime[p], size: disk[p].length }),
  statMarkdownFile: async (p) => ({ success: true, mtimeMs: mtime[p], size: disk[p].length }),
  // main.js md-sync-drafts
  syncMarkdownDrafts: async ({ docPath, ...changes }) => {
    syncs.push(changes);
    if (failNextSync) {
      failNextSync = false;
      return { success: false, error: 'disk full' };
    }
    const { ids } = applyDrafts(stores[docPath], [], changes, { anchor: mdAnchor, fields: { title: '' } });
    return { success: true, ids, data: copy(stores[docPath]) };
  },
  // main.js md-add-threads: the drafts take their final words, then the send stamps them.
  submitMarkdownThreads: async (payload) => {
    batches.push(payload);
    const store = stores[payload.docPath];
    const drafts = payload.threads.map((t, i) => ({ ...t, key: `t${i}` }));
    const { ids } = applyDrafts(store, [], { drafts, replies: payload.followUps }, { anchor: mdAnchor, fields: { title: '' } });
    stampSend(store, [...Object.values(ids), ...payload.followUps.map((f) => f.threadId)]);
    return { success: true, data: copy(store) };
  },
  preflightMarkdownRunbook: async () => ({ runbook: '/fake/agent-threads/md/user-intent.md' }),
  readMarkdownThreads: async ({ docPath }) => {
    const data = copy(stores[docPath]);
    if (slowRead) {
      if (onReadStart) { onReadStart(); onReadStart = null; }
      await new Promise((r) => setTimeout(r, 300));
    }
    return { success: true, data };
  },
  addMarkdownThreadMessage: async ({ docPath, threadId, body }) => {
    const store = stores[docPath];
    const t = store.threads.find((x) => x.id === threadId);
    setDraftReply(store, t, body);
    stampSend(store, [threadId]);
    return { success: true, data: copy(store) };
  },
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
async function restAway(heading = 'Plan') {
  clickBlock(heading);
  await sleep(20);
  key('Escape');
  await sleep(40);
}
async function openReplyOn(id) {
  const row = () => primary().querySelector(`[data-md-keep-key="thread:${id}"]`);
  if (row() && row().matches('.md-thread-resolved-line, .md-thread-waiting-line')) {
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
  await sleep(40);
}
const queuedMarks = () => findAll('.md-queued-comment-mark').map((m) => m.textContent);
const draftRow = () => find('.md-thread-draft-mark');
const edited = () => findAll('del.md-pending-del, ins.md-pending-ins').length > 0;
const unplaced = () => findAll('.md-draft-unplaced');
// The store's drafts, as threads.py would leave them out.
const draftThreads = (doc = A) => stores[doc].threads.filter(isDraftThread);
const draftBodies = (doc = A) => draftThreads(doc).map((t) => t.messages[0].body);
const replyDraft = () => draftReplyOf(stores[A].threads.find((t) => t.id === 't-asked'));
const seenByAgent = () => sentView(stores[A]).threads.map((t) => t.id);
let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail !== undefined ? `  ${JSON.stringify(detail)}` : ''}`); }
}

async function run() {
  await viewer.open({ filePath: A });
  await sleep(60);

  // Each draft is in the store as it rests.
  await comment('Bravo', 'tighten this');
  await restAway();
  check('a comment rests queued', queuedMarks().length === 1, queuedMarks());
  check('and is a draft in the store, unsent', draftBodies().includes('tighten this')
    && draftThreads()[0].messages[0].turn === undefined, stores[A].threads);
  await openReplyOn('t-asked');
  typeInto(find('.md-thread-reply textarea'), 'the second half');
  await restAway();
  check('a reply rests as its draft', !!draftRow());
  check('and is the sent thread\'s unsent end in the store', replyDraft() && replyDraft().body === 'the second half', replyDraft());
  await startEdit('Delta', 'Delta paragraph takes the edit, as the user wrote it.');
  await restAway();
  check('an edit rests on its block', edited());
  check('and is a draft [Edit] in the store', draftBodies().some((b) => /^\[Edit\]/.test(b)), draftBodies());
  check('the agent sees none of it', seenByAgent().join() === 't-asked' && stores[A].turn === 1, seenByAgent());
  await comment('Charlie', 'and this one, still typing');
  check('a comment is open as the viewer goes', !!find('.md-comment-card textarea'));

  // A review takes the band: the document's viewer closes.
  viewer.close();
  await sleep(40);
  check('the viewer closed', !viewer.isOpen());
  check('the comment being typed rested into the store', draftBodies().includes('and this one, still typing'), draftBodies());

  await viewer.open({ filePath: A });
  await sleep(60);
  check('opened again, both comments wait queued', queuedMarks().length === 2, queuedMarks());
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
  check('with one draft each, none added twice', draftThreads().length === 3 && !!replyDraft(), draftBodies());

  // Reopened, revised and rested again, a draft is rewritten in place.
  const bravo = draftThreads().find((t) => t.messages[0].body === 'tighten this');
  click(findAll('.md-queued-comment-mark').find((m) => m.textContent.includes('tighten this')));
  await sleep(20);
  typeInto(find('.md-comment-card textarea'), 'tighten this, and the next line');
  await restAway();
  const revised = draftThreads().find((t) => t.id === bravo.id);
  check('a draft reopened and rested again is rewritten in place',
    revised && revised.messages[0].body === 'tighten this, and the next line' && draftThreads().length === 3,
    draftBodies());

  // A draft written before, in another window or an earlier run, draws as
  // the document opens: the store, not the page, holds it.
  viewer.close();
  await sleep(40);
  applyDrafts(stores[A], [], { drafts: [{ key: 'x', body: 'from an earlier run', anchor: { snippet: 'Echo paragraph links to the notes.' } }] },
    { anchor: mdAnchor });
  await viewer.open({ filePath: A });
  await sleep(60);
  check('a draft from an earlier run draws as the document opens',
    queuedMarks().some((t) => t.includes('from an earlier run')) && queuedMarks().length === 3, queuedMarks());

  // Discarded, a draft leaves the store.
  click(findAll('.md-queued-comment-mark').find((m) => m.textContent.includes('from an earlier run')));
  await sleep(20);
  click(Array.from(find('.md-comment-card').querySelectorAll('button')).find((b) => b.textContent === 'Discard'));
  await sleep(40);
  check('a discarded draft leaves the store', !draftBodies().includes('from an earlier run') && queuedMarks().length === 2,
    draftBodies());

  // A link in the document is followed, and nothing is lost by it.
  const link = findAll('a').find((a) => a.textContent === 'the notes');
  link.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, metaKey: true, ctrlKey: true }));
  await sleep(20);
  check('a file link is followed whatever waits', opened.length === 1 && opened[0] === B, opened);
  check('with no toast to send first', !toasts.some((t) => /Send or discard/.test(t)), toasts);

  // The agent writes while the document is away: it opens on the text as
  // it is now. The drafts on untouched blocks sit where they were; one on a
  // block the agent rewrote waits at the end.
  await comment('Foxtrot', 'about foxtrot');
  await restAway();
  viewer.close();
  await sleep(40);
  disk[A] = disk[A]
    .replace('Echo paragraph', 'Echo paragraph, rewritten by the agent,')
    .replace('Foxtrot paragraph takes a comment the agent will rewrite.', 'Foxtrot is gone, the agent wrote this instead.');
  mtime[A] += 1;
  // And drafts from another run: one on words long gone, one on a block the
  // agent has reworded since.
  stores[A].threads.push({ id: 'd-stale', title: '', anchor: { snippet: 'No such words anywhere.' }, anchor_status: 'ok',
    messages: [{ author: 'user', body: 'a stale draft', ts: 1 }] });
  stores[A].threads.push({ id: 'd-moved', title: '', anchor: { snippet: 'Echo paragraph links to the notes.', heading: 'Plan' },
    anchor_status: 'ok', messages: [{ author: 'user', body: 'is this link still right?', ts: 1 }] });
  await viewer.open({ filePath: A });
  await sleep(60);
  check('it opens on the document as it is now', shows('rewritten by the agent') && shows('Foxtrot is gone'));
  check('the drafts on untouched blocks sit where they were', queuedMarks().length === 2 && !!draftRow() && edited(),
    { queued: queuedMarks(), draft: !!draftRow(), edited: edited() });
  const seatedUnder = (row) => row.getAttribute('data-md-comment-anchor-id');
  const atEnd = unplaced().filter((row) => !seatedUnder(row));
  check('the drafts whose words are gone wait at the end', atEnd.length === 2
    && atEnd[0].textContent.includes('about foxtrot') && atEnd[1].textContent.includes('a stale draft'),
  atEnd.map((r) => r.textContent));
  const reworded = unplaced().find(seatedUnder);
  check('one whose block the agent reworded waits under the rewrite', !!reworded
    && seatedUnder(reworded) === block('rewritten by the agent').getAttribute('data-md-anchor-id')
    && reworded.textContent.includes('is this link still right?'), reworded && seatedUnder(reworded));
  check('saying what it was on', !!reworded && reworded.querySelector('.md-draft-unplaced-quote').textContent
    === '“Echo paragraph links to the notes.”');
  // Discarded while an edit rests on the page, which holds the layer's render.
  const discardRow = (words) => click(Array.from(unplaced().find((r) => r.textContent.includes(words))
    .querySelectorAll('button')).find((b) => b.textContent === 'Discard'));
  discardRow('a stale draft');
  check('a discarded one leaves the page at once', unplaced().length === 2 && edited(), unplaced().length);
  discardRow('is this link still right?');
  await sleep(POLL);
  check('and the store', unplaced().length === 1 && !draftBodies().includes('a stale draft')
    && !draftBodies().includes('is this link still right?'), draftBodies());

  click(find('.md-queued-comment-mark'));
  await sleep(20);
  const send = Array.from(find('.md-comment-card').querySelectorAll('button')).find((b) => b.textContent.startsWith('Send'));
  check('one Send takes all five', !!send && send.textContent.startsWith('Send all (5)'), send && send.textContent);
  click(send);
  await sleep(POLL);
  const batch = batches[batches.length - 1];
  check('they went in one batch, each naming its draft', batches.length === 1 && batch.threads.length === 4
    && batch.followUps.length === 1 && batch.threads.every((t) => t.threadId),
  batch && batch.threads.map((t) => t.threadId));
  check('the one whose words are gone went as it stood', batch.threads.some((t) => t.keep && t.body === 'about foxtrot'));
  check('sent, the store holds no drafts', draftThreads().length === 0 && !replyDraft(), draftBodies());
  check('and every thread the batch named went at one turn', stores[A].turn === 2
    && stores[A].threads.filter((t) => t.messages.some((m) => m.turn === 2)).length === 5, stores[A].turn);
  check('the page shows them sent', queuedMarks().length === 0 && unplaced().length === 0 && !edited());

  // Sent, nothing comes back as a draft.
  viewer.close();
  await sleep(40);
  await viewer.open({ filePath: A });
  await sleep(60);
  check('sent work does not come back as drafts', queuedMarks().length === 0 && !draftRow() && !edited() && !unplaced().length,
    { queued: queuedMarks(), draft: !!draftRow(), edited: edited() });

  // While the document is up, a queued draft follows its block through the
  // agent's rewrite, and the store's draft moves with it.
  await comment('Bravo', 'one more');
  await restAway();
  disk[A] = disk[A].replace('Bravo paragraph takes the queued comment.', 'Bravo paragraph, rewritten while it waited.');
  mtime[A] += 1;
  await sleep(POLL);
  const moved = draftThreads().find((t) => t.messages[0].body === 'one more');
  check('a queued draft follows its block through a rewrite', queuedMarks().length === 1 && shows('rewritten while it waited'),
    queuedMarks());
  check('and its draft in the store moves with it', moved && moved.anchor.snippet === 'Bravo paragraph, rewritten while it waited.',
    moved && moved.anchor);

  // The store is the truth for what rests: a draft another window writes on
  // the document draws at the next poll, and goes when it is taken back.
  applyDrafts(stores[A], [], { drafts: [{ key: 'w', body: 'from another window',
    anchor: { snippet: 'Charlie paragraph takes the comment still being typed.', wholeBlock: true } }] }, { anchor: mdAnchor });
  await sleep(POLL);
  check('a draft another window writes draws at the next poll',
    queuedMarks().some((t) => t.includes('from another window')) && queuedMarks().length === 2, queuedMarks());
  stores[A].threads = stores[A].threads.filter((t) => !t.messages.some((m) => m.body === 'from another window'));
  await sleep(POLL);
  check('and goes when that window takes it back', queuedMarks().length === 1 && queuedMarks()[0].includes('one more'), queuedMarks());

  // A write that fails says so, keeps the words, and writes them again.
  failNextSync = true;
  await comment('Charlie', 'kept through a failed write');
  await restAway();
  check('a failed write says so', toasts.some((t) => /Could not keep your unsent words/.test(t)), toasts);
  check('and keeps the words on the page', queuedMarks().some((t) => t.includes('kept through')), queuedMarks());
  await sleep(POLL);
  check('the next poll writes them again', draftBodies().includes('kept through a failed write'), draftBodies());

  // The same for a reply's words, and for a saved comment's new ones.
  failNextSync = true;
  await openReplyOn('t-asked');
  typeInto(find('.md-thread-reply textarea'), 'a reply kept through one too');
  await restAway();
  await sleep(POLL);
  check('a reply a failed write left out stays in its card', !!draftRow() && draftRow().textContent.includes('kept through one too'),
    draftRow() && draftRow().textContent);
  check('and is written again', replyDraft() && replyDraft().body === 'a reply kept through one too', replyDraft());
  failNextSync = true;
  click(findAll('.md-queued-comment-mark').find((m) => m.textContent.includes('kept through a failed write')));
  await sleep(20);
  typeInto(find('.md-comment-card textarea'), 'reworded through a failed write');
  await restAway();
  await sleep(POLL);
  check('new words on a saved comment stay too', queuedMarks().some((m) => m.includes('reworded through')), queuedMarks());
  check('and take the old ones\' place in the store', draftBodies().includes('reworded through a failed write')
    && !draftBodies().includes('kept through a failed write'), draftBodies());

  // A poll's read that a draft write crossed is old news: it lacks the draft
  // just written, and must not draw the page without it.
  slowRead = true;
  await comment('Delta', 'typed as a read went out');
  await new Promise((r) => { onReadStart = r; });
  await restAway();
  await sleep(400);
  slowRead = false;
  check('a read a write crossed does not draw over the page',
    queuedMarks().some((t) => t.includes('typed as a read went out')), queuedMarks());
  await sleep(POLL);
  check('and the next read finds it in the store', queuedMarks().some((t) => t.includes('typed as a read went out'))
    && draftBodies().includes('typed as a read went out'), draftBodies());

  // Drafts on a table's cell and on words in a paragraph draw where they
  // were, and the next write gives each back as it was read: the page
  // rebuilt them whole, on the same cell and the same words.
  const before = copy(stores[C].threads);
  await viewer.open({ filePath: C });
  await sleep(60);
  const acme = findAll('td').find((td) => td.textContent.includes('Acme'));
  check('a cell\'s draft edit draws in its cell', !!acme && !!acme.querySelector('del.md-pending-del') && /Apex/.test(acme.textContent),
    acme && acme.innerHTML);
  check('a draft on words draws its mark', queuedMarks().some((t) => t.includes('about these words')) && !unplaced().length, queuedMarks());
  await comment('Golf', 'one more to write');
  await restAway('Tables');
  const after = (id) => stores[C].threads.find((t) => t.id === id);
  check('the next write gives the cell\'s edit back as it was read',
    JSON.stringify(after('d-cell').anchor) === JSON.stringify(before[0].anchor)
    && after('d-cell').messages[0].body === before[0].messages[0].body,
  { anchor: after('d-cell').anchor, body: after('d-cell').messages[0].body });
  check('and the comment on words, on the same words',
    JSON.stringify(after('d-words').anchor) === JSON.stringify(before[1].anchor), after('d-words').anchor);
  check('both still drafts, and the new one beside them', draftThreads(C).length === 3, draftBodies(C));

  viewer.close();
  await sleep(40);
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
