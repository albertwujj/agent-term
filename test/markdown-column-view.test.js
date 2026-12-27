// The document in one column, full screen, driving the REAL
// src/markdown-viewer.js in jsdom.
//
// A spread's pages turn; the column (src/full-view.js) is the left page's
// own article, scrolling, in the middle of the screen. A double click in the
// blank beside a block opens it with that block in the middle, the keys and
// the wheel scroll it, a comment queued in it is queued on the page, the
// agent's write keeps the reader's place by its block, and Esc leaves it
// once nothing is armed. A jump from the terminal to a line opens it on
// that line's block. The terminal is beside it all the while (the real
// src/terminal-dock.js around a terminal that records what is asked of it):
// its keys are the CLI's, a table sends it home, and its width follows what
// can be seen of it. jsdom has no layout and no full screen: the boxes
// below stand in for one (every block 80px tall, 100px apart), and what the
// screen really shows is test/e2e/md-column-view.mjs and
// test/e2e/md-column-terminal.mjs.

const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><head></head><body><div id="terminal"><textarea class="xterm-helper-textarea"></textarea></div></body></html>', {
  pretendToBeVisual: true,
});
global.window = dom.window;
global.document = dom.window.document;
global.Node = dom.window.Node;
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { platform: 'Win32' }, // no window animation to wait for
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
document.caretRangeFromPoint = () => {
  if (!aimed || !aimed.node.isConnected) return null;
  const r = document.createRange();
  r.setStart(aimed.node, aimed.offset);
  r.collapse(true);
  return r;
};
document.elementFromPoint = () => null;

// A layout to stand on. Two pages 700 wide, 800 tall, their text 20px in
// from each side; in the column one page, the screen's width, its text in
// the middle. A block is 80px tall and the blocks 100px apart, from the top
// of the article, which scrolls with its page.
const SCREEN = 800;
const host = () => document.querySelector('.md-viewer-scroll');
const inColumn = () => host().classList.contains('md-column-focus');
const box = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
const NONE = box(0, 0, 0, 0);
function boxOf(el) {
  const pane = el.closest && el.closest('.md-spread-pane');
  if (!pane) return NONE;
  const right = pane.classList.contains('secondary');
  if (right && inColumn()) return NONE; // the column shows one page
  const paneLeft = inColumn() ? 0 : (right ? 760 : 0);
  const paneWidth = inColumn() ? 1500 : 700;
  const textLeft = inColumn() ? 400 : paneLeft + 20;
  const textWidth = inColumn() ? 700 : 660;
  const viewport = pane.querySelector('.md-page-viewport');
  if (el === pane || el === viewport) return box(paneLeft, 0, paneWidth, SCREEN);
  const article = pane.querySelector('.md-viewer-body');
  const scrolled = right ? 0 : viewport.scrollTop;
  if (el === article) return box(textLeft, -scrolled, textWidth, 5000);
  const block = el.closest('[data-md-anchor-id]');
  if (!block || !article.contains(block)) return NONE;
  const index = Array.from(article.querySelectorAll('[data-md-anchor-id]')).indexOf(block);
  return box(textLeft, index * 100 - scrolled, textWidth, 80);
}
dom.window.Element.prototype.getBoundingClientRect = function getBoundingClientRect() { return boxOf(this); };
dom.window.Element.prototype.getClientRects = function getClientRects() {
  const rect = boxOf(this);
  return rect.height ? [rect] : [];
};
Object.defineProperty(dom.window.HTMLElement.prototype, 'clientHeight', {
  configurable: true,
  // A side of the terminal's (src/terminal-dock.js) is 500 high: more rows
  // than the terminal has.
  get() { return this.classList.contains('md-page-viewport') ? SCREEN : this.classList.contains('at-terminal-body') ? 500 : 0; },
});

const { createMarkdownViewer } = require('../src/markdown-viewer');

// A heading, twenty paragraphs, and a table at the end to open over the column.
const source = ({ lead = [] } = {}) => ['# Column', ...lead, ...Array.from({ length: 20 }, (_, k) => `Paragraph ${k + 1} has a few words.`),
  '| Service | Owner |\n| --- | --- |\n| svc-1 | team-a |\n| svc-2 | team-b |'].join('\n\n');
let disk = source();
let mtime = 1;
// The window's search bar, as the renderer keeps it: open or not, and the
// viewer's own search opened and closed with it.
let searches = 0;
let searchScope = ''; // what the last search was asked to be of
const searchBar = { isOpen: false, scope: 'markdown' };
const store = { version: 1, turn: 1, threads: [] };
const noop = () => {};
// The shell's terminal: 150 columns by 24 rows at home, cells 8 by 16.
const { createTerminalDock } = require('../src/terminal-dock');
const terminalEl = document.getElementById('terminal');
const typing = terminalEl.querySelector('textarea');
const shell = {
  cols: 150,
  rows: 24,
  resizes: [],
  fits: 0,
  covered: false, // under a viewer's full band
  options: { overviewRuler: { width: 10 } },
  resize(cols, rows) { this.resizes.push(`${cols}x${rows}`); this.cols = cols; this.rows = rows; },
  focus() { typing.focus(); },
  onRender: () => ({ dispose() {} }),
  onScroll: () => ({ dispose() {} }),
  buffer: { active: { baseY: 0, viewportY: 0, cursorY: 0, getLine: () => ({ translateToString: () => '$ ' }) } },
};
const terminalDock = createTerminalDock({
  terminal: shell,
  container: terminalEl,
  fit: () => { shell.fits += 1; shell.cols = 150; },
  covered: () => shell.covered,
  measure: () => ({ width: 8, height: 16 }),
});
const terminalHome = () => terminalEl.parentNode === document.body;
// The view fills a screen 2400 across: room either side of the column for
// the reading measure. (A side's height is with the other boxes, above.)
Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', {
  configurable: true,
  get() { return this.classList.contains('md-viewer-scroll') ? 2400 : 0; },
});

// The terminal beside the column, as the renderer says it to the view's bar.
let terminalSays = { paused: false, waiting: false, comments: 0, reachable: 0 };
const terminalCalls = [];
const viewer = createMarkdownViewer({
  terminalDock,
  terminalComments: {
    state: () => terminalSays,
    next: () => { terminalCalls.push('next'); },
    send: () => { terminalCalls.push('send'); },
    resume: () => { terminalCalls.push('resume'); },
  },
  readMarkdownFile: async () => ({ success: true, path: '/fake/column.md', content: disk, mtimeMs: mtime, size: disk.length }),
  statMarkdownFile: async () => ({ success: true, mtimeMs: mtime, size: disk.length }),
  submitMarkdownThreads: async () => ({ success: true, data: store }),
  preflightMarkdownRunbook: async () => ({ runbook: '/fake/agent-threads/md/user-intent.md' }),
  requestRunbookClone: async () => ({ ok: true }),
  readMarkdownThreads: async () => ({ success: true, data: store }),
  addMarkdownThreadMessage: async () => ({ success: true, data: store }),
  writeMarkdownFile: async () => ({ success: false }),
  showToast: noop,
  openURL: noop,
  getTerminalMetrics: () => ({ cols: 80, rows: 24, cellWidth: 8, cellHeight: 16 }),
  focusTerminal: noop,
  openSearchBar: (scope) => {
    searches += 1;
    searchScope = scope;
    searchBar.isOpen = true;
    searchBar.scope = scope;
    if (scope === 'markdown') viewer.openSearch();
  },
  closeSearchBar: () => { searchBar.isOpen = false; searchBar.scope = 'markdown'; viewer.closeSearch(); },
  getSearchState: () => searchBar,
  onClose: noop,
  platform: 'darwin',
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const copy = (pane) => document.querySelectorAll('.md-viewer-body')[pane];
const pane = (index) => document.querySelectorAll('.md-spread-pane')[index];
const scroller = () => document.querySelector('.md-spread-pane.primary .md-page-viewport');
const paragraph = (n, page = 0) => Array.from(copy(page).querySelectorAll('p')).find((p) => p.textContent.startsWith(`Paragraph ${n} `));
const hint = () => (document.querySelector('.md-bar-hint.on') || { textContent: '' }).textContent;
const card = () => document.querySelector('.md-comment-card textarea');
const queued = (page = 0) => Array.from(copy(page).querySelectorAll('.md-queued-comment-mark')).map((el) => el.textContent.trim());
const waiting = () => {
  const group = document.querySelector('.md-full-view-pending');
  return group && !group.hidden ? group.querySelector('.md-full-view-count').textContent : '';
};
// Where a block's middle is, from the middle of the screen.
const offMiddle = (el) => { const r = el.getBoundingClientRect(); return (r.top + r.bottom) / 2 - SCREEN / 2; };
const mouse = (el, type, init) => {
  const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(event);
  return event;
};
const key = (el, init) => el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
// The band rolled up to its handle: the terminal alone.
const rolledUp = () => document.querySelector('.vb-shell.vb-md').classList.contains('hidden');
// The column's button to the two pages.
// What a button that goes to a view says of it: an arrow if it is drawn
// with one, its name, and the view whose sign it wears.
const goesTo = (el) => (!el ? 'no button' : `${el.querySelector('.at-view-back') ? '\u2190 ' : ''}${el.getAttribute('aria-label')}: ${
  el.querySelector('svg.at-view-sign') ? el.dataset.view : 'no sign'}`);
const toPages = async () => { mouse(document.querySelector('.md-full-view-pages'), 'click', {}); await sleep(20); };
// A view's bar, pressed off its buttons, and what it says under the pointer.
// A press just after another step of a bar is taken for the rest of a double
// click and swallowed (viewer-band.js, swallowStray): each press here waits
// that out, before it and after.
const viewBar = () => document.querySelector('.md-full-view-bar');
const pressBar = async (init = {}) => { await sleep(450); mouse(viewBar(), 'click', init); await sleep(450); };
const barSays = () => (document.querySelector('.md-full-view-hover.on') || { textContent: '' }).textContent;
// The band at full: the two pages as wide as the window.
const bandFull = () => document.querySelector('.vb-shell.vb-md').classList.contains('vb-full');
async function click(el) {
  aimed = { node: el.firstChild, offset: 2 };
  mouse(el, 'click', { clientX: 450, clientY: 5, detail: 1 });
  await sleep(10);
  aimed = null;
}
// A double click in the blank at (x, y), on what is under it there.
async function doubleClick(on, x, y) {
  mouse(on, 'mousedown', { clientX: x, clientY: y, detail: 2, button: 0 });
  mouse(on, 'dblclick', { clientX: x, clientY: y, detail: 2 });
  await sleep(20);
}

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail !== undefined ? `  ${JSON.stringify(detail)}` : ''}`); }
}

async function run() {
  await viewer.open({ filePath: '/fake/column.md' });
  await sleep(60);

  // --- on the pages ---
  check('on the pages the search bar is the window\'s', viewer.getSearchHost() === null);
  await doubleClick(paragraph(3), 300, 340);
  check('a double click on a block\'s text opens no column', !inColumn());
  await doubleClick(copy(0), 300, 395);
  check('nor one between two blocks, in the column of text', !inColumn());
  let wheel = new dom.window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 });
  document.querySelector('.md-spread-layout').dispatchEvent(wheel);
  check('on the pages the wheel is the viewer\'s, to turn them', wheel.defaultPrevented);
  scroller().scrollTop = 0;

  // --- a double click beside a block of the right page ---
  // x 1440 is right of the right page's text; y 650 is level with its block 6.
  const down = mouse(pane(1), 'mousedown', { clientX: 1440, clientY: 650, detail: 2, button: 0 });
  check('the second press beside the text selects no word', down.defaultPrevented);
  mouse(pane(1), 'dblclick', { clientX: 1440, clientY: 650, detail: 2 });
  await sleep(20);
  check('it opens the column', inColumn() && host().classList.contains('md-full-view'), host().className);
  check('which is not a table\'s view', !host().classList.contains('md-table-focus'));
  check('on the block it was beside, in the middle of the screen', offMiddle(paragraph(6)) === 0, offMiddle(paragraph(6)));
  check('the key guide is in the column\'s bar', !!document.querySelector('.md-full-view-bar .md-bar-hint'));
  check('and no button out: the terminal is a press on the bar itself', document.querySelector('.md-full-view-bar .md-full-view-close').hidden);
  check('with one for the document\'s other view', (() => {
    const pages = document.querySelector('.md-full-view-bar .md-full-view-pages');
    return !!pages && !pages.hidden && goesTo(pages) === 'Two columns: pages' && pages.title.startsWith('Two columns: ');
  })());
  // The band's bar is under the column: what it holds is in the column's.
  {
    const bar = document.querySelector('.md-full-view-bar');
    const band = document.querySelector('.vb-bar');
    check('the column\'s bar has the session\'s hue along its top, as the band\'s has',
      /\.md-full-view-bar \{[^}]*box-shadow: inset 0 1px 0 var\(--at-hue/.test(document.getElementById('md-full-view-style').textContent));
    check('the document\'s name is in the column\'s bar', (bar.querySelector('.md-full-view-title') || {}).textContent === '\u200e/fake/column.md'
      && bar.querySelector('.md-full-view-title').title === '/fake/column.md', (bar.querySelector('.md-full-view-title') || {}).textContent);
    check('with the band\'s copy button, moved there', !!bar.querySelector('.md-copy-body') && !band.querySelector('.md-copy-body'));
    check('and the button for a table alone, shown when a table is armed', !!bar.querySelector('.md-expand-table') && bar.querySelector('.md-expand-table').hidden);
    check('and no cross: the column is left for the terminal, and the document is not closed from it', !bar.querySelector('.md-full-view-shut')
      && !Array.from(bar.querySelectorAll('button')).some((button) => button.textContent.includes('\u2715')));
    check('in the bar\'s order: name, guide, what a press does, then the buttons, a table\'s way out first and the view to go to last, where the band\'s bar has it',
      Array.from(bar.children).map((el) => el.className.split(' ').find((name) => name.startsWith('md-'))).join()
      === 'md-full-view-title,md-bar-hint,md-full-view-space,md-full-view-hover,md-full-view-paused,md-full-view-pending,md-full-view-close,md-expand-table,md-copy-body,md-full-view-pages',
      Array.from(bar.children).map((el) => el.className));
  }
  check('as the band\'s own button names this one, under its sign', goesTo(document.querySelector('.md-three-columns')) === 'Three columns: column'
    && document.querySelector('.md-three-columns').title.startsWith('Three columns: '), goesTo(document.querySelector('.md-three-columns')));
  check('and its button for a table alone that one', goesTo(document.querySelector('.md-expand-table')) === 'Table only: table'
    && document.querySelector('.md-expand-table').title.startsWith('Table only: '), goesTo(document.querySelector('.md-expand-table')));

  // --- it scrolls where the pages turned ---
  let top = scroller().scrollTop;
  wheel = new dom.window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 });
  paragraph(6).dispatchEvent(wheel);
  check('the wheel is left to scroll it', !wheel.defaultPrevented && scroller().scrollTop === top, scroller().scrollTop - top);
  // The frame over and under the sheet is the layout's own, outside what
  // scrolls: a wheel turned there scrolls the column all the same.
  wheel = new dom.window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 });
  document.querySelector('.md-spread-layout').dispatchEvent(wheel);
  check('a wheel on the frame round the sheet scrolls it too', wheel.defaultPrevented && scroller().scrollTop - top === 120, scroller().scrollTop - top);
  scroller().scrollTop = top;
  key(host(), { key: 'ArrowDown' });
  check('an arrow scrolls a line', scroller().scrollTop - top === 56, scroller().scrollTop - top);
  top = scroller().scrollTop;
  key(host(), { key: 'PageDown' });
  check('a page key scrolls a screen, less what is kept in view', scroller().scrollTop - top === SCREEN - 56, scroller().scrollTop - top);
  key(host(), { key: 'PageUp' });
  check('and back', scroller().scrollTop === top, scroller().scrollTop);

  // --- a double click beside another block brings it to the middle ---
  check('a block lower down is off the middle', offMiddle(paragraph(9)) !== 0, offMiddle(paragraph(9)));
  const at = paragraph(9).getBoundingClientRect();
  await doubleClick(scroller(), 200, at.top + 10); // x 200 is left of the column's text
  check('a double click beside it brings it there', offMiddle(paragraph(9)) === 0, offMiddle(paragraph(9)));
  check('and the column is still up', inColumn());
  const head = copy(0).querySelector('h1');
  await doubleClick(head, 450, head.getBoundingClientRect().top + 5);
  check('a double click on the text is a word\'s still', inColumn() && offMiddle(paragraph(9)) === 0);

  // --- a comment, as on a page ---
  await click(paragraph(9));
  check('a click arms the block', hint().includes('type to comment'), hint());
  key(host(), { key: 't' });
  await sleep(10);
  check('a letter opens the composer', !!card());
  card().value = 'tighten this';
  card().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  await click(paragraph(8));
  check('a click elsewhere rests it under its block', queued().join('|').includes('tighten this'), queued());
  check('the bar counts what a Send would take', waiting() === '1 comment', waiting());

  // --- the terminal beside the column, in the view's bar ---
  {
    const paused = () => { const el = document.querySelector('.md-full-view-paused'); return el && !el.hidden ? el.firstChild.textContent : ''; };
    const count = () => document.querySelector('.md-full-view-count');
    check('a terminal that holds nothing has no word in the bar', paused() === '');
    terminalSays = { paused: true, waiting: false, comments: 1, reachable: 1 };
    viewer.terminalChanged();
    check('a comment waiting on the terminal is counted with the document\'s', waiting() === '1 comment · 1 on the terminal', waiting());
    check('output held there is said in the bar, before what waits', paused() === 'Output paused — Esc, right-click or click here to resume'
      && document.querySelector('.md-full-view-paused').nextElementSibling === document.querySelector('.md-full-view-pending'), paused());
    terminalSays = { ...terminalSays, waiting: true };
    viewer.terminalChanged();
    check('and that more has come since', paused() === 'Output paused · new output waiting — Esc, right-click or click here to resume', paused());
    document.querySelector('.md-full-view-paused').click();
    check('its button lets the output go', terminalCalls.join() === 'resume', terminalCalls);
    // The count's press goes through the document's and then the
    // terminal's (in the app: test/e2e/md-column-terminal-comment.mjs).
    // Here the document's row has no box to go to, so the terminal's is next.
    count().click();
    check('the count\'s press opens the comment waiting on the terminal', terminalCalls.join() === 'resume,next', terminalCalls);
    check('the viewer says something of the document\'s would go with a Send', viewer.waitingHere().count === 1, viewer.waitingHere());
    terminalSays = { paused: false, waiting: false, comments: 0, reachable: 0 };
    viewer.terminalChanged();
    check('with the terminal\'s sent or let go, the bar is the document\'s alone', waiting() === '1 comment' && paused() === '', [waiting(), paused()]);
    terminalCalls.length = 0;
  }

  // --- a thread the agent took to the terminal beside the column ---
  {
    store.threads.push({
      id: 't-there', ref: 14, anchor: { snippet: paragraph(12).textContent }, anchor_status: 'ok',
      messages: [{ author: 'user', body: 'which one?', ts: 1, turn: 1 }, { author: 'agent', body: '', via: 'terminal', ts: 2, turn: 1 }],
    });
    await sleep(1300); // the store's poll
    check('a thread answered in the terminal is not counted in the bar: only what a Send would take is',
      waiting() === '1 comment', waiting());
    // The block armed above holds the threads' render, as for any reply.
    check('its row waits while a block is armed', !copy(0).querySelector('.md-thread-resolved-line'));
    key(host(), { key: 'Escape' });
    await sleep(1300);
    const line = copy(0).querySelector('.md-thread-resolved-line');
    check('then it rests under its block as answered, saying where', inColumn() && !!line && /which one\?\s*agent\s*in the terminal/.test(line.textContent), line && line.textContent);
    line.click();
    await sleep(20);
    const way = copy(0).querySelector('.md-thread-via');
    check('opened, its card is the way there', !!way && way.textContent === 'In the terminal', way && way.textContent);
    store.threads.length = 0;
    await sleep(1300);
    await click(paragraph(8)); // armed again, as what follows found it
  }

  // --- a search, in the column ---
  key(document, { key: 'f', metaKey: true });
  check('the find key opens the search in the column', searches === 1 && searchBar.isOpen, searches);
  check('and its bar is drawn in the view, which covers the window', viewer.getSearchHost() === host());
  // The bar, as the renderer puts it in the view.
  const bar = document.createElement('div');
  bar.id = 'search-bar';
  const field = bar.appendChild(document.createElement('input'));
  host().appendChild(bar);
  key(field, { key: 't' });
  await sleep(10);
  check('a letter typed in the bar is no comment on the armed block', !card());
  let found = viewer.runSearch('Paragraph 18 has');
  check('a match off the screen is scrolled to the middle of it', found.matchCount === 1 && offMiddle(paragraph(18)) === 0,
    [found, offMiddle(paragraph(18))]);
  found = viewer.runSearch('has a few');
  check('a search starts from where the reader is, not from the top', found.matchCount === 20 && found.currentIndex > 10, found);
  const from = scroller().scrollTop;
  found = viewer.navigateSearch(1);
  check('a step to a match in sight leaves the column where it is', scroller().scrollTop === from, [from, scroller().scrollTop]);
  {
    // The marks themselves: one per match, on the match's own words, the
    // one the search is at picked out, and a step moves that and nothing else.
    const marks = () => Array.from(copy(0).querySelectorAll('mark.md-search-match'));
    const current = () => marks().filter((mark) => mark.classList.contains('current')).map((mark) => Number(mark.getAttribute('data-md-search-index')));
    check('each match is marked on its own words', marks().length === 20 && marks().every((mark) => mark.textContent === 'has a few'),
      marks().map((mark) => mark.textContent).filter((text) => text !== 'has a few'));
    check('and the one the search is at is picked out', current().join() === String(found.currentIndex), [current(), found.currentIndex]);
    const drawn = marks();
    const stepped = viewer.navigateSearch(1);
    check('a step picks out the next one', current().join() === String(stepped.currentIndex) && stepped.currentIndex === (found.currentIndex + 1) % 20,
      [current(), stepped.currentIndex]);
    check('on the marks that were there: nothing is drawn again for it', marks().length === 20 && marks().every((mark, i) => mark === drawn[i]));
    // A letter is in every line. A Range made for each match is live in the
    // document until it is collected, and every change to the document
    // adjusts every live Range: marking n matches that way costs n squared,
    // and a letter typed into the search of a long document held the window
    // for a minute. None is made for a match.
    const text = copy(0).textContent;
    const made = document.createRange;
    let ranges = 0;
    document.createRange = function createRange(...args) { ranges += 1; return made.apply(this, args); };
    const letter = viewer.runSearch('a');
    document.createRange = made;
    check('a letter finds every one of its matches', letter.matchCount > 100 && marks().length === letter.matchCount
      && marks().every((mark) => mark.textContent.toLowerCase() === 'a'), [letter.matchCount, marks().length]);
    check('with no Range made for a match', ranges < letter.matchCount / 20, [ranges, letter.matchCount]);
    check('and the document\'s words as they were', copy(0).textContent === text);
    const again = viewer.runSearch('has a few');
    check('the next search clears them and marks its own', again.matchCount === 20 && marks().length === 20
      && marks().every((mark) => mark.textContent === 'has a few') && copy(0).textContent === text, [again.matchCount, marks().length]);
  }
  key(field, { key: 'Escape' });
  await sleep(10);
  check('Esc in the bar closes the search', !searchBar.isOpen && copy(0).querySelectorAll('mark.md-search-match').length === 0);
  check('and nothing under it: the column is up and its block still armed', inColumn() && hint().includes('type to comment'), hint());
  bar.remove();

  // --- Esc backs out before it leaves ---
  key(host(), { key: 'Escape' });
  await sleep(10);
  check('Esc disarms the block first', inColumn() && !hint());
  scroller().scrollTop = 340; // block 3 cut by the top of the screen, 40px of it gone
  const leftAt = paragraph(3).getBoundingClientRect().top;
  key(host(), { key: 'Escape' });
  await sleep(20);
  check('and then leaves the column for the terminal: the band is rolled up',
    !inColumn() && !host().classList.contains('md-full-view') && rolledUp(), host().className);
  viewer.toggle();
  await sleep(20);
  check('shown again, the band is the column', inColumn() && !rolledUp(), host().className);
  check('where it was left', paragraph(3).getBoundingClientRect().top === leftAt, [leftAt, paragraph(3).getBoundingClientRect().top]);

  // --- the view's bar, pressed off its buttons ---
  mouse(viewBar(), 'pointermove', {});
  check('the bar lightens under the pointer', viewBar().classList.contains('md-bar-hot') && barSays() === '');
  await sleep(200);
  check('and says what a press does, a beat after', barSays() === 'Click: terminal only \u00b7 Ctrl-click: split view', barSays());
  mouse(document.querySelector('.md-full-view-pages'), 'pointermove', {});
  check('over a button it says nothing: the button has its own word', !viewBar().classList.contains('md-bar-hot') && barSays() === '');
  await pressBar();
  check('a press on the bar leaves the column for the terminal: the band is rolled up', !inColumn() && rolledUp(), host().className);
  viewer.toggle();
  await sleep(20);
  check('shown again, the band is the column, where it was left', inColumn() && !rolledUp()
    && paragraph(3).getBoundingClientRect().top === leftAt, [leftAt, paragraph(3).getBoundingClientRect().top]);
  await pressBar({ ctrlKey: true });
  check('a modifier-press on the bar leaves it for the split, the two pages over the terminal', !inColumn() && !rolledUp() && !bandFull(), host().className);
  mouse(document.querySelector('.md-three-columns'), 'click', {});
  await sleep(20);
  check('from which the band\'s button is the column again', inColumn());
  await toPages();
  check('its button to the two columns leaves it for the pages', !inColumn() && !rolledUp() && !host().classList.contains('md-full-view'));
  check('and the band\'s bar has its buttons back, in their order',
    Array.from(document.querySelectorAll('.vb-bar-right > button:not(.at-paused)')).map((el) => el.className.split(' ').find((name) => name.startsWith('md-'))).join()
    === 'md-expand-table,md-copy-body,md-three-columns',
    Array.from(document.querySelectorAll('.vb-bar-right > button:not(.at-paused)')).map((el) => el.className));
  check('the key guide is back in the band\'s bar', !document.querySelector('.md-full-view-bar') && !!document.querySelector('.md-bar-hint'));
  viewer.toggle();
  viewer.toggle();
  await sleep(20);
  check('and the pages are what the band comes back as from then on', !inColumn() && !rolledUp());
  check('the comment queued in the column is queued on both pages',
    queued(0).join('|').includes('tighten this') && queued(1).join('|').includes('tighten this'), [queued(0), queued(1)]);

  // --- the bar's button, and the agent's write ---
  mouse(document.querySelector('.md-three-columns'), 'click', {});
  await sleep(20);
  check('the bar\'s button opens the column', inColumn());
  scroller().scrollTop = 340; // block 3 cut by the top of the screen, 40px of it gone
  const before = paragraph(3).getBoundingClientRect().top;
  disk = source({ lead: ['A paragraph the agent wrote above.'] });
  mtime += 1;
  await sleep(1700);
  check('the agent\'s write is on the page', copy(0).textContent.includes('the agent wrote above'));
  check('the column stays up across it', inColumn());
  check('on the block the reader was at, where it was', paragraph(3).getBoundingClientRect().top === before,
    [before, paragraph(3).getBoundingClientRect().top, scroller().scrollTop]);
  check('the queued comment came through', queued().join('|').includes('tighten this'), queued());

  // --- a press on the view's bar, with a search open ---
  key(document, { key: 'f', metaKey: true });
  viewer.runSearch('Paragraph 2');
  check('a search is open in the column', searchBar.isOpen && copy(0).querySelectorAll('mark.md-search-match').length > 0);
  await pressBar();
  check('a press on the bar leaves the column for the terminal', !inColumn() && rolledUp());
  check('and closes the search with it', !searchBar.isOpen && copy(0).querySelectorAll('mark.md-search-match').length === 0);

  // --- a table opens over the column, and gives it back ---
  {
    const inTable = () => host().classList.contains('md-table-focus');
    const header = () => copy(0).querySelector('table th');
    const open = async () => { mouse(header(), 'dblclick', { clientX: 450, clientY: 5, detail: 2 }); await sleep(20); };
    viewer.toggle(); // the band shown again: the column
    await sleep(20);
    const bar = document.querySelector('.md-full-view-bar');
    await open();
    check('a double click on a table\'s header row, in the column, opens the table full screen', inTable() && !inColumn());
    check('in the view the column was in: its bar is the same bar', host().classList.contains('md-full-view')
      && document.querySelector('.md-full-view-bar') === bar && host().getAttribute('aria-label') === 'Table only');
    check('whose button out names the column it goes back to, with an arrow before its sign',
      goesTo(document.querySelector('.md-full-view-close')) === '\u2190 Three columns: column'
      && document.querySelector('.md-full-view-close').title === 'Back to Three columns (Esc)'
      && document.querySelector('.md-full-view-pages').hidden, goesTo(document.querySelector('.md-full-view-close')));
    key(host(), { key: 'Escape' });
    await sleep(20);
    check('Esc gives the screen back to the column', inColumn() && !inTable() && host().classList.contains('md-full-view'), host().className);
    check('which is the document\'s again', host().getAttribute('aria-label') === 'Three columns'
      && document.querySelector('.md-full-view-bar') === bar);
    check('and has no button out again', document.querySelector('.md-full-view-close').hidden
      && !document.querySelector('.md-full-view-pages').hidden);
    check('with its table armed, as a page has it back', hint().includes('type to comment'), hint());
    key(host(), { key: 'Escape' });
    await sleep(10);
    check('whose Esc disarms it and leaves the column up', inColumn() && !hint());
    await open();
    mouse(document.querySelector('.md-full-view-close'), 'click', {});
    await sleep(20);
    check('the bar\'s Close goes back one view too', inColumn() && !inTable());
    await open();
    check('the table again', inTable());
    viewer.close();
    await sleep(20);
    check('closing the viewer from the table leaves both views', !inTable() && !inColumn() && !host().classList.contains('md-full-view'));
    await viewer.open({ filePath: '/fake/column.md' });
    await sleep(60);
    check('and the document opens in the column after, which is the reader\'s view still', inColumn() && !inTable());
    // Rolled up from a table over the column, the band comes back as the
    // column, on its table.
    await open();
    viewer.toggle();
    await sleep(20);
    check('a table over the column rolls up with it', !inTable() && !inColumn() && rolledUp());
    viewer.toggle();
    await sleep(20);
    check('and the band comes back as the column', inColumn() && !inTable());
    // The table's bar is pressed as the column's is.
    await open();
    check('the table once more', inTable());
    await pressBar();
    check('a press on a table\'s bar leaves for the terminal too', !inTable() && !inColumn() && rolledUp());
    viewer.toggle();
    await sleep(20);
    check('to come back as the column', inColumn() && !inTable());
    await open();
    check('and the table over it', inTable());
    await pressBar({ ctrlKey: true });
    check('and a modifier-press on a table\'s bar is the split, the two pages over the terminal', !inTable() && !inColumn() && !rolledUp() && !bandFull(), host().className);
    mouse(document.querySelector('.md-three-columns'), 'click', {});
    await sleep(20);
    check('from which the band\'s button is the column again', inColumn());
  }

  // --- rolled up, the agent writes: the column comes back on its block ---
  {
    check('up again', inColumn());
    const lead = ['A paragraph the agent wrote above.'];
    // The reader scrolls: the column lets go of the block it came up on.
    scroller().dispatchEvent(new dom.window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 }));
    scroller().scrollTop = 0;
    scroller().scrollTop = paragraph(7).getBoundingClientRect().top + 40; // block 7 cut by the top of the screen
    const leftAt = paragraph(7).getBoundingClientRect().top;
    key(host(), { key: 'Escape' });
    await sleep(20);
    if (!rolledUp()) { key(host(), { key: 'Escape' }); await sleep(20); } // the table it came back to, armed
    check('rolled up by hand', rolledUp() && !inColumn());
    lead.push('And another, while the band was rolled up.');
    disk = source({ lead });
    mtime += 1;
    await sleep(3400); // the poll, and the band's wait for the agent to be through
    check('the agent\'s write does not bring back a band rolled up by hand', rolledUp() && copy(0).textContent.includes('while the band was rolled up'));
    viewer.toggle();
    await sleep(20);
    check('shown again it is the column, on the block it was left at, which the write renumbered',
      inColumn() && paragraph(7).getBoundingClientRect().top === leftAt, [leftAt, paragraph(7).getBoundingClientRect().top]);

    // Rolled up by a key in the terminal, the band comes back with the
    // agent's content: as the column, with the terminal beside it and the
    // keyboard where the user left it.
    viewer.withdraw();
    await sleep(20);
    typing.focus();
    lead.push('A third, which answers what was typed.');
    disk = source({ lead });
    mtime += 1;
    await sleep(3400);
    check('the agent\'s content brings the band back as the column', inColumn() && !rolledUp(), host().className);
    check('with the keyboard left in the terminal', document.activeElement === typing && terminalEl.closest('.md-full-view-terminal') !== null,
      document.activeElement && document.activeElement.className);
    const wrote = Array.from(copy(0).querySelectorAll('p')).find((p) => p.textContent.startsWith('A third'));
    check('and what the agent wrote in the middle of the screen, or the document at its top',
      !!wrote && (offMiddle(wrote) === 0 || scroller().scrollTop === 0), [wrote && offMiddle(wrote), scroller().scrollTop]);
    viewer.focusFullView();
  }

  // --- the column's bar closes the document ---
  {
    mouse(copy(0).querySelector('table th'), 'dblclick', { clientX: 450, clientY: 5, detail: 2 });
    await sleep(20);
    const out = () => document.querySelector('.md-full-view-close');
    check('a table alone has one way out, to the column', host().classList.contains('md-table-focus')
      && goesTo(out()) === '\u2190 Three columns: column' && document.querySelector('.md-expand-table').hidden, goesTo(out()));
    mouse(out(), 'click', {});
    await sleep(20);
    check('its press goes back to the column, which has no button out', inColumn() && out().hidden);
    // Left for the terminal with a comment queued and not sent: the
    // document is rolled up, not closed, and its handle says so.
    const band = document.querySelector('.vb-shell.vb-md');
    key(host(), { key: 'Escape' }); // the table it came back to, armed
    await sleep(20);
    await click(paragraph(2));
    key(host(), { key: 'x' });
    await sleep(20);
    card().value = 'not sent yet';
    card().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    await click(paragraph(3)); // a click elsewhere queues it
    key(host(), { key: 'Escape' });
    await sleep(20);
    check('a comment is queued and not sent', queued().join('|').includes('not sent yet'), queued());
    await pressBar();
    check('a press on the column\'s bar rolls the document up: it is not closed', !inColumn() && rolledUp());
    check('and it says what waits in it, for the bar of the terminal', JSON.stringify(viewer.waitingHere()) === JSON.stringify({ count: 1, can: 1, name: 'column.md' }), viewer.waitingHere());
    viewer.toggle();
    await sleep(20);
    check('shown again, the column has the comment as it was left', inColumn()
      && queued().join('|').includes('not sent yet'), [band.className, queued()]);
    // The document is closed from outside the column (the band's own close).
    viewer.close();
    await sleep(20);
    check('closed, the viewer is gone and nothing waits in it', !inColumn() && !band.classList.contains('open') && !band.classList.contains('hidden')
      && viewer.waitingHere().count === 0, [band.className, viewer.waitingHere()]);
    check('and the band\'s buttons are in its bar again', !!document.querySelector('.vb-bar .md-copy-body') && !!document.querySelector('.vb-bar .md-expand-table'));
    disk = source({ lead: ['A paragraph the agent wrote above.'] }); // the file as it was before the last section
    mtime += 1;
    await viewer.open({ filePath: '/fake/column.md' });
    await sleep(60);
    check('opened again, the document is in the column, which is the reader\'s view', inColumn());
  }

  // --- the band going takes the column with it ---
  check('up again', inColumn());
  viewer.close();
  await sleep(20);
  check('closing the viewer leaves the column', !inColumn() && !host().classList.contains('md-full-view'));

  // --- a jump from the terminal ---
  // Line 15 of the file is paragraph 6: a heading, the agent's paragraph,
  // then a paragraph on every other line.
  await viewer.open({ filePath: '/fake/column.md', line: 15, view: 'column' });
  await sleep(60);
  check('a jump to a line opens the column', inColumn());
  check('on the block of that line', paragraph(6).classList.contains('md-landing-target'),
    Array.from(copy(0).querySelectorAll('.md-landing-target')).map((el) => el.textContent.slice(0, 14)));
  check('in the middle of the screen', offMiddle(paragraph(6)) === 0, offMiddle(paragraph(6)));
  await toPages();
  check('the pages it is left for are on the line too', !inColumn()
    && paragraph(6).classList.contains('md-landing-target') && paragraph(6, 1).classList.contains('md-landing-target'));
  await viewer.open({ filePath: '/fake/column.md', matchText: 'Paragraph 12 has', view: 'column' });
  await sleep(60);
  check('a jump by quoted text opens it on the block quoted', inColumn() && offMiddle(paragraph(12)) === 0, offMiddle(paragraph(12)));
  // The column is the reader's view now: a document opened with nothing to
  // land on opens in it, from its top.
  await viewer.open({ filePath: '/fake/column.md' });
  await sleep(60);
  check('a document opened while the column is the view opens in it', inColumn() && scroller().scrollTop === 0, scroller().scrollTop);
  await toPages();
  viewer.close();
  await sleep(20);
  await viewer.open({ filePath: '/fake/column.md', view: 'column' });
  await sleep(60);
  check('with the pages the view, a jump that names no line opens the pages', !inColumn());
  await viewer.open({ filePath: '/fake/column.md', matchText: 'words the file does not hold', view: 'column' });
  await sleep(60);
  check('and so does one whose text is not found', !inColumn());
  await viewer.open({ filePath: '/fake/column.md', line: 15 });
  await sleep(60);
  check('a line asked for on the pages lands on the pages', !inColumn() && paragraph(6).classList.contains('md-landing-target'));

  // --- the terminal beside the column ---
  {
    const slot = () => host().querySelector('.md-full-view-terminal');
    const inTable = () => host().classList.contains('md-table-focus');
    const header = () => copy(0).querySelector('table th');
    const column = async () => { mouse(document.querySelector('.md-three-columns'), 'click', {}); await sleep(20); };
    const esc = async () => { key(host(), { key: 'Escape' }); await sleep(20); };
    check('through all of the above it went home each time', terminalHome() && !terminalDock.isDocked() && !terminalDock.isHeld() && shell.cols === 150,
      [terminalHome(), terminalDock.isDocked(), terminalDock.isHeld(), shell.cols]);
    check('and its height was never asked to change', shell.resizes.every((size) => size.endsWith('x24')), shell.resizes);
    let resizes = shell.resizes.length;
    let fits = shell.fits;
    const asked = () => { const out = [shell.resizes.slice(resizes).join(), shell.fits - fits]; resizes = shell.resizes.length; fits = shell.fits; return out; };

    await column();
    check('the column has the terminal beside it', inColumn() && !!slot() && slot().contains(terminalEl) && terminalDock.isDocked());
    check('a side each side of it', slot().querySelectorAll('.at-terminal-side').length === 2
      && host().style.getPropertyValue('--at-terminal-right') === host().style.getPropertyValue('--at-terminal-left')
      && host().style.getPropertyValue('--at-terminal-right') === '841px', host().style.getPropertyValue('--at-terminal-right'));
    check('above the view\'s bar', slot().nextElementSibling === document.querySelector('.md-full-view-bar'));
    let did = asked();
    check('at a reading width, as tall as it was', did[0] === '100x24' && did[1] === 0, did);

    // Its keys are the CLI's.
    typing.focus();
    const top = scroller().scrollTop;
    key(typing, { key: 'PageDown' });
    key(typing, { key: 'Escape' });
    key(typing, { key: 'Tab' });
    key(typing, { key: 'n' });
    await sleep(20);
    check('a key in the terminal is the CLI\'s: the column does not scroll', scroller().scrollTop === top, [top, scroller().scrollTop]);
    check('nor close, nor take a comment', inColumn() && !card());
    const found = searches;
    key(typing, { key: 'f', metaKey: true });
    check('the find chord there searches the terminal', searches === found + 1 && searchBar.isOpen && searchScope === 'terminal', [searches - found, searchScope]);
    const field = document.getElementById('search-bar') || host().appendChild(Object.assign(document.createElement('div'), { id: 'search-bar' }));
    key(field, { key: 'f', metaKey: true });
    check('asked for again from that search\'s bar, it is the terminal\'s still', searches === found + 2 && searchScope === 'terminal', searchScope);
    key(field, { key: 'Escape' });
    check('and Esc in its bar is the bar\'s, not the column\'s', inColumn());
    typing.focus();
    viewer.focusFullView();
    key(host(), { key: 'f', metaKey: true });
    check('from the document it is the document\'s', searches === found + 3 && searchScope === 'markdown', searchScope);
    searchBar.isOpen = false;
    searchBar.scope = 'markdown';
    viewer.closeSearch();
    typing.focus();
    viewer.focusFullView();
    check('the viewer can take the keyboard back', !terminalEl.contains(document.activeElement) && host().contains(document.activeElement),
      document.activeElement && document.activeElement.className);
    key(host(), { key: 'PageDown' });
    check('and its keys are the column\'s again', scroller().scrollTop > top, [top, scroller().scrollTop]);

    // A table has the terminal under it.
    mouse(header(), 'dblclick', { clientX: 450, clientY: 5, detail: 2 });
    await sleep(20);
    check('a table over the column keeps the terminal in the view', inTable() && slot().contains(terminalEl) && terminalDock.isDocked(),
      [host().className, terminalHome(), terminalDock.isDocked(), !!header(), hint()]);
    check('as one side under it, which the view gives its half',
      slot().querySelectorAll('.at-terminal-side').length === 1 && slot().querySelector('.at-terminal-side.right.under').contains(terminalEl)
      && slot().querySelector('.at-terminal-side').style.width === ''
      && host().style.getPropertyValue('--at-terminal-under') === '1fr'
      && host().style.getPropertyValue('--at-terminal-right') === '' && host().style.getPropertyValue('--at-terminal-left') === '',
      [slot().querySelectorAll('.at-terminal-side').length, host().style.getPropertyValue('--at-terminal-under')]);
    did = asked();
    check('at the view\'s whole width, as tall as it was: one change of width', terminalDock.isHeld() && did[0] === '294x24' && did[1] === 0, did);
    await esc();
    check('and the column has it beside it again', inColumn() && slot().contains(terminalEl) && terminalDock.isDocked()
      && !slot().querySelector('.at-terminal-side.under') && host().style.getPropertyValue('--at-terminal-right') === '841px'
      && host().style.getPropertyValue('--at-terminal-under') === '');
    did = asked();
    check('at the reading width again: one change back', did[0] === '100x24' && did[1] === 0, did);
    await esc(); // the table it came back to, armed

    // Pages that cover the terminal whole: its width waits.
    shell.covered = true;
    await toPages();
    check('left for the pages, the terminal is home', !inColumn() && terminalHome() && !slot());
    did = asked();
    check('under the full band it keeps the column\'s width', terminalDock.isHeld() && shell.cols === 100 && did[0] === '' && did[1] === 0, did);
    await column();
    did = asked();
    check('so the column again asks nothing of it', slot().contains(terminalEl) && did[0] === '' && did[1] === 0, did);
    await toPages();
    shell.covered = false; // the band rolls up
    terminalDock.settle();
    did = asked();
    check('in sight again, it has the grid it had and is fitted once', !terminalDock.isHeld() && shell.cols === 150 && did[0] === '150x24' && did[1] === 1, did);

    // Pages that leave the terminal in sight (the band at its golden size).
    await column();
    await toPages();
    did = asked();
    check('left with the terminal in sight: one width in, one width out', did[0] === '100x24,150x24' && did[1] === 1 && !terminalDock.isHeld(), did);

    // Esc: the column is left for the terminal itself, at home at its own
    // width, and the chord brings the column back with the terminal in it.
    await column();
    asked();
    typing.focus();
    viewer.focusFullView();
    await esc();
    did = asked();
    check('Esc leaves the column for the terminal, home at its own width', !inColumn() && rolledUp() && terminalHome() && !terminalDock.isHeld()
      && did[0] === '150x24' && did[1] === 1, did);
    viewer.toggle();
    await sleep(20);
    did = asked();
    check('the band shown again is the column, the terminal beside it', inColumn() && slot().contains(terminalEl) && did[0] === '100x24', did);
    await toPages();
    asked();

    // A table from the pages has it too, and is left for the column.
    mouse(header(), 'dblclick', { clientX: 450, clientY: 5, detail: 2 });
    await sleep(20);
    did = asked();
    check('a table from the pages has the terminal under it, at the view\'s width', inTable() && slot().contains(terminalEl)
      && !!slot().querySelector('.at-terminal-side.under') && did[0] === '294x24', did);
    await esc();
    did = asked();
    check('and Esc leaves it for the column, the terminal beside it', !inTable() && inColumn() && slot().contains(terminalEl)
      && slot().querySelectorAll('.at-terminal-side').length === 2 && did[0] === '100x24' && did[1] === 0, did);
    await esc(); // the table, armed in the column

    // Another document's line, opened while the column is up.
    await column();
    asked();
    await viewer.open({ filePath: '/fake/column.md', line: 15, view: 'column' });
    await sleep(60);
    did = asked();
    check('a jump made from the column keeps the terminal beside it', inColumn() && slot().contains(terminalEl) && did[0] === '' && did[1] === 0, did);
    viewer.close();
    await sleep(20);
    did = asked();
    check('closing the viewer sends it home, fitted', terminalHome() && !terminalDock.isHeld() && did[1] === 1, did);

    // Where a view fills the window (preload.js, viewsFillWindow) the view
    // goes into the window's top layer, and nothing is asked of the window.
    await viewer.open({ filePath: '/fake/column.md' });
    await sleep(60);
    await toPages(); // it opened in the column, the view it was closed from
    dom.window.pty = { ...(dom.window.pty || {}), viewsFillWindow: true };
    let shown = 0;
    let screens = 0;
    host().showPopover = () => { shown += 1; };
    host().hidePopover = () => {};
    host().requestFullscreen = () => { screens += 1; return Promise.resolve(); };
    await column();
    check('a view that fills the window is put in its top layer', inColumn() && host().getAttribute('popover') === 'manual' && shown === 1,
      [host().getAttribute('popover'), shown]);
    check('and asks nothing of the window', screens === 0, screens);
    check('with the terminal beside it at once', !!slot() && slot().contains(terminalEl) && terminalDock.isDocked());
    await esc();
    check('left, it is out of the top layer, in the document as it was', !inColumn() && !host().hasAttribute('popover') && host().isConnected);

    // There the three columns are the first view: a document opens in
    // them, and the pages are the reader's only while they are up.
    viewer.close();
    await sleep(20);
    await viewer.open({ filePath: '/fake/column.md' });
    await sleep(60);
    check('where a view fills the window a document opens in the three columns', inColumn());
    await pressBar({ ctrlKey: true });
    check('a modifier-press on their bar is the split, the two pages over the terminal', !inColumn() && !rolledUp() && !bandFull());
    await viewer.open({ filePath: '/fake/column.md' });
    await sleep(60);
    check('which a document opened over them keeps', !inColumn() && !rolledUp());
    viewer.toggle();
    await sleep(20);
    viewer.toggle();
    await sleep(20);
    check('rolled up from the pages and shown again, the band is the three columns', inColumn() && !rolledUp());
    await toPages();
    viewer.close();
    await sleep(20);
    await viewer.open({ filePath: '/fake/column.md' });
    await sleep(60);
    check('and closed from the pages, the next document opens in them', inColumn());
    viewer.toggleFullSize();
    await sleep(20);
    check('the size chord there is the split', !inColumn() && !bandFull() && !rolledUp());
    viewer.toggleFullSize();
    await sleep(20);
    check('and again the two pages, at full', !inColumn() && bandFull());
    viewer.toggleFullSize();
    await sleep(20);
    check('and again the split', !inColumn() && !bandFull() && !rolledUp());
    delete dom.window.pty.viewsFillWindow;
    delete host().showPopover;
    delete host().hidePopover;
    delete host().requestFullscreen;
    viewer.close();
    await sleep(20);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
