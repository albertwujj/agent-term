// A table's cell is what a click points at, driving the REAL
// src/markdown-viewer.js in jsdom.
//
// A table is one block, and it used to be the unit of every click in it: a
// word clicked anywhere armed the whole table and the comment quoted all of
// it, only the table's very last cell had an end to add a word at, an empty
// cell could not be entered, and a click on the start of a cell's first word
// opened an edit in the cell before (the line break between two cells read as
// a space between two words). Now the cell is the unit a click takes, while
// an edit still belongs to the table: one strip, one thread, one seal.
//
// jsdom has no layout, so the hit-test is stubbed: `aim` names the text spot
// caretRangeFromPoint returns, `over` the element under the pointer, and
// every range box contains the click point.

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

async function run() {
  await viewer.open({ filePath: '/fake/cells.md' });
  await sleep(30);

  // --- a click on a cell's word arms that cell, and only it ---
  {
    await clickCell(1, 3, 2); // inside "Works"
    check('a click on a cell\'s word arms the cell, not the editor', !editing() && washed().join() === 'TD:Works on every page', washed());
    check('the table itself wears no wash', !table().classList.contains('md-comment-target-active'));
    check('the bar says typing comments', hint() === 'type to comment', hint());
    key(document, { key: 'Backspace' });
    await sleep(10);
    check('⌫ on an armed cell opens no edit', !editing() && !card() && washed().length === 1);
    key(document, { key: ' ' });
    await sleep(10);
    check('Space turns the page, as on any armed block: no edit, the cell still armed', !editing() && !card() && washed().length === 1);
    await reset();
    check('Esc disarms it', washed().length === 0, washed());
  }

  // --- the comment quotes the cell, with its row and its column ---
  {
    await clickCell(1, 2, 1); // the second "Yes" of its row
    key(document, { key: 'w' });
    await sleep(10);
    check('a letter opens the comment, under the table', !!card() && card().value === 'w'
      && card().closest('.md-comment-card').previousElementSibling === table());
    check('the cell keeps its wash while the card is open', washed().join() === 'TD:Yes' && cell(1, 2).classList.contains('md-comment-target-active'), washed());
    const sent = await send();
    check('the comment quotes the cell', !!sent && sent.anchor.snippet === 'Yes' && sent.anchor.wholeBlock === false, sent && sent.anchor);
    check('its row is the context', !!sent && sent.anchor.context === 'Search Yes Yes Works on every page', sent && sent.anchor.context);
    check('and its column\'s header tells it from the same text beside it', !!sent && sent.anchor.column === 'Beta', sent && sent.anchor.column);
    await reset();
  }
  {
    await clickCell(0, 1, 2); // the header "Alpha"
    key(document, { key: 'r' });
    await sleep(10);
    const sent = await send();
    check('a header cell is a cell: its comment quotes the header in its row, with no column to name',
      !!sent && sent.anchor.snippet === 'Alpha' && sent.anchor.context === 'Feature Alpha Beta Notes' && !('column' in sent.anchor), sent && sent.anchor);
    await reset();
  }
  {
    await clickCell(1, 3, null); // the blank part of a cell that has text
    check('the blank part of a cell with text arms it too', !editing() && washed().join() === 'TD:Works on every page', washed());
    await reset();
  }

  // --- words selected inside a cell take the row as context too ---
  {
    const node = cell(1, 3).firstChild;
    const r = document.createRange();
    r.setStart(node, node.data.indexOf('every'));
    r.setEnd(node, node.data.indexOf('every') + 'every page'.length);
    dom.window.getSelection().removeAllRanges();
    dom.window.getSelection().addRange(r);
    cell(1, 3).dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true }));
    await sleep(10);
    check('a selection in a cell is a selection: letters and digits comment', hint().startsWith('letters and digits comment'), hint());
    key(document, { key: 'q' });
    await sleep(10);
    const sent = await send();
    check('its context is the row, not the whole table',
      !!sent && sent.anchor.snippet === 'every page' && sent.anchor.context === 'Search Yes Yes Works on every page' && sent.anchor.column === 'Notes',
      sent && sent.anchor);
    await reset();
  }

  // --- To edit: a new value typed as a comment replaces the cell's ---
  {
    await clickCell(2, 1, 1); // "No"
    key(document, { key: 'Y' });
    await sleep(10);
    const toEdit = button(document.querySelector('.md-comment-card'), 'To edit');
    check('a cell\'s comment offers To edit', !!toEdit);
    card().value = 'Yes';
    toEdit.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await sleep(10);
    check('To edit replaces the cell\'s text, in that cell', editing() === table() && cells()[2] === 'Export | [No]{ Yes} |  | Planned for later', cells());
    const toComment = button(document.querySelector('.md-editing-strip'), 'To comment');
    toComment.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await sleep(10);
    check('To comment takes it back to a comment on that cell', !editing() && !!card() && card().value === 'Yes' && washed().join() === 'TD:No', washed());
    await reset();
  }

  // --- the start of a cell's first word is the word ---
  {
    await clickCell(1, 1, 0); // before the "Y" of the first "Yes"
    check('a click on the start of a cell\'s first word arms that cell; it opens no edit in the cell before',
      !editing() && washed().join() === 'TD:Yes' && cell(1, 1).classList.contains('md-comment-target-active'), washed());
    await reset();
  }

  // --- every cell has an end ---
  {
    await clickCell(1, 1, 3); // after the first "Yes", a cell mid-row
    check('a click on a cell\'s last letter opens the editor at that cell\'s end',
      editing() === table() && caretCell() === cell(1, 1) && table().classList.contains('md-gap-caret-end'));
    check('the end caret is the cell\'s, not hung off the table', table().classList.contains('md-gap-caret-cell'));
    type(editing(), 'ok');
    check('a word typed there stays in the cell, with its space', cells()[1] === 'Search | Yes{ ok} | Yes | Works on every page', cells());
    await reset();
    check('Esc leaves no caret class behind', !table().classList.contains('md-gap-caret-cell') && !table().getAttribute('style'), table().getAttribute('style'));

    await clickCell(1, 3, 'Works on every page'.length); // the row's last cell
    check('the last cell of a row has its end too', editing() === table() && caretCell() === cell(1, 3));
    type(editing(), 'now');
    check('and takes a word there', cells()[1] === 'Search | Yes | Yes | Works on every page{ now}', cells());
    await reset();
  }

  // --- an empty cell is entered by a click, and filled ---
  {
    await clickCell(2, 2, null);
    check('a click on an empty cell opens the editor in it', editing() === table() && caretCell() === cell(2, 2)
      && table().classList.contains('md-gap-caret-cell'));
    erase(editing());
    check('⌫ in an empty cell strikes nothing in the cell before it', cells()[2] === 'Export | No |  | Planned for later', cells());
    erase(editing(), false);
    check('and Delete nothing in the cell after it', cells()[2] === 'Export | No |  | Planned for later', cells());
    type(editing(), 'Soon');
    check('a word typed there fills that cell', cells()[2] === 'Export | No | {Soon} | Planned for later', cells());
    check('a row holds only its cells', Array.from(table().querySelectorAll('tr')).every((tr) => Array.from(tr.children).every((c) => /^T[DH]$/.test(c.tagName))));
    const before = sentBatches.length;
    key(editing(), { key: 'Enter' });
    await sleep(30);
    const sent = sentBatches.length > before ? sentBatches[sentBatches.length - 1][0] : null;
    check('the edit is the table\'s, the word in its cell\'s place',
      !!sent && /\nNo\n<ins>Soon<\/ins>\nPlanned for later\n/.test(sent.body), sent && sent.body);
  }

  viewer.close();
  console.log(`\n--- Results: ${passed} passed, ${failed} failed ---`);
  process.exit(failed ? 1 : 0);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
