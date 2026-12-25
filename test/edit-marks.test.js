// Erase rules of the shared strike-in-place engine (src/edit-marks.js), on
// real jsdom ranges: erasing original text strikes it, erasing your own
// change takes it back (an insertion leaves, a strike comes back), and a run
// of erases keeps the job its first erase found.

const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><body></body></html>');
global.window = dom.window;
global.document = dom.window.document;

const { createMarkEngine, settleGapInsertions } = require('../src/edit-marks');

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`); }
}

let undoSteps = 0;
const engine = createMarkEngine({ beforeMutate: () => { undoSteps++; } });
const sel = () => window.getSelection();

function block(html) {
  document.body.innerHTML = '';
  const el = document.createElement('p');
  el.innerHTML = html;
  document.body.appendChild(el);
  return el;
}

// On-screen text position (struck text counts) -> DOM point.
function at(el, offset) {
  const walker = document.createTreeWalker(el, 4, null);
  let left = offset; let n; let last = null;
  while ((n = walker.nextNode())) {
    if (left < n.data.length) return [n, left];
    left -= n.data.length;
    last = n;
  }
  return [last, last.data.length];
}
function caretTo(el, offset) {
  const r = document.createRange();
  r.setStart(...at(el, offset));
  r.collapse(true);
  sel().removeAllRanges();
  sel().addRange(r);
}
function caretOffset(el) {
  const s = sel();
  const r = document.createRange();
  r.selectNodeContents(el);
  r.setEnd(s.anchorNode, s.anchorOffset);
  return r.toString().length;
}
function span(el, start, end) {
  const r = document.createRange();
  r.setStart(...at(el, start));
  r.setEnd(...at(el, end));
  return r;
}
// One ⌫ (or Delete) at the caret, as the browser's target range would be.
function press(el, { backward = true, repeat = false } = {}) {
  const c = caretOffset(el);
  const r = backward ? span(el, c - 1, c) : span(el, c, c + 1);
  engine.eraseInBlock(el, r, { backward, repeat });
}
function eraseSelection(el, start, end) {
  const r = span(el, start, end);
  sel().removeAllRanges();
  sel().addRange(r.cloneRange());
  engine.eraseInBlock(el, r, { selection: true });
}
const marks = (el) => el.innerHTML
  .replace(/<del class="md-pending-del">/g, '[').replace(/<\/del>/g, ']')
  .replace(/<ins class="md-pending-ins">/g, '{').replace(/<\/ins>/g, '}');

{
  const el = block('one two');
  caretTo(el, 7);
  press(el);
  press(el);
  check('erasing original text strikes it, the caret walking left', marks(el) === 'one t[wo]' && caretOffset(el) === 5, marks(el));
}

{
  const el = block('one <del class="md-pending-del">two</del> three');
  caretTo(el, 7); // just past the strike
  press(el);
  check('erasing a strike from just past it brings its last char back', marks(el) === 'one [tw]o three' && caretOffset(el) === 6, marks(el));
  press(el);
  press(el);
  check('erasing on takes the whole strike back', marks(el) === 'one two three' && !el.querySelector('del'), marks(el));
  const before = undoSteps;
  press(el, { repeat: true });
  check('held, the take-back stops at the end of the marks', marks(el) === 'one two three' && caretOffset(el) === 4 && undoSteps === before, marks(el));
  press(el);
  check('the next press strikes on', marks(el) === 'one[ ]two three', marks(el));
}

{
  const el = block('one <del class="md-pending-del">two</del> three');
  caretTo(el, 13);
  for (let i = 0; i < 5; i++) press(el); // "three"
  check('strikes with only a space between join into one, the space struck',
    marks(el) === 'one [two three]' && el.querySelectorAll('del').length === 1, marks(el));
  press(el);
  check('a striking run hops an older strike in one press, never bringing it back', marks(el) === 'one [two three]' && caretOffset(el) === 4, marks(el));
  press(el);
  check('and strikes on past it', marks(el) === 'one[ two three]', marks(el));
}

{
  const el = block('one <del class="md-pending-del">two</del> three');
  caretTo(el, 4); // just before the strike
  press(el, { backward: false });
  check('Delete takes a strike back from just before it', marks(el) === 'one t[wo] three' && caretOffset(el) === 5, marks(el));
}

{
  const el = block('one <del class="md-pending-del">two</del> three');
  eraseSelection(el, 4, 7);
  check('erasing a selection of struck text brings it back', marks(el) === 'one two three' && caretOffset(el) === 7, marks(el));
}

{
  const el = block('one <del class="md-pending-del">two</del> three');
  eraseSelection(el, 2, 9);
  check('a selection holding original text strikes it and keeps the strike', marks(el) === 'on[e two t]hree', marks(el));
}

{
  const el = block('one <del class="md-pending-del">two</del><ins class="md-pending-ins">2</ins> three');
  eraseSelection(el, 4, 8);
  check('a selection of your own changes takes all of them back', marks(el) === 'one two three' && caretOffset(el) === 7, marks(el));
}

{
  const el = block('one <del class="md-pending-del">two</del><ins class="md-pending-ins">2</ins> three');
  caretTo(el, 8);
  press(el);
  press(el);
  check('erasing a replacement takes back the insertion, then the strike', marks(el) === 'one [tw]o three', marks(el));
}

{
  const el = block('a <del class="md-pending-del"><strong>bc</strong>d</del> e');
  caretTo(el, 4);
  press(el);
  check('a strike over markup splits with it', el.innerHTML === 'a <del class="md-pending-del"><strong>b</strong></del><strong>c</strong><del class="md-pending-del">d</del> e', el.innerHTML);
}

{
  const el = block('a <del class="md-pending-del">x<strong>b</strong></del> e');
  caretTo(el, 4);
  press(el);
  check('no empty markup is left behind in the strike', el.innerHTML === 'a <del class="md-pending-del">x</del><strong>b</strong> e', el.innerHTML);
}

// A strike joined from two holds a text node of each word and one of the
// space between: taking it back lifts them out one by one, each from the
// strike that holds it by then.
{
  const el = block('one two three four');
  caretTo(el, 13);
  engine.eraseAtCaret(el, { backward: true, repeat: false });
  engine.eraseAtCaret(el, { backward: true, repeat: false });
  check('two words struck in a row are one strike of three text nodes',
    marks(el) === 'one [two three] four' && el.querySelector('del').childNodes.length === 3, marks(el));
  let threw = null;
  try { eraseSelection(el, 4, 13); } catch (error) { threw = error.message; }
  check('a selection takes all of a joined strike back', !threw && marks(el) === 'one two three four', threw || marks(el));
}

{
  const el = block('one <del class="md-pending-del">two</del> three');
  caretTo(el, 13);
  for (let i = 0; i < 5; i++) press(el); // "three", joined with "two"
  caretTo(el, 4);
  let threw = null;
  try { engine.eraseAtCaret(el, { backward: false, repeat: false }); } catch (error) { threw = error.message; }
  check('Delete before a joined strike brings back its first word whole', !threw && marks(el) === 'one two[ three]', threw || marks(el));
}

{
  const el = block('<del class="md-pending-del">ab</del><ins class="md-pending-ins">X</ins><del class="md-pending-del">cd</del> e');
  caretTo(el, 3);
  press(el);
  check('taking back an insertion between strikes joins them', marks(el) === '[abcd] e' && caretOffset(el) === 2, marks(el));
  press(el, { backward: false });
  check('the caret stays between them, where the insertion was', marks(el) === '[ab]c[d] e', marks(el));
}

// A word typed at a gap (the caret just before the space between two words)
// enters with a space of its own; closing punctuation joins the word before.
{
  const el = block('foo bar');
  caretTo(el, 3);
  const ins = engine.insertAtGap('baz', el);
  check('a word typed at a gap gets its own space', el.textContent === 'foo baz bar' && ins && ins.hasAttribute('data-md-gap'), el.innerHTML);
  engine.insertMarkedInBlock('z');
  check('typing on extends the same word',
    el.querySelectorAll('ins').length === 1 && el.querySelector('ins').textContent === ' bazz' && el.textContent === 'foo bazz bar', el.innerHTML);
}
{
  const el = block('foo bar');
  caretTo(el, 3);
  engine.insertAtGap(',', el);
  check('closing punctuation at a gap joins the word before', el.textContent === 'foo, bar' && !el.querySelector('[data-md-gap]'), el.innerHTML);
}
{
  const el = block('foo bar');
  caretTo(el, 3);
  engine.insertAtGap('baz', el);
  engine.insertMarkedInBlock(' ');
  engine.insertMarkedInBlock(' ');
  settleGapInsertions(el);
  check('commit drops typed trailing spaces against the gap\'s own', el.textContent === 'foo baz bar', JSON.stringify(el.textContent));
}
{
  const el = block('foo <ins class="md-pending-ins" data-md-gap=""> </ins>bar');
  settleGapInsertions(el);
  check('a gap insertion left with only its space goes', el.innerHTML === 'foo bar', el.innerHTML);
}
{
  const el = block('foo <ins class="md-pending-ins">x </ins> bar');
  settleGapInsertions(el);
  check('insertions made elsewhere keep their typed spaces', el.textContent === 'foo x  bar', el.innerHTML);
}

// The page's units are its words (Unicode word boundaries) and the
// punctuation between them: ⌫ and Delete strike one at a time, and text
// typed between two words joined without a space goes in as typed.
{
  const el = block('the book/books here');
  caretTo(el, 'the book/books'.length);
  engine.eraseAtCaret(el, { backward: true, repeat: false });
  check('⌫ strikes the word after the slash alone', marks(el) === 'the book/[books] here', marks(el));
}
{
  const el = block('the book/books here');
  caretTo(el, 3);
  engine.eraseAtCaret(el, { backward: false, repeat: false });
  check('Delete strikes the word before the slash, the space before it kept', marks(el) === 'the [book]/books here', marks(el));
}
{
  const el = block('it waits. Then');
  caretTo(el, 'it waits'.length);
  check('the caret before a page word\'s full stop is between words', engine.isBetweenWords(el, 'it waits'.length));
  engine.eraseAtCaret(el, { backward: true, repeat: false });
  check('⌫ there strikes the word and keeps the stop', marks(el) === 'it [waits]. Then', marks(el));
}
{
  const el = block('it waits. Then');
  caretTo(el, 'it waits.'.length);
  engine.eraseAtCaret(el, { backward: true, repeat: false });
  check('⌫ after a full stop strikes the stop alone', marks(el) === 'it waits[.] Then', marks(el));
  engine.eraseAtCaret(el, { backward: true, repeat: false });
  check('the next ⌫ strikes the word, one strike with the stop', marks(el) === 'it [waits.] Then', marks(el));
}

// Your own text is ordinary text: ⌫ takes a letter, Option+⌫ the browser's
// word, kept to your text; the caret beside it is not a resting spot.
{
  const el = block('foo<ins class="md-pending-ins"> bar baz</ins> qux');
  caretTo(el, 'foo bar baz'.length);
  check('beside your text the caret is not between words', !engine.isBetweenWords(el, 'foo bar baz'.length));
  check('and the keys there are your text\'s', engine.yoursBeside(el, true) && !engine.yoursBeside(el, false));
  engine.eraseAtCaret(el, { backward: true, repeat: false });
  check('⌫ takes back one letter of your text', marks(el) === 'foo{ bar ba} qux', marks(el));
  engine.eraseAtCaret(el, { backward: true, range: span(el, 'foo bar '.length, 'foo bar ba'.length), repeat: false });
  check('Option+⌫ takes the browser\'s word span', marks(el) === 'foo{ bar } qux', marks(el));
}
{
  const el = block('foo<ins class="md-pending-ins">,</ins> qux');
  caretTo(el, 4);
  engine.eraseAtCaret(el, { backward: true, range: span(el, 0, 4), repeat: false });
  check('a span running into the page\'s text takes only your part of it', marks(el) === 'foo qux', marks(el));
}
{
  const el = block('book/books');
  caretTo(el, 5);
  check('the caret between them rests between words', engine.isBetweenWords(el, 5));
  engine.insertAtGap('pages/', el);
  check('text typed between words with no space goes in as typed', el.textContent === 'book/pages/books', el.textContent);
}

// A table is one block, and its text includes the line breaks between its
// rows and cells, which sit in the row outside any cell. A caret or a mark
// there would be a child of the row: one more cell, to the browser.
function row(...cells) {
  document.body.innerHTML = '';
  const el = document.createElement('table');
  el.innerHTML = `\n<tbody>\n<tr>\n${cells.map((c) => `<td>${c}</td>\n`).join('')}</tr>\n</tbody>\n`;
  document.body.appendChild(el);
  return el;
}
const cells = (el) => Array.from(el.querySelectorAll('td')).map((td) => td.innerHTML
  .replace(/<del class="md-pending-del">/g, '[').replace(/<\/del>/g, ']')
  .replace(/<ins class="md-pending-ins">/g, '{').replace(/<\/ins>/g, '}'));
const rowHoldsOnlyCells = (el) => Array.from(el.querySelector('tr').children).every((c) => c.tagName === 'TD');
{
  const el = row('Bob', 'Designer', 'Owns the palette');
  const from = el.textContent.indexOf('Designer');
  const to = el.textContent.indexOf('palette') + 'palette'.length;
  eraseSelection(el, from, to);
  check('a strike across two cells strikes the words in each, and nothing between them',
    rowHoldsOnlyCells(el) && cells(el).join('|') === 'Bob|[Designer]|[Owns the palette]', el.innerHTML);
  eraseSelection(el, from, to);
  check('erasing that selection again brings both back', cells(el).join('|') === 'Bob|Designer|Owns the palette', el.innerHTML);
}
{
  const el = row('Bob', 'Designer', 'Owns the palette');
  caretTo(el, el.textContent.indexOf('Designer') + 2);
  engine.moveByWord(el, false); // to the end of the cell's last word
  engine.insertMarkedInBlock(' lead');
  check('text typed after a cell\'s last word stays in the cell',
    rowHoldsOnlyCells(el) && cells(el).join('|') === 'Bob|Designer{ lead}|Owns the palette', el.innerHTML);
}
{
  const el = row('Bob', 'Designer', 'Owns the palette');
  const from = el.textContent.indexOf('Designer');
  eraseSelection(el, from, from + 'Designer'.length);
  caretTo(el, from);
  engine.moveByWord(el, false); // past the strike, which is all the cell holds
  engine.insertMarkedInBlock('Artist');
  check('text typed after a cell\'s struck word stays in the cell',
    rowHoldsOnlyCells(el) && cells(el).join('|') === 'Bob|[Designer]{Artist}|Owns the palette', el.innerHTML);
}

// Erasing stops at the edge of the caret's cell: the words beside it are
// another cell's.
function caretIn(cell, offset) {
  const r = document.createRange();
  r.setStart(cell, offset);
  r.collapse(true);
  sel().removeAllRanges();
  sel().addRange(r);
}
{
  const el = row('Bob', '', 'Owns the palette');
  const empty = el.querySelectorAll('td')[1];
  caretIn(empty, 0);
  check('⌫ in an empty cell strikes nothing in the cell before it',
    engine.eraseAtCaret(el, { backward: true }) === false && cells(el).join('|') === 'Bob||Owns the palette', el.innerHTML);
  check('and Delete nothing in the cell after it',
    engine.eraseAtCaret(el, { backward: false }) === false && cells(el).join('|') === 'Bob||Owns the palette', el.innerHTML);
  engine.insertAtGap('Lead', el);
  check('a word typed into an empty cell goes in as typed, in that cell',
    rowHoldsOnlyCells(el) && empty.innerHTML === '<ins class="md-pending-ins" data-md-gap="">Lead</ins>'
      && el.textContent.replace(/\s+/g, ' ').trim() === 'Bob Lead Owns the palette', el.innerHTML);
}
{
  const el = row('Bob', 'Designer', 'Owns the palette');
  const cell = el.querySelectorAll('td')[1];
  caretIn(cell, cell.childNodes.length); // the end of "Designer"
  check('Delete at a cell\'s end strikes nothing in the next cell',
    engine.eraseAtCaret(el, { backward: false }) === false && cells(el).join('|') === 'Bob|Designer|Owns the palette', el.innerHTML);
  check('⌫ there strikes the cell\'s own last word',
    engine.eraseAtCaret(el, { backward: true }) === true && cells(el).join('|') === 'Bob|[Designer]|Owns the palette', el.innerHTML);
  caretIn(cell, 0); // before the struck word, at the cell's start
  check('and ⌫ at a cell\'s start strikes nothing in the cell before it',
    engine.eraseAtCaret(el, { backward: true }) === false && cells(el).join('|') === 'Bob|[Designer]|Owns the palette', el.innerHTML);
}

// The words an edit changed, for the one-line row a sent edit waits as: the
// marks with a few words of their own line around them.
{
  const { parseEditEnvelope, buildEnvelopeChangeNode } = require('../src/edit-marks');
  const changed = (inner) => {
    const host = document.createElement('div');
    host.append(buildEnvelopeChangeNode(parseEditEnvelope(`[Edit]\n${inner}\n[/Edit]`)));
    return host.innerHTML;
  };
  check('a change reads with a few words of its line around it',
    changed('Every morning the polling loop <del>utilizes</del><ins> uses</ins> a timer to refill the tokens.')
      === '…the polling loop <del>utilizes</del><ins> uses</ins> a timer to…',
    changed('Every morning the polling loop <del>utilizes</del><ins> uses</ins> a timer to refill the tokens.'));
  check('a line shorter than that shows whole', changed('It <del>waits</del><ins> runs</ins> now.') === 'It <del>waits</del><ins> runs</ins> now.',
    changed('It <del>waits</del><ins> runs</ins> now.'));
  check('two changes close together keep the words between them',
    changed('The <del>quick</del> brown fox <ins>jumps </ins>high') === 'The <del>quick</del> brown fox <ins>jumps </ins>high',
    changed('The <del>quick</del> brown fox <ins>jumps </ins>high'));
  check('and far apart on a line, the words beside each',
    changed('<del>One</del> two three four five six seven eight nine <ins>ten </ins>eleven')
      === '<del>One</del> two three four … seven eight nine <ins>ten </ins>eleven',
    changed('<del>One</del> two three four five six seven eight nine <ins>ten </ins>eleven'));
  // A table's text is a cell to a line, so a cell's change shows alone.
  const tableInner = '\n\n\nName\nRole\n\n\n\n\nBob\n<del>Designer</del><ins> Artist</ins>\n\n\nCarol\n<ins>Manager</ins>\n\n\n';
  check('in a table a changed cell shows alone, and two cells apart',
    changed(tableInner) === '<del>Designer</del><ins> Artist</ins> · <ins>Manager</ins>', changed(tableInner));
  check('a body with no marks gives nothing', changed('- old line\n+ new line') === '');
}

// The block caret over an inline background: Chromium paints it under the
// background, so it is drawn over the character instead, at the measured
// spot. Elsewhere the native block stays.
{
  const { markGapCaret, unmarkGapCaret } = require('../src/edit-marks');
  const RangeProto = window.Range.prototype;
  const ElementProto = window.HTMLElement.prototype;
  const hadRange = Object.prototype.hasOwnProperty.call(RangeProto, 'getBoundingClientRect');
  const savedRange = RangeProto.getBoundingClientRect;
  const savedElement = ElementProto.getBoundingClientRect;
  RangeProto.getBoundingClientRect = () => ({ left: 30, top: 5, right: 38, bottom: 23, width: 8, height: 18 });
  ElementProto.getBoundingClientRect = () => ({ left: 10, top: 2, right: 400, bottom: 40, width: 390, height: 38 });
  const at = (el, node, offset) => {
    const r = document.createRange();
    r.setStart(node, offset);
    r.collapse(true);
    sel().removeAllRanges();
    sel().addRange(r);
    return el;
  };
  try {
    const el = block('Run <code style="background-color: #e2e8ef">npm run</code> now');
    at(el, el.querySelector('code').firstChild, 3); // before the space in the code
    markGapCaret(el, false);
    check('over a code span\'s grey the block is drawn',
      el.classList.contains('md-gap-caret') && el.classList.contains('md-gap-caret-drawn'), el.className);
    check('over the character it covers, measured from the block',
      ['--md-caret-x', '--md-caret-y', '--md-caret-w', '--md-caret-h'].map((p) => el.style.getPropertyValue(p)).join(' ') === '20px 3px 8px 18px',
      el.getAttribute('style'));
    unmarkGapCaret(el);
    check('and nothing of it is left once the caret moves on',
      !el.classList.contains('md-gap-caret-drawn') && !el.hasAttribute('style'), el.outerHTML);

    at(el, el.firstChild, 3); // before the space after "Run"
    markGapCaret(el, false);
    check('on the page\'s own space the native block stays', !el.classList.contains('md-gap-caret-drawn'), el.className);
    unmarkGapCaret(el);

    at(el, el.firstChild, 4); // the code span's first letter, from the end of the text before it
    markGapCaret(el, false);
    check('a caret just before a code span covers its first letter, and is drawn', el.classList.contains('md-gap-caret-drawn'), el.className);
    unmarkGapCaret(el);

    at(el, el.querySelector('code').firstChild, 7); // before the space just after the code span
    markGapCaret(el, false);
    check('a caret just after a code span is drawn, over the space there',
      el.classList.contains('md-gap-caret-drawn') && el.style.getPropertyValue('--md-caret-x') === '20px', el.className);
    unmarkGapCaret(el);

    at(el, el.lastChild, 0); // the same place, from the text after it
    markGapCaret(el, false);
    check('from either side of the span\'s end', el.classList.contains('md-gap-caret-drawn'), el.className);
    unmarkGapCaret(el);

    const clear = block('a <strong style="background-color: rgba(0, 0, 0, 0)">bold words</strong> b');
    at(clear, clear.querySelector('strong').firstChild, 4);
    markGapCaret(clear, false);
    check('an inline box with no background leaves the native block', !clear.classList.contains('md-gap-caret-drawn'), clear.className);
    unmarkGapCaret(clear);
  } finally {
    if (hadRange) RangeProto.getBoundingClientRect = savedRange;
    else delete RangeProto.getBoundingClientRect;
    ElementProto.getBoundingClientRect = savedElement;
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
