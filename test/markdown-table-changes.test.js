// What the agent changes in a table is marked where it changed, driving the
// REAL src/markdown-viewer.js in jsdom.
//
// A block the agent changed wears a bar and pulses. A table is one block,
// and marked whole it says only that something in it changed, somewhere down
// its rows: so in a table the mark and the pulse are the changed cells'
// (each outlined, and cells changed side by side in one outline), a row or a
// cell that went leaves a line along the seam (in the blue that marks a
// deletion elsewhere), and the table itself is marked only when all of it is
// new. jsdom has no layout: what the marks look like
// and where the page turns to are the end-to-end test's
// (test/e2e/md-table-change-cells.mjs).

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

const { createMarkdownViewer } = require('../src/markdown-viewer');

const doc = (rows, { before = 'A paragraph before the table.', after = 'A paragraph after the table.' } = {}) => [
  '# Rollout',
  '',
  ...(before ? [before, ''] : []),
  ...rows,
  ...(after ? ['', after] : []),
].join('\n');
const ROWS = [
  '| Service | Owner | Status | Notes |',
  '| --- | --- | --- | --- |',
  '| svc-1 | team-a | Ready | Ships with the first wave |',
  '| svc-2 | team-b | Ready | Waits on the schema change |',
  '| svc-3 | team-c | Hold | Needs a review |',
  '| svc-4 | team-a | Planned |  |',
];

let disk = doc(ROWS);
let mtime = 1;
const store = { version: 1, turn: 1, threads: [] };
const noop = () => {};
const viewer = createMarkdownViewer({
  readMarkdownFile: async () => ({ success: true, path: '/fake/rollout.md', content: disk, mtimeMs: mtime, size: disk.length }),
  statMarkdownFile: async () => ({ success: true, mtimeMs: mtime, size: disk.length }),
  readMarkdownThreads: async () => ({ success: true, data: JSON.parse(JSON.stringify(store)) }),
  submitMarkdownThreads: async () => ({ success: true, data: store }),
  addMarkdownThreadMessage: async () => ({ success: true, data: store }),
  preflightMarkdownRunbook: async () => ({ runbook: '/fake/agent-threads/md/user-intent.md' }),
  requestRunbookClone: async () => ({ ok: true }),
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
const copies = () => Array.from(document.querySelectorAll('.md-viewer-body'));
// The cells wearing `cls` in one copy of the page, each as "row,col" (row 0 is the header).
const wearing = (cls, article = copies()[0]) => Array.from(article.querySelectorAll(`td.${cls}, th.${cls}`))
  .map((cell) => `${Array.from(cell.closest('table').querySelectorAll('tr')).indexOf(cell.parentElement)},${Array.from(cell.parentElement.children).indexOf(cell)}`)
  .join(' ');
const both = (cls) => copies().map((article) => wearing(cls, article)).join(' | ');
const blocks = (cls) => Array.from(copies()[0].querySelectorAll(`.${cls}:not(td, th)`))
  .map((el) => el.tagName.toLowerCase()).join(' ');
const cell = (row, col, article = copies()[0]) => article.querySelector('table').querySelectorAll('tr')[row].children[col];
// The edges of its outline a cell draws: top, right, bottom, left.
const edges = (row, col, article = copies()[0]) => ['t', 'r', 'b', 'l']
  .filter((side) => cell(row, col, article).classList.contains(`md-change-edge-${side}`)).join('');
const lit = (name) => {
  const highlight = dom.window.CSS.highlights.get(name);
  return highlight ? highlight.ranges.map((range) => range.toString()).join(' | ') : '';
};
const hover = (el) => el.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true }));

// The document as the user opens it, with no change marked.
async function open(content) {
  disk = content;
  mtime += 1;
  await viewer.open({ filePath: '/fake/rollout.md' });
  await sleep(60);
}
// The agent writes the file, and the viewer's poll picks it up.
async function agentWrites(content) {
  disk = content;
  mtime += 1;
  await sleep(1700);
}
const edited = (...changes) => ROWS.map((row) => changes.reduce((line, [from, to]) => line.replace(from, to), row));

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail === undefined ? '' : `  ${JSON.stringify(detail)}`}`); }
}

async function run() {
  // --- one cell changed ---
  await open(doc(ROWS));
  check('a table as it was opened has nothing marked', both('md-change-bar') === ' | ' && !blocks('md-change-bar'));
  await agentWrites(doc(edited(['| svc-2 | team-b | Ready |', '| svc-2 | team-b | Shipped |'])));
  check('the cell the agent changed is marked, in both copies', both('md-change-bar') === '2,2 | 2,2', both('md-change-bar'));
  check('and pulses, alone', both('md-change-pulse') === '2,2 | 2,2', both('md-change-pulse'));
  check('a lone changed cell is outlined on all four sides', edges(2, 2) === 'trbl' && edges(2, 2, copies()[1]) === 'trbl', edges(2, 2));
  check('and no other cell draws an edge', copies()[0].querySelectorAll('[class*="md-change-edge-"]').length === 1);
  check('the table is not marked', !blocks('md-change-bar') && !blocks('md-change-pulse'),
    { bar: blocks('md-change-bar'), pulse: blocks('md-change-pulse') });
  check('nor is any seam', both('md-change-cut') === ' | ' && both('md-change-cut-top') === ' | ');
  hover(cell(2, 2));
  check('hovering the cell lights the word that changed', lit('md-change-hover-exact') === 'Shipped', lit('md-change-hover-exact'));
  hover(cell(1, 2));
  check('and a cell that did not change lights nothing', lit('md-change-hover-exact') === '');

  // --- a second write, a longer cell: the first mark stays, the new one says which words ---
  await agentWrites(doc(edited(
    ['| svc-2 | team-b | Ready |', '| svc-2 | team-b | Shipped |'],
    ['Needs a review', 'Needs a security review'],
  )));
  check('a later change in another cell adds its own mark', both('md-change-bar') === '2,2 3,3 | 2,2 3,3', both('md-change-bar'));
  check('and the pulse is the later change\'s', both('md-change-pulse') === '3,3 | 3,3', both('md-change-pulse'));
  hover(cell(3, 3));
  check('in a longer cell the hover lights only the words put in', lit('md-change-hover-exact') === 'security', lit('md-change-hover-exact'));

  // --- a row put in above them: the marks move with their rows ---
  const withRow = edited(
    ['| svc-2 | team-b | Ready |', '| svc-2 | team-b | Shipped |'],
    ['Needs a review', 'Needs a security review'],
  );
  withRow.splice(2, 0, '| svc-0 | team-z | New | Added first |');
  await agentWrites(doc(withRow));
  check('a new row is marked cell by cell, and the earlier marks follow their rows',
    both('md-change-bar') === '1,0 1,1 1,2 1,3 3,2 4,3 | 1,0 1,1 1,2 1,3 3,2 4,3', both('md-change-bar'));
  check('the new row\'s cells pulse', both('md-change-pulse') === '1,0 1,1 1,2 1,3 | 1,0 1,1 1,2 1,3', both('md-change-pulse'));
  check('a new row is one box: its cells draw no edge between them',
    [0, 1, 2, 3].map((col) => edges(1, col)).join(' ') === 'tbl tb tb trb', [0, 1, 2, 3].map((col) => edges(1, col)).join(' '));
  check('and the cells that changed apart from it keep their own', edges(3, 2) === 'trbl' && edges(4, 3) === 'trbl', [edges(3, 2), edges(4, 3)]);
  hover(cell(1, 3));
  check('a new cell lights whole', lit('md-change-hover-exact') === 'Added first', lit('md-change-hover-exact'));

  // --- a Send ages the marks, as it ages a block's ---
  store.turn += 1;
  await sleep(1400);
  check('a Send ages the cells\' marks one level',
    wearing('md-change-age-1') === '1,0 1,1 1,2 1,3 3,2 4,3' && wearing('md-change-age-2') === '', wearing('md-change-age-1'));

  // --- a row taken out ---
  await open(doc(ROWS));
  await agentWrites(doc(ROWS.filter((row) => !row.includes('svc-2'))));
  check('a row that went marks no cell', both('md-change-bar') === ' | ', both('md-change-bar'));
  check('and leaves a seam under the row above it, in both copies',
    both('md-change-cut') === '1,0 1,1 1,2 1,3 | 1,0 1,1 1,2 1,3', both('md-change-cut'));
  check('the seam pulses', both('md-change-cut-pulse') === '1,0 1,1 1,2 1,3 | 1,0 1,1 1,2 1,3', both('md-change-cut-pulse'));
  check('the table and the block after it are not marked', !blocks('md-change-bar') && !blocks('md-change-pulse'), blocks('md-change-bar'));

  await open(doc(ROWS));
  await agentWrites(doc(ROWS.filter((row) => !row.includes('svc-4'))));
  check('the last row gone leaves its seam under the row now last', both('md-change-cut') === '3,0 3,1 3,2 3,3 | 3,0 3,1 3,2 3,3', both('md-change-cut'));
  check('and the paragraph after the table is not marked for it', !blocks('md-change-bar'), blocks('md-change-bar'));

  // --- an edited row beside a row that went, in one write ---
  await open(doc(ROWS));
  await agentWrites(doc(edited(['| svc-3 | team-c | Hold |', '| svc-3 | team-c | Ready |']).filter((row) => !row.includes('svc-2'))));
  check('an edit beside a removed row marks its cell and the seam',
    wearing('md-change-bar') === '2,2' && wearing('md-change-cut') === '1,0 1,1 1,2 1,3',
    { bar: wearing('md-change-bar'), cut: wearing('md-change-cut') });

  // --- what is not a cell's change ---
  await open(doc(ROWS));
  await agentWrites(doc(ROWS.map((row) => row.replace(/ \| /g, '   |   '))));
  check('a table only re-spaced in its source is not marked at all',
    both('md-change-bar') === ' | ' && both('md-change-cut') === ' | ' && !blocks('md-change-bar') && !blocks('md-change-pulse'),
    { bar: both('md-change-bar'), blocks: blocks('md-change-bar') });

  await agentWrites(doc(edited(['| svc-1 | team-a | Ready |', '| svc-1 | team-a | **Ready** |'])));
  check('a cell whose words are the same and whose emphasis changed is marked', both('md-change-bar') === '1,2 | 1,2', both('md-change-bar'));

  await open(doc(ROWS));
  await agentWrites(doc(ROWS.map((row, index) => (index === 1 ? '| --- | --- | --: | --- |' : row))));
  check('a column re-aligned is marked down the column', wearing('md-change-bar') === '0,2 1,2 2,2 3,2 4,2', wearing('md-change-bar'));

  // --- a column put in ---
  await open(doc(ROWS));
  await agentWrites(doc(ROWS.map((row, index) => row.replace(/^(\|[^|]*\|[^|]*\|)/, `$1 ${index === 0 ? 'Region' : index === 1 ? '---' : 'west'} |`))));
  check('a new column is marked down the column, header and all', wearing('md-change-bar') === '0,2 1,2 2,2 3,2 4,2', wearing('md-change-bar'));
  check('as one box down the column',
    [0, 1, 2, 3, 4].map((row) => edges(row, 2)).join(' ') === 'trl rl rl rl rbl', [0, 1, 2, 3, 4].map((row) => edges(row, 2)).join(' '));

  // --- a column taken out: nothing in the cells beside it changed ---
  await open(doc(ROWS));
  await agentWrites(doc(ROWS.map((row) => row.replace(/^(\|[^|]*\|)[^|]*\|/, '$1'))));
  check('a column that went marks no cell as changed', both('md-change-bar') === ' | ', both('md-change-bar'));
  check('nor outlines any', copies()[0].querySelectorAll('[class*="md-change-edge-"]').length === 0);
  check('and leaves a seam down the left edge of the cells that closed up',
    both('md-change-cut-left') === '0,1 1,1 2,1 3,1 4,1 | 0,1 1,1 2,1 3,1 4,1', both('md-change-cut-left'));
  check('which pulses as a seam does', wearing('md-change-cut-left-pulse') === '0,1 1,1 2,1 3,1 4,1' && wearing('md-change-pulse') === '',
    { seam: wearing('md-change-cut-left-pulse'), cell: wearing('md-change-pulse') });
  hover(cell(1, 1));
  check('a cell that closed up lights nothing', lit('md-change-hover-exact') === '' && lit('md-change-hover-anchor') === '');

  // --- beside the table ---
  await open(doc(ROWS));
  await agentWrites(doc(ROWS, { after: '' }));
  check('a paragraph removed after the table leaves a seam under its last row',
    wearing('md-change-cut') === '4,0 4,1 4,2 4,3' && !blocks('md-change-bar'),
    { cut: wearing('md-change-cut'), blocks: blocks('md-change-bar') });

  await open(doc(ROWS));
  await agentWrites(doc(ROWS, { before: '' }));
  check('one removed before it leaves a seam over its first row',
    wearing('md-change-cut-top') === '0,0 0,1 0,2 0,3' && wearing('md-change-cut') === '' && blocks('md-change-bar') === 'h1',
    { top: wearing('md-change-cut-top'), blocks: blocks('md-change-bar') });
  check('and that seam pulses on the first row', wearing('md-change-cut-top-pulse') === '0,0 0,1 0,2 0,3', wearing('md-change-cut-top-pulse'));

  await open(doc(ROWS));
  await agentWrites(doc(ROWS, { after: 'A paragraph after the table, reworded.' }));
  check('a change in the paragraph after the table marks the paragraph alone',
    blocks('md-change-bar') === 'p' && both('md-change-bar') === ' | ' && both('md-change-cut') === ' | ', blocks('md-change-bar'));

  // --- a table that is new is a new block ---
  await open(doc([], { after: '' }));
  await agentWrites(doc(ROWS, { after: '' }));
  check('a table that is new wears the bar itself, as a new block does',
    blocks('md-change-bar') === 'table' && both('md-change-bar') === ' | ', { blocks: blocks('md-change-bar'), cells: both('md-change-bar') });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
