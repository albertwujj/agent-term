// A sent edit in a table keeps the table, driving the REAL
// src/markdown-viewer.js in jsdom.
//
// A sent edit's marks are put back on the page from the text of its envelope,
// by offset. A table's text includes the line breaks between its cells, which
// sit in the row, outside any cell, and an offset at a cell's end fell on one:
// a strike ending there could not be wrapped, so the whole table gave way to
// the box of its flattened text, and an insertion there became a child of the
// row, which the browser draws as one more cell. The same end-of-element
// offset boxed a paragraph whose strike closed a bold or linked run.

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
const { renderMarkdownDocument } = require('../src/markdown-render');

const table = (head, row) => [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, `| ${row.join(' | ')} |`].join('\n');
const BLOCKS = {
  strike: table(['Name', 'Role'], ['Bob', 'Designer']),
  typed: table(['Key', 'Value'], ['alpha', 'first letter']),
  replaced: table(['City', 'Country'], ['Lyon', 'France']),
  typedFirst: table(['Tool', 'Use'], ['saw', 'cuts wood']),
  rowEnd: table(['Fruit', 'Colour'], ['plum', 'purple']),
  bold: 'A line with **bold** text here.',
};
const SOURCE = ['# Tables', ...Object.values(BLOCKS)].join('\n\n');

// A block's text as the page holds it, which is what an edit's envelope and
// anchor are made of.
function flat(blockSource) {
  const holder = document.createElement('div');
  holder.innerHTML = renderMarkdownDocument(blockSource).html;
  return holder.firstElementChild.textContent;
}
const thread = (id, blockSource, from, to) => ({
  id,
  anchor: { snippet: flat(blockSource), context: '', wholeBlock: false, heading: 'Tables' },
  anchor_status: 'ok',
  messages: [{ author: 'user', body: `[Edit]\n${flat(blockSource).replace(from, to)}\n[/Edit]`, ts: 10, turn: 1 }],
});
const store = {
  version: 1,
  turn: 1,
  threads: [
    thread('strike', BLOCKS.strike, 'Designer', '<del>Designer</del>'),
    thread('typed', BLOCKS.typed, 'first letter', 'first letter<ins> of all</ins>'),
    thread('replaced', BLOCKS.replaced, 'France', '<del>France</del><ins> Gaul</ins>'),
    thread('typedFirst', BLOCKS.typedFirst, 'saw', '<ins>hand </ins><del>saw</del>'),
    thread('rowEnd', BLOCKS.rowEnd, 'Colour', 'Colour<ins> seen</ins>'),
    thread('bold', BLOCKS.bold, 'bold', '<del>bold</del>'),
  ],
};

const noop = () => {};
const viewer = createMarkdownViewer({
  readMarkdownFile: async () => ({ success: true, path: '/fake/doc.md', content: SOURCE, mtimeMs: 5, size: SOURCE.length }),
  statMarkdownFile: async () => ({ success: true, mtimeMs: 5, size: SOURCE.length }),
  submitMarkdownThreads: async () => ({ success: true, data: store }),
  preflightMarkdownRunbook: async () => ({ runbook: '/fake/agent-threads/md/user-intent.md' }),
  readMarkdownThreads: async () => ({ success: true, data: store }),
  addMarkdownThreadMessage: async () => ({ success: true, data: store }),
  writeMarkdownFile: async () => ({ success: true, path: '/fake/doc.md', mtimeMs: 5, size: 0 }),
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
const cell = (text) => Array.from(primary().querySelectorAll('td, th')).find((c) => c.textContent.includes(text));
const html = (text) => {
  const c = cell(text);
  return c ? c.innerHTML.replace(/ class="md-sent-(del|ins)"/g, '') : null;
};

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail !== undefined ? `  ${JSON.stringify(detail)}` : ''}`); }
}

async function run() {
  await viewer.open({ filePath: '/fake/doc.md' });
  await sleep(40);

  const tables = Array.from(primary().querySelectorAll('table'));
  check('every table with a sent edit is still a table', tables.length === 5, tables.length);
  check('and wears the seal', tables.every((t) => t.classList.contains('md-sealed')),
    tables.map((t) => t.className));
  check('no block gave way to the box of its text', !primary().querySelector('.md-pending-diff.sent'));
  const strays = Array.from(primary().querySelectorAll('table, thead, tbody, tr'))
    .flatMap((el) => Array.from(el.children))
    .filter((el) => !/^(THEAD|TBODY|TR|TD|TH)$/.test(el.tagName))
    .map((el) => el.outerHTML);
  check('a row holds only its cells', strays.length === 0, strays);

  check('a strike of a cell\'s last word is in the cell', html('Designer') === '<del>Designer</del>', html('Designer'));
  check('words typed after a cell\'s last word are in the cell',
    html('first letter') === 'first letter<ins> of all</ins>', html('first letter'));
  check('a replacement typed after the strike is in the cell with it',
    html('France') === '<del>France</del><ins> Gaul</ins>', html('France'));
  check('and so is one typed before it', html('saw') === '<ins>hand </ins><del>saw</del>', html('saw'));
  check('words typed after a row\'s last cell are in that cell', html('Colour') === 'Colour<ins> seen</ins>', html('Colour'));

  const para = Array.from(primary().querySelectorAll('p')).find((p) => p.textContent.includes('A line with'));
  check('a strike closing a bold run is in place too',
    !!para && para.classList.contains('md-sealed') && !!para.querySelector('strong > del.md-sent-del'),
    para && para.outerHTML);

  viewer.close();
  console.log(`\n--- Results: ${passed} passed, ${failed} failed ---`);
  process.exit(failed ? 1 : 0);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
