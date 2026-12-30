// Where a click on the page inserts (src/edit-marks.js gapCharAtPoint and
// blockEndAtPoint, blockStartAtPoint): on a space, at the seam between a word
// and the punctuation after it, and at the start and the end of a block.
//
// jsdom has no layout, so the block's text is laid out here on one line,
// every character W wide: a click's x picks the character and which half of
// it, and the hit-test returns the nearer letter boundary, as a browser does.

const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><body></body></html>');
global.window = dom.window;
global.document = dom.window.document;

const { gapCharAtPoint, blockEndAtPoint, blockStartAtPoint, blockAtPoint, emptyCellAtPoint, settleGapInsertions, createMarkEngine } = require('../src/edit-marks');

const W = 10;
const H = 20;
let el = null;

function textNodes() {
  const walker = document.createTreeWalker(el, 4, null);
  const nodes = [];
  let n;
  while ((n = walker.nextNode())) if (n.data.length) nodes.push(n);
  return nodes;
}
// Flat offset of a point in the block's text.
function flat(node, offset) {
  let at = 0;
  for (const n of textNodes()) {
    if (n === node) return at + offset;
    at += n.data.length;
  }
  return at;
}
document.caretRangeFromPoint = (x, y) => {
  if (!el || y < 0 || y > H) return null;
  const nodes = textNodes();
  const total = nodes.reduce((sum, n) => sum + n.data.length, 0);
  const char = Math.max(0, Math.min(total - 1, Math.floor(x / W))); // the character under, or nearest, the point
  const boundary = x < char * W + W / 2 ? char : char + 1;
  let start = 0;
  let laidOut = null; // the last text before this that is on the page
  for (const n of nodes) {
    // The line breaks between a table's cells are in its text but not on the
    // page: a point there is nearest the end of the cell before.
    const between = /^(TABLE|THEAD|TBODY|TR)$/.test(n.parentElement.tagName);
    if (char < start + n.data.length) {
      const r = document.createRange();
      if (between && laidOut) r.setStart(laidOut, laidOut.data.length);
      else r.setStart(n, boundary - start);
      r.collapse(true);
      return r;
    }
    if (!between) laidOut = n;
    start += n.data.length;
  }
  return null;
};
dom.window.Range.prototype.getClientRects = function getClientRects() {
  const from = flat(this.startContainer, this.startOffset);
  const to = flat(this.endContainer, this.endOffset);
  return [{ left: from * W, right: to * W, top: 0, bottom: H, width: (to - from) * W, height: H }];
};

function block(html, tag = 'p') {
  document.body.innerHTML = '';
  el = document.createElement(tag);
  el.innerHTML = html;
  document.body.appendChild(el);
  return el;
}
// The x of a click on `needle`'s character at `index` (negative: from its
// end), on its left or right half.
function on(needle, index, half) {
  const text = el.textContent;
  const at = text.indexOf(needle);
  if (at < 0) throw new Error(`no "${needle}"`);
  const char = at + (index < 0 ? needle.length + index : index);
  return char * W + (half === 'left' ? 2 : W - 2);
}
// What a click at x does: the offset its caret opens at, tagged by kind.
function click(x) {
  const gap = gapCharAtPoint(el, x, H / 2);
  if (gap) return `gap@${flat(gap.node, gap.index)}`;
  const start = blockStartAtPoint(el, x, H / 2);
  if (start) return `start@${flat(start.node, start.offset)}`;
  const end = blockEndAtPoint(el, x, H / 2);
  return end ? `end@${flat(end.node, end.offset)}` : 'word';
}
const before = (needle) => `gap@${el.textContent.indexOf(needle)}`;

let passed = 0;
let failed = 0;
function check(name, got, want) {
  if (got === want) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name} :: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); }
}

// --- a space ---
block('The timer waits. Then it fires.');
check('a click on a space is at that space', click(on(' timer', 0, 'left')), before(' timer'));
check('so is one on the near half of the letter before it', click(on('The', -1, 'right')), before(' timer'));
check('and of the letter after it', click(on('timer', 0, 'left')), before(' timer'));
check('the far half of a letter is the word', click(on('The', -1, 'left')), 'word');
check('the middle of a word is the word', click(on('timer', 2, 'left')), 'word');

// --- punctuation after a word ---
check('a click on a full stop is before it, on its left half', click(on('.', 0, 'left')), before('. Then'));
check('and on its right half', click(on('.', 0, 'right')), before('. Then'));
check('the near half of the word\'s last letter is before the stop too', click(on('waits', -1, 'right')), before('. Then'));
check('the far half of that letter is the word', click(on('waits', -1, 'left')), 'word');
check('the space after the stop is after it', click(on(' Then', 0, 'left')), before(' Then'));
check('and so is the near half of the next word', click(on('Then', 0, 'left')), before(' Then'));

block('the timer, then (maybe) waits');
check('a comma takes a word before it', click(on(',', 0, 'right')), before(', then'));
check('a closing bracket takes a word before it', click(on(')', 0, 'left')), before(') waits'));
check('an opening bracket does not: its near half is the space before it', click(on('(', 0, 'left')), before(' (maybe'));
check('and its far half is the word', click(on('(', 0, 'right')), 'word');

block('really?! She said "the end." Then');
check('a run of marks is one: a click on its second is before its first', click(on('?!', 1, 'right')), before('?! She'));
check('a stop and the quote that closes after it are one run', click(on('."', 1, 'left')), before('." Then'));
check('an opening quote does not take a word before it', click(on('"the', 0, 'right')), 'word');

block('a book/books choice, well-known at example.com/a/b.');
check('punctuation joining two words is the run\'s own', click(on('/books', 0, 'left')), 'word');
check('and so is a hyphen', click(on('-known', 0, 'right')), 'word');
check('and a path\'s slash', click(on('/a/', 0, 'left')), 'word');
check('the comma after the run still takes a word', click(on(', well', 0, 'left')), before(', well'));

// --- code, and the user's own marks ---
block('Call <code>run.</code> then <code>stop</code>. Done');
check('punctuation inside inline code is not a gap', click(on('run.', -1, 'left')), 'word');
check('a stop after a code span is', click(on('. Done', 0, 'left')), before('. Done'));
{
  const gap = gapCharAtPoint(el, on('. Done', 0, 'left'), H / 2);
  check('and its caret is outside the code span', !!gap && !gap.node.parentElement.closest('code'), true);
}
block('total = add(first, second);', 'pre');
check('nothing in a code block is a gap', click(on(',', 0, 'left')), 'word');
check('nor is its end', click(on(';', 0, 'right')), 'word');
block('He <ins class="md-pending-ins">waits.</ins> Then');
check('punctuation you typed is not a gap', click(on('.', 0, 'left')), 'word');
block('He <del class="md-pending-del">waits</del>. Then');
check('a stop after a struck word still takes a word before it', click(on('.', 0, 'right')), before('. Then'));

// --- the end of a block ---
block('The timer waits');
const END = 'The timer waits'.length;
check('the near half of the last letter is the end', click(on('waits', -1, 'right')), `end@${END}`);
check('and so is the spot just after it', click(END * W + 4), `end@${END}`);
check('further along the blank line is the block', click(END * W + 40), 'word');
check('the far half of the last letter is the word', click(on('waits', -1, 'left')), 'word');

block('The timer waits.');
const STOP = 'The timer waits.'.length;
check('a final full stop takes a word before it, on either half', click(on('.', 0, 'right')), before('.'));
check('the spot just after it is the end', click(STOP * W + 4), `end@${STOP}`);
check('further along is the block', click(STOP * W + 40), 'word');

block('<li>An item\n</li>', 'ul');
check('the end is after the last character, whatever white space trails it', click('An item'.length * W + 4), `end@${'An item'.length}`);

// --- the start of a block ---
block('The timer waits');
check('the near half of the first letter is the start', click(on('The', 0, 'left')), 'start@0');
check('its far half is the word', click(on('The', 0, 'right')), 'word');
check('the spot just before it is the start', click(-4), 'start@0');
check('further out in the margin is not', click(-40), 'word');
block('(maybe) it waits');
check('an opening bracket takes a word before it at the start', click(on('(', 0, 'left')), 'start@0');
block('A');
check('a block of one letter has its start on the near half', click(2), 'start@0');
check('and its end on the other', click(W - 2), 'end@1');
block('\n<strong>The</strong> timer', 'li');
check('the start is before the first character, whatever white space leads it', click(on('The', 0, 'left')), 'start@1');
block('total = 1;', 'pre');
check('a code block has no start', click(2), 'word');
block('<ins class="md-pending-ins">Now </ins>the timer');
check('nor have words you typed there', click(2), 'word');
{
  const p = block('The timer');
  const other = document.body.appendChild(document.createElement('p'));
  const blockOf = (n) => (n.nodeType === 3 ? n.parentElement : n).closest('p');
  check('in the margin, a click is for the block whose start is there', blockAtPoint(document.body, -4, H / 2, blockOf), p);
  check('and for none further out', blockAtPoint(document.body, -40, H / 2, blockOf), null);
  check('on another block it is that block\'s', blockAtPoint(other, -4, H / 2, blockOf), other);
}

// --- a table: each cell is clicked on its own ---
// The row is laid out on the same line, the line break between two cells a
// character wide like any other, so the clicks below land on real text.
const under = { el: null }; // what the pointer is over, for an empty cell
document.elementFromPoint = () => under.el;
function table(...cells) {
  block(`\n<tbody>\n<tr>\n${cells.map((c) => `<td>${c}</td>\n`).join('')}</tr>\n</tbody>\n`, 'table');
  return Array.from(el.querySelectorAll('td'));
}
const endOf = (needle) => `end@${el.textContent.indexOf(needle) + needle.length}`;
{
  table('Bob', 'Designer lead', '', 'Yes.');
  check('the start of a cell\'s first word is that cell\'s start, not the end of the cell before it',
    click(on('Designer', 0, 'left')), `start@${el.textContent.indexOf('Designer')}`);
  check('the near half of a cell\'s last letter is that cell\'s end', click(on('Bob', -1, 'right')), endOf('Bob'));
  check('a cell before an empty one has its end too', click(on('lead', -1, 'right')), endOf('lead'));
  check('and so has the row\'s last cell, after its full stop',
    click((el.textContent.indexOf('Yes.') + 'Yes.'.length) * W + 4), endOf('Yes.'));
  check('its full stop takes a word before it', click(on('Yes.', -1, 'right')), before('.'));
  check('a space inside a cell is a gap', click(on(' lead', 0, 'left')), before(' lead'));
  check('the middle of a cell\'s word is the word', click(on('Designer', 3, 'left')), 'word');
}
{
  const cells = table('Bob', '', 'Yes');
  under.el = cells[1];
  check('an empty cell is an end all over', emptyCellAtPoint(el, 0, H / 2), cells[1]);
  under.el = cells[0];
  check('a cell with text is not', emptyCellAtPoint(el, 0, H / 2), null);
  cells[1].innerHTML = '<ins class="md-pending-ins">Lead</ins>';
  under.el = cells[1];
  check('a cell holding only words you typed still is', emptyCellAtPoint(el, 0, H / 2), cells[1]);
  cells[1].innerHTML = '<img alt="">';
  check('a cell holding an image is not', emptyCellAtPoint(el, 0, H / 2), null);
  under.el = null;
}

// --- a word typed at the seam, and the tidy when the edit rests ---
const engine = createMarkEngine();
function caretTo(offset) {
  let left = offset;
  for (const n of textNodes()) {
    if (left <= n.data.length) {
      const r = document.createRange();
      r.setStart(n, left);
      r.collapse(true);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(r);
      return;
    }
    left -= n.data.length;
  }
}
block('He waits. Then');
caretTo('He waits'.length);
engine.insertAtGap('forever', el);
check('a word typed before a full stop gets a space before it and none after', el.textContent, 'He waits forever. Then');
engine.insertMarkedInBlock(' ');
settleGapInsertions(el);
check('a space typed after it is dropped when the edit rests', el.textContent, 'He waits forever. Then');
block('(<ins class="md-pending-ins" data-md-gap="">maybe  </ins>later)');
settleGapInsertions(el);
check('before a word, one typed space stays', el.textContent, '(maybe later)');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
