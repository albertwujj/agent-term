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
//
// An empty cell has no text at all: in the table's text it is only its place
// among those line breaks. Marks are put back by exact place where the table
// still reads as it was sent, so words typed into an empty cell come back in
// that cell, where an offset counted with white space collapsed put them in
// the next cell that had text.
//
// A comment on a cell quotes the cell's text with its row as context and its
// column's header, and the open card marks that cell, though the same text
// sits in the cell beside it.
//
// An edit of a table is now one cell's, sent as a thread of its own: the
// cell with its marks, anchored as a quote from that cell is. Its marks come
// back in that cell and the seal is the cell's, so the table's other cells
// stay open. The threads above, the whole table in one envelope, are how
// edits were sent before, and still read.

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
  empty: table(['Step', 'Owner', 'Status'], ['Ship', '', 'Late']),
  twoEmpty: table(['Task', 'Mon', 'Tue', 'Wed'], ['Review', '', '', 'done']),
  same: table(['Feature', 'Alpha', 'Beta'], ['Search', 'Yes', 'Yes']),
  moved: table(['Item', 'Spring', 'Autumn'], ['Launch', 'Soon', 'Soon']),
  bold: 'A line with **bold** text here.',
  // One cell's edit to a thread: two cells of one row and a header cell,
  cellEdit: table(['Part', 'Maker', 'State'], ['Wheel', 'Acme', 'Hold']),
  // two empty cells of one row,
  cellEmpty: table(['Dish', 'Cook', 'Day', 'Heat'], ['Soup', '', '', 'hot']),
  // and a cell whose text is also the cell's above it.
  cellRepeat: ['| Lot | Grade |', '| --- | --- |', '| A1 | Fine |', '| B2 | Fine |'].join('\n'),
};
// The tables above that carry a sent edit: all but `same` and `moved`, which carry a comment.
const EDITED_TABLES = 7;
const COMMENTED_TABLES = 2;
const CELL_EDITED_TABLES = 3;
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
const cellThread = (id, anchor, body) => ({
  id,
  anchor: { context: '', wholeBlock: false, heading: 'Tables', ...anchor },
  anchor_status: 'ok',
  messages: [{ author: 'user', body: `[Edit]\n${body}\n[/Edit]`, ts: 10, turn: 1 }],
});
const store = {
  version: 1,
  turn: 1,
  threads: [
    cellThread('cellMaker', { snippet: 'Acme', context: 'Wheel Acme Hold', column: 'Maker' }, '<del>Acme</del><ins> Apex</ins>'),
    cellThread('cellState', { snippet: 'Hold', context: 'Wheel Acme Hold', column: 'State' }, 'Hold<ins> for now</ins>'),
    cellThread('cellHead', { snippet: 'Part', context: 'Part Maker State' }, 'Part<ins> no.</ins>'),
    cellThread('cellCook', { snippet: 'Soup hot', context: 'Soup hot', column: 'Cook' }, '<ins>Ann</ins>'),
    cellThread('cellDay', { snippet: 'Soup hot', context: 'Soup hot', column: 'Day' }, '<ins>Friday</ins>'),
    cellThread('cellGrade', { snippet: 'Fine', context: 'B2 Fine', column: 'Grade' }, '<del>Fine</del><ins> Poor</ins>'),
    thread('strike', BLOCKS.strike, 'Designer', '<del>Designer</del>'),
    thread('typed', BLOCKS.typed, 'first letter', 'first letter<ins> of all</ins>'),
    thread('replaced', BLOCKS.replaced, 'France', '<del>France</del><ins> Gaul</ins>'),
    thread('typedFirst', BLOCKS.typedFirst, 'saw', '<ins>hand </ins><del>saw</del>'),
    thread('rowEnd', BLOCKS.rowEnd, 'Colour', 'Colour<ins> seen</ins>'),
    thread('empty', BLOCKS.empty, 'Ship\n\nLate', 'Ship\n<ins>Ann</ins>\nLate'),
    thread('twoEmpty', BLOCKS.twoEmpty, 'Review\n\n\ndone', 'Review\n\n<ins>half</ins>\ndone'),
    thread('bold', BLOCKS.bold, 'bold', '<del>bold</del>'),
    {
      // A comment on a cell of a row two of whose other cells have sent edits.
      id: 'besideEdits',
      anchor: { snippet: 'Wheel', context: 'Wheel Acme Hold', wholeBlock: false, heading: 'Tables', column: 'Part' },
      anchor_status: 'ok',
      messages: [{ author: 'user', body: 'which wheel', ts: 10, turn: 1 }],
    },
    {
      id: 'same',
      anchor: { snippet: 'Yes', context: 'Search Yes Yes', wholeBlock: false, heading: 'Tables', column: 'Beta' },
      anchor_status: 'ok',
      messages: [{ author: 'user', body: 'should be No', ts: 10, turn: 1 }],
    },
    {
      // Its row read "Launch Later Soon" when the comment was made; another
      // cell of the row has changed since.
      id: 'moved',
      anchor: { snippet: 'Soon', context: 'Launch Later Soon', wholeBlock: false, heading: 'Tables', column: 'Autumn' },
      anchor_status: 'ok',
      messages: [{ author: 'user', body: 'which month', ts: 10, turn: 1 }],
    },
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
  check('every table with a sent edit is still a table', tables.length === EDITED_TABLES + COMMENTED_TABLES + CELL_EDITED_TABLES, tables.length);
  check('and wears the seal', tables.filter((t) => t.classList.contains('md-sealed')).length === EDITED_TABLES,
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

  // The body row of the table whose header starts with `first`, a cell to an entry.
  const bodyRow = (first) => {
    const t = tables.find((el) => el.textContent.includes(first));
    return Array.from(t.querySelectorAll('tbody td')).map((td) => td.innerHTML.replace(/ class="md-sent-(del|ins)"/g, ''));
  };
  check('words typed into an empty cell are in that cell',
    bodyRow('Step').join('|') === 'Ship|<ins>Ann</ins>|Late', bodyRow('Step'));
  check('and in the right one of two empty cells side by side',
    bodyRow('Task').join('|') === 'Review||<ins>half</ins>|done', bodyRow('Task'));

  // A sent edit with no note waits as a row showing the words it changed,
  // not its raw message: `[Edit]` and the table from its first cell.
  const waitingRow = (el) => {
    const next = el && el.nextElementSibling;
    return next && next.classList.contains('md-thread-waiting-line') ? next.querySelector('.md-anno-text').innerHTML : null;
  };
  const tableWith = (text) => tables.find((el) => el.textContent.includes(text));
  check('a sent edit\'s row shows the changed cell\'s words', waitingRow(tableWith('France')) === '<del>France</del><ins> Gaul</ins>', waitingRow(tableWith('France')));
  check('a word typed into an empty cell shows alone', waitingRow(tableWith('Ship')) === '<ins>Ann</ins>', waitingRow(tableWith('Ship')));
  check('a word typed at a cell\'s end shows after the cell\'s text', waitingRow(tableWith('first letter')) === 'first letter<ins> of all</ins>', waitingRow(tableWith('first letter')));
  const boldPara = Array.from(primary().querySelectorAll('p')).find((p) => p.textContent.includes('A line with'));
  check('in a paragraph the change reads with the words around it',
    waitingRow(boldPara) === 'A line with <del>bold</del> text here.', waitingRow(boldPara));

  // The comment on a cell: its waiting row opens to the card, which marks the
  // quoted cell.
  const same = tables.find((el) => el.textContent.includes('Feature'));
  check('a comment on a cell leaves its table unsealed', !!same && !same.classList.contains('md-sealed'));
  const row = same && same.nextElementSibling;
  check('the comment waits as a row under its table', !!row && row.classList.contains('md-thread-waiting-line'), row && row.className);
  if (row) row.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  await sleep(20);
  const marked = dom.window.CSS.highlights.get('md-thread-anchor');
  const markedCells = marked ? marked.ranges.map((r) => {
    const td = r.startContainer.parentElement.closest('td, th');
    return `${Array.from(td.parentElement.children).indexOf(td)}:${r.toString()}`;
  }) : [];
  check('the open card marks the quoted cell, not the same text in the cell before it',
    markedCells.length > 0 && markedCells.every((c) => c === '2:Yes'), markedCells);

  // A row that has changed since the comment no longer reads as its context:
  // the column still names the cell.
  const moved = Array.from(primary().querySelectorAll('table')).find((el) => el.textContent.includes('Launch'));
  const movedRow = moved && moved.nextElementSibling;
  if (movedRow) movedRow.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  await sleep(20);
  const markedNow = dom.window.CSS.highlights.get('md-thread-anchor');
  const soon = markedNow ? markedNow.ranges.filter((r) => r.toString() === 'Soon').map((r) => {
    const td = r.startContainer.parentElement.closest('td, th');
    return Array.from(td.parentElement.children).indexOf(td);
  }) : [];
  check('a quote whose row has changed is still found under its column', soon.length > 0 && soon.every((c) => c === 2), soon);

  // --- one cell's edit to a thread ---
  {
    // The page as it stands: the cards opened above drew it again.
    const tableWith = (text) => Array.from(primary().querySelectorAll('table')).find((el) => el.textContent.includes(text));
    const bodyRow = (first) => Array.from(tableWith(first).querySelectorAll('tbody td'))
      .map((td) => td.innerHTML.replace(/ class="md-sent-(del|ins)"/g, ''));
    const sealedIn = (first) => Array.from(tableWith(first).querySelectorAll('.md-sealed'))
      .map((c) => `${c.tagName}:${c.innerHTML.replace(/ class="md-sent-(del|ins)"/g, '')}`);
    const rowsUnder = (first) => {
      const out = [];
      for (let el = tableWith(first).nextElementSibling; el && el.classList.contains('md-thread-waiting-line'); el = el.nextElementSibling) {
        out.push(`${(el.querySelector('.md-anno-cell') || { textContent: '' }).textContent}: ${el.querySelector('.md-anno-text').innerHTML}`);
      }
      return out;
    };
    const sentMarks = (first) => Array.from(tableWith(first).querySelectorAll('.md-cell-sent')).map((c) => `${c.textContent}: ${c.title}`);
    check('a sealed cell wears the sent mark, which is all of its seal that shows',
      sentMarks('Wheel').join(' / ') === 'Part no.:  / Wheel: which wheel / Acme Apex:  / Hold for now: ' && sentMarks('Soup').join(' / ') === 'Ann:  / Friday: '
      && Array.from(primary().querySelectorAll('.md-sealed')).filter((el) => /^T[DH]$/.test(el.tagName)).every((el) => el.classList.contains('md-cell-sent')),
      [sentMarks('Wheel'), sentMarks('Soup')]);
    check('a cell a sent comment waits on wears it too, and says the comment',
      sentMarks('Search').join(' / ') === 'Yes: should be No' && sentMarks('Launch').join(' / ') === 'Soon: which month'
      && tableWith('Search').querySelectorAll('tbody td')[2].classList.contains('md-cell-sent')
      && tableWith('Launch').querySelectorAll('tbody td')[2].classList.contains('md-cell-sent')
      && !tableWith('Search').querySelector('td.md-sealed'), [sentMarks('Search'), sentMarks('Launch')]);
    check('a table sealed whole, as edits were sent before, marks no cell',
      Array.from(primary().querySelectorAll('table.md-sealed')).length > 0
      && Array.from(primary().querySelectorAll('table.md-sealed .md-cell-sent')).length === 0);
    check('a cell\'s sent edit seals the cell, not its table',
      !tableWith('Wheel').classList.contains('md-sealed') && !tableWith('Soup').classList.contains('md-sealed')
      && !tableWith('Lot').classList.contains('md-sealed'));
    check('two cells of one row and a header cell each wear their own marks',
      sealedIn('Wheel').join(' / ') === 'TH:Part<ins> no.</ins> / TD:<del>Acme</del><ins> Apex</ins> / TD:Hold<ins> for now</ins>',
      sealedIn('Wheel'));
    check('the cells beside them are as they were', bodyRow('Part')[0] === 'Wheel', bodyRow('Part'));
    check('words for two empty cells of one row are each in their own',
      bodyRow('Dish').join('|') === 'Soup|<ins>Ann</ins>|<ins>Friday</ins>|hot' && sealedIn('Soup').length === 2, bodyRow('Dish'));
    check('the row tells a cell from the same text in the cell above it',
      Array.from(tableWith('Lot').querySelectorAll('tbody td')).map((td) => td.textContent).join('|') === 'A1|Fine|B2|Fine Poor'
      && sealedIn('Lot').join() === 'TD:<del>Fine</del><ins> Poor</ins>', sealedIn('Lot'));
    check('each waits as a row of its own under the table, naming its cell and showing its change',
      rowsUnder('Wheel').slice().sort().join(' / ') === ': which wheel / Maker · Wheel: <del>Acme</del><ins> Apex</ins> / Part · header: Part<ins> no.</ins> / State · Wheel: Hold<ins> for now</ins>'
      && rowsUnder('Soup').slice().sort().join(' / ') === 'Cook · Soup: <ins>Ann</ins> / Day · Soup: <ins>Friday</ins>', [rowsUnder('Wheel'), rowsUnder('Soup')]);
  }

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
