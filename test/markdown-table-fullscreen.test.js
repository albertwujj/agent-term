// A table full screen takes comments and edits as the page does, driving the
// REAL src/markdown-viewer.js in jsdom.
//
// Full screen shows the page's own table (src/table-inspector.js), so what
// is queued or pending in one view is there in the other, and crossing
// between them settles what is open as a click elsewhere does. A comment
// there is a spreadsheet's: a box at its cell, with a grip; a mark in the
// corner of a cell one waits on, which a click opens again; and a count in
// the bar that steps through them.
// jsdom has no layout and no full screen: where the bubble sits, and the
// window's own animation, are test/e2e/md-table-fullscreen.mjs's.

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
  submitMarkdownThreads: async ({ threads }) => { sentBatches.push(threads); return { success: true, data: store }; },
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

const { tableFocusRules } = require('../src/table-inspector');
const host = () => document.querySelector('.md-viewer-scroll');
const inTable = () => host().classList.contains('md-table-focus');
// The queued comments' rows on a page copy. Sorted: a row put back is laid
// after the others, whatever its place in the queue.
const queued = (pane = 0) => Array.from(document.querySelectorAll('.md-viewer-body')[pane].querySelectorAll('.md-queued-comment-mark'))
  .map((el) => el.textContent.trim()).sort();
const waiting = () => {
  const group = document.querySelector('.md-table-focus-pending');
  return group && !group.hidden ? group.querySelector('.md-table-focus-count').textContent : '';
};
// The cells of one page's copy that wear the queued mark, and what each says.
const marked = (pane = 0) => Array.from(document.querySelectorAll('.md-viewer-body')[pane].querySelectorAll('.md-cell-waiting'))
  .map((el) => `${el.textContent.trim()}: ${el.title}`);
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
    check('the key guide is in the view\'s bar', !!document.querySelector('.md-table-focus-bar .md-bar-hint'));
  }

  // --- the same click, the same letter ---
  {
    await clickCell(2, 3, 2); // "Planned for later"
    check('a click arms the cell', washed().join() === 'TD:Planned for later' && hint() === 'type to comment', [washed(), hint()]);
    key(document, { key: 'c' });
    await sleep(10);
    const bubble = card() && card().closest('.md-comment-card');
    check('a letter opens the composer, with the grip a bubble has', !!bubble && card().value === 'c' && !!bubble.querySelector('.md-card-grip'));
    key(card(), { key: 'Escape' });
    await sleep(10);
    check('Esc closes the composer and leaves the table up', !card() && inTable());
    await clickCell(2, 3, 2);
    key(document, { key: 'Escape' });
    await sleep(10);
    check('Esc disarms the cell and leaves the table up', washed().length === 0 && inTable());
  }

  // --- a marked cell shows its comment again ---
  {
    await clickCell(1, 3, 2);
    check('a click on a marked cell opens the comment waiting on it', !!card() && card().value === 'a' && queued().join() === 'b',
      [card() && card().value, queued()]);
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
    press('.md-table-focus-count');
    await sleep(10);
    check('the count opens the first queued comment', !!card() && card().value === 'a' && queued().join() === 'b', [card() && card().value, queued()]);
    press('.md-table-focus-count');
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
    press('.md-table-focus-close');
    await sleep(30);
    check('Close gives the page back', !inTable() && !host().hasAttribute('role'));
    check('the open edit rests on both pages, as after a click elsewhere', !editing()
      && cells()[1] === 'Search | Yes{ maybe} | Yes | Works on every page'
      && Array.from(document.querySelectorAll('.md-viewer-body')[1].querySelectorAll('ins.md-pending-ins')).map((el) => el.textContent).join() === ' maybe', cells());
    check('the queued comments are on both pages', queued().join() === 'a,b' && queued(1).join() === 'a,b', [queued(), queued(1)]);
    check('and still marked on their own words, past the words typed in before them',
      highlighted().filter((t) => t === 'Works on every page').length === 2 && highlighted().filter((t) => t === 'No').length === 2, highlighted());
    check('the key guide is back in the band\'s bar', !document.querySelector('.md-table-focus-bar') && !!document.querySelector('.md-bar-hint'));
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
    press('.md-table-focus-count');
    await sleep(10);
    key(card(), { key: 'Escape' });
    await sleep(10);
    const before = sentBatches.length;
    press('.md-table-focus-send');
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

  // --- Esc closes it last, and the cell armed here is armed on the page ---
  {
    await clickCell(2, 0, 2); // "Export"
    check('a cell armed in the table', washed().join() === 'TD:Export', washed());
    press('.md-table-focus-close');
    await sleep(30);
    check('is the cell armed on the page after Close', !inTable() && washed().join() === 'TD:Export' && hint().startsWith('type to comment'), [washed(), hint()]);
    await reset();
    await expand();
    key(document, { key: 'Escape' });
    await sleep(30);
    check('with nothing open, Esc closes the table', !inTable());
    check('and not the document under it', viewer.isVisible() && !!table());
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
