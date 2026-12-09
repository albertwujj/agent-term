// A table full screen takes comments and edits as the page does, driving the
// REAL src/markdown-viewer.js in jsdom.
//
// Full screen shows the page's own table (src/full-view.js), so what
// is queued or pending in one view is there in the other, and crossing
// between them settles what is open as a click elsewhere does. Nothing
// about a cell rests under the table, in either view: at rest it is a mark
// in the cell's corner, a click on the cell opens it in a gap under the
// cell's row, and full screen a count in the bar steps through what is the
// user's to act on. On the page both copies of the table part alike.
// jsdom has no layout and no full screen: where a note lies in its gap, the
// page breaks round it, and the window's own animation, are the table
// end-to-end tests' (test/e2e/md-table-fullscreen.mjs, md-table-page-notes.mjs).

const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
  pretendToBeVisual: true,
});
global.window = dom.window;
global.document = dom.window.document;
global.Node = dom.window.Node;
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { platform: 'MacIntel' },
});
global.requestAnimationFrame = dom.window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
global.cancelAnimationFrame = dom.window.cancelAnimationFrame = (id) => clearTimeout(id);
dom.window.matchMedia = dom.window.matchMedia || (() => ({
  matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
}));
if (!dom.window.CSS) dom.window.CSS = { escape: (s) => s };
if (!dom.window.CSS.highlights) dom.window.CSS.highlights = new Map();
if (!dom.window.Highlight) dom.window.Highlight = class { constructor(...ranges) { this.ranges = ranges; } };
const BOX = { width: 10, height: 10, left: 0, right: 10, top: 0, bottom: 10 };
dom.window.Range.prototype.getClientRects = () => [BOX];
dom.window.Range.prototype.getBoundingClientRect = () => BOX;

let aimed = null;
let over = null;
document.caretRangeFromPoint = () => {
  if (!aimed || !aimed.node.isConnected) return null;
  const r = document.createRange();
  r.setStart(aimed.node, aimed.offset);
  r.collapse(true);
  return r;
};
document.elementFromPoint = () => (over && over.isConnected ? over : null);

const { createMarkdownViewer } = require('../src/markdown-viewer');

const FIXTURE = [
  '# Cells',
  '',
  'A paragraph before the table.',
  '',
  '| Feature | Alpha | Beta | Notes |',
  '| --- | --- | --- | --- |',
  '| Search | Yes | Yes | Works on every page |',
  '| Export | No |  | Planned for later |',
  '',
  'A paragraph after the table.',
].join('\n');

const sentBatches = [];
const store = { version: 1, turn: 1, threads: [] };
const noop = () => {};
const viewer = createMarkdownViewer({
  readMarkdownFile: async () => ({ success: true, path: '/fake/cells.md', content: FIXTURE, mtimeMs: 1, size: FIXTURE.length }),
  statMarkdownFile: async () => ({ success: true, mtimeMs: 1, size: FIXTURE.length }),
  submitMarkdownThreads: async ({ threads }) => {
    sentBatches.push(threads);
    store.turn += 1;
    store.threads = store.threads.concat(threads.map((t, i) => ({
      id: `t-${store.turn}-${i}`, anchor: t.anchor, anchor_status: 'ok',
      messages: [{ author: 'user', body: t.body, ts: store.turn * 10 + i, turn: store.turn }]
        .concat(t.note ? [{ author: 'user', body: t.note, ts: store.turn * 10 + i, turn: store.turn }] : []),
    })));
    return { success: true, data: store };
  },
  preflightMarkdownRunbook: async () => ({ runbook: '/fake/agent-threads/md/user-intent.md' }),
  requestRunbookClone: async () => ({ ok: true }),
  readMarkdownThreads: async () => ({ success: true, data: store }),
  addMarkdownThreadMessage: async () => ({ success: true, data: store }),
  writeMarkdownFile: async () => ({ success: false }),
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
const table = () => primary().querySelector('table');
const editing = () => primary().querySelector('.md-rendered-editing');
const hint = () => (document.querySelector('.md-bar-hint.on') || { textContent: '' }).textContent;
const card = () => document.querySelector('.md-comment-card textarea');
const button = (root, label) => root && Array.from(root.querySelectorAll('button'))
  .find((b) => b.textContent.startsWith(label));
// The cell at body row `r` (0 is the header row), column `c`, of the left page's table.
const cell = (r, c) => table().querySelectorAll('tr')[r].children[c];
const washed = () => Array.from(primary().querySelectorAll('.md-comment-target-active'))
  .map((el) => `${el.tagName}:${el.textContent.trim()}`);
const marks = (el) => el.innerHTML
  .replace(/<del class="md-pending-del">/g, '[').replace(/<\/del>/g, ']')
  .replace(/<ins class="md-pending-ins"[^>]*>/g, '{').replace(/<\/ins>/g, '}')
  .replace(/<[^>]+>/g, '');
const cells = () => Array.from(table().querySelectorAll('tr')).map((tr) => Array.from(tr.children).map(marks).join(' | '));

// Click cell (r, c) with the hit-test landing `offset` characters into its
// text (null: on the cell itself, as in an empty cell or its blank part).
async function clickCell(r, c, offset) {
  const el = cell(r, c);
  over = el;
  const text = el.firstChild && el.firstChild.nodeType === 3 ? el.firstChild : null;
  aimed = offset == null || !text ? { node: el, offset: 0 } : { node: text, offset };
  el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, clientX: 5, clientY: 5, detail: 1 }));
  await sleep(10);
  return el;
}
function type(el, data) {
  for (const ch of data) {
    el.dispatchEvent(new dom.window.InputEvent('beforeinput', {
      inputType: 'insertText', data: ch, bubbles: true, cancelable: true,
    }));
  }
}
// A beforeinput delete at the caret, as Chromium hands it over.
function erase(el, backward = true) {
  const ev = new dom.window.InputEvent('beforeinput', {
    inputType: backward ? 'deleteContentBackward' : 'deleteContentForward', bubbles: true, cancelable: true,
  });
  ev.getTargetRanges = () => [];
  el.dispatchEvent(ev);
}
const key = (el, init) => el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
const caretCell = () => {
  const s = dom.window.getSelection();
  const node = s.rangeCount ? s.getRangeAt(0).startContainer : null;
  const el = node && (node.nodeType === 3 ? node.parentElement : node);
  return el && el.closest('td, th');
};

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail !== undefined ? `  ${JSON.stringify(detail)}` : ''}`); }
}

// Esc down the ladder until nothing is open; one Esc past that would roll
// the band up.
async function reset() {
  for (let i = 0; i < 4; i++) {
    if (editing()) key(editing(), { key: 'Escape' });
    else if (card()) key(card(), { key: 'Escape' });
    else if (document.querySelector('.md-bar-hint.on')) key(document, { key: 'Escape' });
    else break;
    await sleep(5);
  }
  aimed = null;
  over = null;
}
async function send() {
  const before = sentBatches.length;
  card().dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }));
  await sleep(30);
  const sent = sentBatches.length > before ? sentBatches[sentBatches.length - 1] : [];
  return sent.length ? sent[sent.length - 1] : null;
}

const { tableFocusRules } = require('../src/full-view');
const host = () => document.querySelector('.md-viewer-scroll');
const inTable = () => host().classList.contains('md-table-focus');
// The queued comments' rows on a page copy. Sorted: a row put back is laid
// after the others, whatever its place in the queue.
const queued = (pane = 0) => Array.from(document.querySelectorAll('.md-viewer-body')[pane].querySelectorAll('.md-queued-comment-mark'))
  .map((el) => el.textContent.trim()).sort();
const waiting = () => {
  const group = document.querySelector('.md-full-view-pending');
  return group && !group.hidden ? group.querySelector('.md-full-view-count').textContent : '';
};
// The cells of one page's copy that wear the queued mark, and what each says.
const marked = (pane = 0) => Array.from(document.querySelectorAll('.md-viewer-body')[pane].querySelectorAll('.md-cell-waiting'))
  .map((el) => `${el.textContent.trim()}: ${el.title}`);
// What lies in a gap under a row of the left page's table, as kind@row,col;
// and the rows that are parted for one.
const KIND = { 'md-comment-card': 'composer', 'md-comment-card-spacer': 'blank', 'md-queued-comment-mark': 'comment', 'md-pending-note-mark': 'note',
  'md-thread-waiting-line': 'line', 'md-thread-card': 'card' };
const kindOf = (el) => KIND[Object.keys(KIND).find((name) => el.classList.contains(name))] || el.className;
const copy = (pane) => document.querySelectorAll('.md-viewer-body')[pane];
const inGap = (pane = 0) => Array.from(copy(pane).querySelectorAll('.md-in-gap')).map((el) => `${kindOf(el)}@${el.getAttribute('data-md-cell')}`).sort();
const shut = (pane = 0) => Array.from(copy(pane).querySelectorAll('.md-gap-shut')).map((el) => `${kindOf(el)}@${el.getAttribute('data-md-cell')}`).sort();
const parted = (pane = 0) => Array.from(copy(pane).querySelector('table').querySelectorAll('tr'))
  .map((tr, i) => (tr.classList.contains('md-row-gap') ? i : null)).filter((i) => i != null);
const sendShown = () => { const el = document.querySelector('.md-full-view-send'); return !!el && !el.hidden; };
const press = (selector) => {
  const el = document.querySelector(selector);
  el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
};
// What the queued comments' highlight covers, per page copy.
const highlighted = () => {
  const highlight = dom.window.CSS.highlights.get('md-comment-selection');
  return highlight ? highlight.ranges.map((range) => range.toString()) : [];
};
async function expand() {
  cell(0, 0).dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true, detail: 2, clientX: 5, clientY: 5 }));
  await sleep(20);
}

async function run() {
  await viewer.open({ filePath: '/fake/cells.md' });
  await sleep(30);

  check('the view\'s rules quote the table\'s id', tableFocusRules('a"b').includes('[data-md-anchor-id="a\\"b"]'));

  // --- a search on the pages is of the document ---
  check('on the pages a search finds what is said round the table', viewer.runSearch('paragraph').matchCount === 2
    && viewer.getSearchHost() === null);
  viewer.closeSearch();

  // --- what is queued on the page is in the table, and a composer left open goes in as its queued row ---
  {
    await clickCell(1, 3, 2); // "Works on every page"
    key(document, { key: 'a' });
    await sleep(10);
    await clickCell(2, 1, 1); // "No": the first comment rests, this cell is armed
    check('a comment queued on the page', queued().join() === 'a' && queued(1).join() === 'a', [queued(), queued(1)]);
    key(document, { key: 'b' });
    await sleep(10);
    check('a second one is being typed', !!card() && card().value === 'b');
    await expand();
    check('a double click on the header row opens the table over the screen', inTable() && host().getAttribute('role') === 'region');
    check('the composer left open rests as its queued row, like the one before it', !card() && queued().join() === 'a,b', queued());
    check('it opens with nothing armed', washed().length === 0 && hint() === '', [washed(), hint()]);
    check('the bar counts what waits', waiting() === '2 comments', waiting());
    check('each cell a comment waits on is marked, and says it to a resting pointer',
      marked().join(' / ') === 'Works on every page: a / No: b', marked());
    check('and the mark is all that shows of it: no row rests under the table',
      shut().join() === 'comment@1,3,comment@2,1' && inGap().length === 0 && parted().length === 0, [shut(), inGap(), parted()]);
    check('the key guide is in the view\'s bar', !!document.querySelector('.md-full-view-bar .md-bar-hint'));
    check('the button out names the view it goes to, the three columns, with an arrow before its sign', (() => {
      const out = document.querySelector('.md-full-view-close');
      return out.getAttribute('aria-label') === 'Three columns' && out.dataset.view === 'column' && out.title === 'Back to Three columns (Esc)'
        && !!out.querySelector('svg.at-view-sign') && out.textContent === '\u2190';
    })());
    // A search full screen is of the table shown, and its bar is the view's.
    check('full screen a search is of the table alone', viewer.runSearch('paragraph').matchCount === 0
      && viewer.runSearch('Yes').matchCount === 2, [viewer.runSearch('paragraph'), viewer.runSearch('Yes')]);
    check('and its bar is drawn in the view', viewer.getSearchHost() === host());
    viewer.closeSearch();
  }

  // --- the same click, the same letter ---
  {
    await clickCell(2, 3, 2); // "Planned for later"
    check('a click arms the cell', washed().join() === 'TD:Planned for later' && hint() === 'type to comment', [washed(), hint()]);
    key(document, { key: 'c' });
    await sleep(10);
    check('a letter opens the composer in a gap under the cell\'s row', !!card() && card().value === 'c'
      && inGap().join() === 'composer@2,3' && parted().join() === '2', [inGap(), parted()]);
    key(card(), { key: 'Escape' });
    await sleep(10);
    check('Esc closes the composer and its gap, and leaves the table up', !card() && inTable() && parted().length === 0, parted());
    await clickCell(2, 3, 2);
    key(document, { key: 'Escape' });
    await sleep(10);
    check('Esc disarms the cell and leaves the table up', washed().length === 0 && inTable());
  }

  // --- a marked cell shows its comment again ---
  {
    await clickCell(1, 3, 2);
    check('a click on a marked cell opens the comment waiting on it, under its row', !!card() && card().value === 'a' && queued().join() === 'b'
      && inGap().join() === 'composer@1,3' && parted().join() === '1', [card() && card().value, queued(), inGap(), parted()]);
    card().value = 'a, revised';
    card().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    await clickCell(2, 2, null); // an empty cell beside it: a click elsewhere
    await reset();
    check('and a click elsewhere rests it as revised, in its place', !card() && queued().join() === 'a, revised,b'
      && marked().join(' / ') === 'Works on every page: a, revised / No: b', [queued(), marked()]);
    await clickCell(1, 3, 2);
    card().value = 'a';
    card().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    key(card(), { key: 'Escape' });
    await sleep(10);
    check('Esc leaves it as it was', !card() && queued().join() === 'a, revised,b', queued());
    await clickCell(1, 3, 2);
    card().value = 'a';
    card().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    await clickCell(2, 3, 2);
    await reset();
    check('(put back for what follows)', queued().join() === 'a,b', queued());
  }

  // --- the count opens what waits; Esc puts it back ---
  {
    press('.md-full-view-count');
    await sleep(10);
    check('the count opens the first queued comment', !!card() && card().value === 'a' && queued().join() === 'b', [card() && card().value, queued()]);
    press('.md-full-view-count');
    await sleep(10);
    check('and then the next, the first back in its place', !!card() && card().value === 'b' && queued().join() === 'a', [card() && card().value, queued()]);
    key(card(), { key: 'Escape' });
    await sleep(10);
    check('Esc rests it again', !card() && queued().join() === 'a,b', queued());
  }

  // --- an edit made here, before a queued comment's cell, and the view closed on it ---
  {
    check('the queued comments are marked on their words', highlighted().filter((t) => t === 'Works on every page').length === 2
      && highlighted().filter((t) => t === 'No').length === 2, highlighted());
    await clickCell(1, 1, 3); // the end of "Yes", two cells before "Works on every page"
    check('a click at a cell\'s end edits in place', !!editing() && caretCell() === cell(1, 1));
    type(editing(), ' maybe');
    await sleep(10);
    check('the bar counts the edit once it rests', waiting() === '2 comments', waiting());
    press('.md-full-view-close');
    await sleep(30);
    check('the button out leaves the table for the three columns, though it was opened from the pages',
      !inTable() && host().classList.contains('md-column-focus') && host().getAttribute('aria-label') === 'Three columns', host().className);
    check('the open edit rests on both pages, as after a click elsewhere', !editing()
      && cells()[1] === 'Search | Yes{ maybe} | Yes | Works on every page'
      && Array.from(document.querySelectorAll('.md-viewer-body')[1].querySelectorAll('ins.md-pending-ins')).map((el) => el.textContent).join() === ' maybe', cells());
    check('the queued comments are on both pages', queued().join() === 'a,b' && queued(1).join() === 'a,b', [queued(), queued(1)]);
    check('and still marked on their own words, past the words typed in before them',
      highlighted().filter((t) => t === 'Works on every page').length === 2 && highlighted().filter((t) => t === 'No').length === 2, highlighted());
    check('the key guide stays in the view\'s bar, which is the column\'s now', !!document.querySelector('.md-full-view-bar .md-bar-hint'));
    check('the page\'s cells wear the marks the table did, the edited cell\'s among them, on both pages',
      marked().join(' / ') === 'Yes maybe:  / Works on every page: a / No: b' && marked(1).join(' / ') === marked().join(' / '),
      [marked(), marked(1)]);
  }

  // --- back in the table: the edit and the comments are there, and the bar sends them ---
  {
    await expand();
    check('the pending edit and the queued comments are in the table', inTable() && cells()[1] === 'Search | Yes{ maybe} | Yes | Works on every page'
      && queued().join() === 'a,b', [cells(), queued()]);
    check('the bar counts them all', waiting() === '2 comments · 1 edit', waiting());
    check('the edit\'s note rests shut with the comments, its cell marked', shut().join() === 'comment@1,3,comment@2,1,note@1,1'
      && marked()[0] === 'Yes maybe: ', [shut(), marked()]);
    press('.md-full-view-count');
    await sleep(10);
    check('the count opens the first marked cell in the table\'s order: the edit\'s note, under its row',
      !card() && inGap().join() === 'note@1,1' && parted().join() === '1', [inGap(), parted()]);
    press('.md-full-view-count');
    await sleep(10);
    check('and then the next, a comment, for typing; the cell opened by hand stays open',
      !!card() && card().value === 'a' && inGap().join() === 'composer@1,3,note@1,1', [card() && card().value, inGap()]);
    key(card(), { key: 'Escape' });
    await sleep(10);
    check('Esc rests the comment', !card() && inGap().join() === 'note@1,1' && inTable(), inGap());
    key(document, { key: 'Escape' });
    await sleep(10);
    check('Esc closes the cell opened by hand, and leaves the table up', inGap().length === 0 && parted().length === 0 && inTable(), [inGap(), parted()]);
    const before = sentBatches.length;
    press('.md-full-view-send');
    await sleep(40);
    const sent = sentBatches.length > before ? sentBatches[sentBatches.length - 1] : [];
    check('the bar\'s Send hands off the edit and both comments', sent.length === 3
      && sent.filter((t) => t.body.startsWith('[Edit]')).length === 1
      && sent.map((t) => t.body).includes('a') && sent.map((t) => t.body).includes('b'), sent.map((t) => t.body));
    const first = sent.find((t) => t.body === 'a');
    check('a comment queued before the edit still quotes its own cell', !!first && first.anchor.snippet === 'Works on every page'
      && first.anchor.column === 'Notes', first && first.anchor);
    check('the table stays up, and nothing waits', inTable() && waiting() === '' && queued().length === 0, [waiting(), queued()]);
  }

  // --- what was sent is a gray corner; a click on its cell opens the thread under the row ---
  {
    const sentCells = () => Array.from(primary().querySelectorAll('.md-cell-sent')).map((el) => el.textContent.trim());
    check('each sent thread rests shut, its cell marked', shut().join() === 'line@1,1,line@1,3,line@2,1' && inGap().length === 0
      && sentCells().join(' / ') === 'Yes maybe / Works on every page / No', [shut(), sentCells()]);
    await clickCell(1, 3, 2);
    check('a click on a sent cell opens its thread as a card under the row, and arms the cell',
      inGap().join() === 'card@1,3' && parted().join() === '1' && washed().join() === 'TD:Works on every page', [inGap(), parted(), washed()]);
    check('the gap has a close of its own', primary().querySelectorAll('.md-cell-gap-close').length === 1);
    press('.md-cell-gap-close');
    await sleep(10);
    check('which folds the thread back to its corner', inGap().length === 0 && parted().length === 0
      && shut().join() === 'line@1,1,line@1,3,line@2,1', [inGap(), shut()]);
    // The agent asks back on the comment at "No".
    const asked = store.threads.find((t) => t.messages[0].body === 'b');
    asked.messages.push({ author: 'agent', body: 'Which release?', ts: 99, turn: store.turn });
    asked.status = 'asked';
    await sleep(1400); // one poll
    check('a thread the agent asked back on stands open under its row, without a click',
      inGap().join() === 'card@2,1' && parted().join() === '2', [inGap(), parted()]);
    check('its cell\'s corner is the yellowish one again', cell(2, 1).classList.contains('md-cell-asks') && cell(2, 1).classList.contains('md-cell-sent'));
    check('the bar counts it, with nothing to send', waiting() === '1 needs you' && !sendShown(), [waiting(), sendShown()]);
    press('.md-cell-gap-close');
    await sleep(10);
    check('its close folds the card by hand: the corner and the count stay', inGap().length === 0
      && cell(2, 1).classList.contains('md-cell-asks') && waiting() === '1 needs you', [inGap(), waiting()]);
    press('.md-full-view-count');
    await sleep(10);
    check('and the count opens it again', inGap().join() === 'card@2,1', inGap());
    press('.md-cell-gap-close');
    await sleep(10);
  }

  // --- Esc closes it last, and the cell armed here is armed on the page ---
  {
    await clickCell(2, 0, 2); // "Export"
    check('a cell armed in the table', washed().join() === 'TD:Export', washed());
    press('.md-full-view-close');
    await sleep(30);
    check('is the cell armed on the page after Close', !inTable() && washed().join() === 'TD:Export' && hint().startsWith('type to comment'), [washed(), hint()]);
    await reset();
    await expand();
    key(document, { key: 'Escape' });
    await sleep(30);
    check('with nothing open, Esc closes the table', !inTable());
    check('and not the document under it', viewer.isVisible() && !!table());
  }

  // --- on the page a cell's notes are shown the same way, in both copies of the table ---
  {
    const both = (read) => `${read(0).join()} | ${read(1).join()}`;
    // The table was left for the column: the pages are its button away.
    press('.md-full-view-pages');
    await sleep(30);
    check('the column\'s button to the two columns gives the pages back, and the band its key guide',
      !host().classList.contains('md-full-view') && !host().hasAttribute('role') && !document.querySelector('.md-full-view-bar') && !!document.querySelector('.md-bar-hint'));
    check('back on the page the sent threads rest shut in both copies, as their cells\' marks',
      both(shut) === 'line@1,1,line@1,3,line@2,1 | line@1,1,line@1,3,line@2,1' && both(inGap) === ' | ' && both(parted) === ' | ',
      [both(shut), both(inGap), both(parted)]);
    await clickCell(1, 3, 2);
    check('a click on a marked cell opens its thread under its row, in both copies, and arms the cell',
      both(inGap) === 'card@1,3 | card@1,3' && both(parted) === '1 | 1' && washed().join() === 'TD:Works on every page',
      [both(inGap), both(parted), washed()]);
    key(document, { key: 'Escape' });
    await sleep(10);
    check('Esc disarms the cell, and the cell opened by hand stays open: on the page Esc is the band\'s',
      washed().length === 0 && both(inGap) === 'card@1,3 | card@1,3', [washed(), both(inGap)]);
    press('.md-cell-gap-close');
    await sleep(10);
    check('its close shuts it in both', both(inGap) === ' | ' && both(parted) === ' | ', [both(inGap), both(parted)]);
    await clickCell(2, 3, 2);
    key(document, { key: 'z' });
    await sleep(10);
    check('a letter opens the composer under its cell\'s row, and its blank in the other copy lies in the same gap there',
      !!card() && both(inGap) === 'composer@2,3 | blank@2,3' && both(parted) === '2 | 2', [both(inGap), both(parted)]);
    check('the blank has no close of its own', copy(0).querySelectorAll('.md-cell-gap-close').length === 1
      && copy(1).querySelectorAll('.md-cell-gap-close').length === 0);
    await clickCell(0, 0, 2);
    check('a click elsewhere queues it: its row is shut in both copies and its cell marked',
      !card() && both(inGap) === ' | ' && both(parted) === ' | ' && queued().join() === 'z' && queued(1).join() === 'z'
      && shut().includes('comment@2,3') && shut(1).includes('comment@2,3') && cell(2, 3).classList.contains('md-cell-waiting'),
      [both(inGap), both(shut), queued()]);
    await reset();
    await clickCell(2, 3, 2);
    check('and a click on its cell opens it for typing again, under its row', !!card() && card().value === 'z'
      && both(inGap) === 'composer@2,3 | blank@2,3', [card() && card().value, both(inGap)]);
    key(card(), { key: 'Escape' });
    await sleep(10);
    check('Esc rests it', !card() && queued().join() === 'z' && both(inGap) === ' | ', [queued(), both(inGap)]);
    // A header cell's quote has no column to name in its anchor: sent, it is still that cell's.
    await reset();
    await clickCell(0, 2, 2);
    key(document, { key: 'h' });
    await sleep(10);
    const header = await send();
    await sleep(1400); // one poll
    check('a comment on a header cell is sent with no column', !!header && header.body === 'h' && !header.anchor.column, header && header.anchor);
    check('and still rests as that cell\'s mark, not as a row under the table',
      cell(0, 2).classList.contains('md-cell-sent') && shut().includes('line@0,2') && shut(1).includes('line@0,2'), [shut(), shut(1)]);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
