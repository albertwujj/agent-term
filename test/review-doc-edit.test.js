// A markdown file's card in a review is edited as a document is
// (review-comments-design.md, "A markdown file's card is edited as a
// document is"), driving the REAL src/review-commit-edit.js in jsdom:
//  - which blocks take an edit: a card's paragraphs, headings, list items
//    without blocks of their own and code; not a table's cell, a block git
//    removed whole, the agent's notes, or words git removed
//  - a word's click is the page's (it arms the block); a gap opens the editor
//  - while an edit is open, git's removed words are drawn but hold no text;
//    the edit's envelope and anchor are the file as it now reads
//  - a stored edit re-marks its block in place, inline markup and git's
//    added words kept, and the block comes back verbatim when it goes
//  - a sent edit seals the block; a comment on a whole block offers no edit

const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><head></head><body data-review="slug"></body></html>', {
  pretendToBeVisual: true,
});
global.window = dom.window;
global.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { platform: 'MacIntel' },
});

const { createCommitEditController } = require('../src/review-commit-edit');

const P1 = 'The <del>quick</del><ins>slow</ins> fox <strong>jumps</strong> over the dog.';
const LI1 = 'Count per <ins>session</ins><del>request</del> now';
document.body.innerHTML = [
  '<main>',
  '<section class="card file" data-path="docs/plan.md"><h2><code>docs/plan.md</code></h2>',
  '<div class="md-render">',
  '<h2 id="head">Limits</h2>',
  `<p id="p1">${P1}</p>`,
  `<ul><li id="li1">${LI1}</li><li id="outer">Outer<ul><li id="inner">inner item</li></ul></li></ul>`,
  '<p id="gone"><del>Removed paragraph entirely.</del></p>',
  '<table><tbody><tr><td id="cell">cell text</td></tr></tbody></table>',
  '</div></section>',
  '<section class="card prose-region" data-path="(note 1)"><div class="md-render"><p id="note">The agent explains.</p></div></section>',
  '<section class="card file" data-path="src/x.py">',
  '<section class="cv-text prose-region" data-path="(note 2)"><div class="md-render"><p id="nested">A nested note.</p></div></section>',
  '</section>',
  '<section id="commit" class="card" data-path="(commit message)"><h2>Commit message</h2>',
  '<div class="commit-subject">Fix limiter rounding</div></section>',
  '</main>',
].join('');
const $ = (id) => document.getElementById(id);
const p1 = $('p1');
const li1 = $('li1');
const subject = document.querySelector('.commit-subject');

const addCalls = [];
const updateCalls = [];
const toasts = [];
let needsSendFlag = true;
let hostArmed = null;
const ctl = createCommitEditController({
  platform: 'darwin',
  addEditThread: (item) => { addCalls.push(item); return Promise.resolve({ success: true }); },
  updateEditThread: (item) => { updateCalls.push(item); return Promise.resolve({ success: true }); },
  discardThread: () => Promise.resolve({ success: true }),
  sendPending: () => {},
  openBlockComment: () => {},
  composerBlocked: () => false,
  sendLabel: () => 'Send',
  threadNeedsSend: () => needsSendFlag,
  hostArmedBlock: () => hostArmed,
  onToast: (m) => { toasts.push(m); },
  onEditStart: () => {},
});
ctl.bind();

let passed = 0; let failed = 0;
function check(name, ok, detail) {
  if (ok) { passed += 1; console.log(`PASS ${name}`); }
  else { failed += 1; console.log(`FAIL ${name}`); if (detail !== undefined) console.log('  got:', detail); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function key(el, opts) {
  const ev = new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...opts });
  el.dispatchEvent(ev);
  return ev;
}
function typeChar(el, ch) {
  el.dispatchEvent(new dom.window.InputEvent('beforeinput', {
    bubbles: true, cancelable: true, inputType: 'insertText', data: ch,
  }));
}
function mousedown(el) { el.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true })); }

// jsdom has no layout: `aim` names the text spot the hit-test returns, and
// every range box holds the click point.
const BOX = { width: 10, height: 10, left: 0, right: 10, top: 0, bottom: 10 };
dom.window.Range.prototype.getClientRects = () => [BOX];
let aimed = null;
document.caretRangeFromPoint = () => {
  if (!aimed || !aimed.node.isConnected) return null;
  const r = document.createRange();
  r.setStart(aimed.node, aimed.offset);
  r.collapse(true);
  return r;
};
function textNode(el, needle) {
  const w = document.createTreeWalker(el, 4, null);
  let n;
  while ((n = w.nextNode())) {
    const i = n.data.indexOf(needle);
    if (i >= 0) return { node: n, i };
  }
  throw new Error(`no ${needle}`);
}
function aim(el, needle, delta = 0) {
  const { node, i } = textNode(el, needle);
  aimed = { node, offset: i + delta };
}
const clickAt = (el) => el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, clientX: 5, clientY: 5, detail: 1 }));
// A range from `from` (in its text node) to the end of `to` (in its own).
function rangeOver(el, from, to = from) {
  const a = textNode(el, from);
  const b = textNode(el, to);
  const r = document.createRange();
  r.setStart(a.node, a.i);
  r.setEnd(b.node, b.i + to.length);
  return r;
}
function select(el, from, to = from) {
  const r = rangeOver(el, from, to);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(r);
  return r;
}
const strip = () => document.querySelector('.rv-edit-compose');
// ⌫ over the selection inside an open edit, as Chromium hands it over.
function eraseSelection(el) {
  const r = window.getSelection().getRangeAt(0);
  const ev = new dom.window.InputEvent('beforeinput', { inputType: 'deleteContentBackward', bubbles: true, cancelable: true });
  ev.getTargetRanges = () => [{ startContainer: r.startContainer, startOffset: r.startOffset, endContainer: r.endContainer, endOffset: r.endOffset }];
  el.dispatchEvent(ev);
}

async function run() {
  // — which blocks take an edit —
  check('a card paragraph takes one', ctl.blockForRange(rangeOver(p1, 'fox')) === p1);
  check('so does a list item', ctl.blockForRange(rangeOver(li1, 'Count')) === li1);
  check('and a nested list\'s item', ctl.blockForRange(rangeOver($('inner'), 'inner')) === $('inner'));
  check('not a list item holding a list', ctl.blockForRange(rangeOver($('outer'), 'Outer')) === null);
  check('not a table\'s cell', ctl.blockForRange(rangeOver($('cell'), 'cell')) === null);
  check('not a block git removed whole', ctl.blockForRange(rangeOver($('gone'), 'Removed')) === null);
  check('not the agent\'s notes', ctl.blockForRange(rangeOver($('note'), 'agent')) === null);
  check('not a note beside a slice of code, inside the file\'s section', ctl.blockForRange(rangeOver($('nested'), 'nested')) === null);
  check('not words git removed', ctl.blockForRange(rangeOver(p1, 'quick')) === null);
  check('but a selection reaching the file\'s words', ctl.blockForRange(rangeOver(p1, 'quick', 'slow')) === p1);

  // — a word's click is the page's; a gap opens the editor —
  aim(p1, 'fox', 1);
  clickAt(p1);
  check('a click on a word opens no edit, and arms nothing here (the page arms it)',
    !ctl.isEditing() && !p1.classList.contains('rv-edit-armed') && ctl.armedBlock() === null);
  aim(p1, ' over');
  clickAt(p1);
  check('a click between two words opens the editor', ctl.isEditing() && p1.getAttribute('contenteditable') === 'true');
  const gone = p1.querySelector('.rv-git-del');
  check('git\'s removed words are drawn, not text', !!gone && gone.getAttribute('data-text') === 'quick'
    && !p1.querySelector('del:not(.md-pending-del)') && p1.textContent === 'The slow fox jumps over the dog.', p1.innerHTML);
  check('its added words and inline markup stay', !!p1.querySelector('ins:not([class])') && !!p1.querySelector('strong'));
  check('the block caret sits on the space clicked', p1.classList.contains('md-gap-caret')
    && (() => { const r = window.getSelection().getRangeAt(0); return r.startContainer.data.slice(r.startOffset).startsWith(' over'); })());
  for (const ch of 'high') typeChar(p1, ch);
  check('a word typed there gets its own space', p1.textContent === 'The slow fox jumps high over the dog.', p1.textContent);
  key(p1, { key: 'Enter' });
  await sleep(5);
  const sent = addCalls[0] || {};
  check('Enter sends one edit thread', !ctl.isEditing() && addCalls.length === 1 && sent.alsoSend === true);
  check('anchored to the file, quoting the block as the file now reads', sent.anchor && sent.anchor.path === 'docs/plan.md'
    && sent.anchor.snippet === 'The slow fox jumps over the dog.' && sent.anchor.wholeBlock === true
    && sent.anchor.heading === 'Limits', sent.anchor);
  check('the envelope is over the file\'s text: git\'s marks are not in it',
    sent.body === '[Edit]\nThe slow fox jumps<ins> high</ins> over the dog.\n[/Edit]', sent.body);
  check('the block is back as it was, git\'s marks and all', p1.innerHTML === P1, p1.innerHTML);

  // — Esc puts the removed words back —
  aim(p1, ' the dog');
  clickAt(p1);
  check('a second gap opens the editor', ctl.isEditing() && !!p1.querySelector('.rv-git-del'));
  key(p1, { key: 'Escape' });
  check('Esc reverts the block verbatim', !ctl.isEditing() && p1.innerHTML === P1, p1.innerHTML);

  // — a selection over removed and added words strikes only the file's —
  select(p1, 'quick', 'slow');
  key(p1, { key: 'Backspace' });
  const struck = p1.querySelector('del.md-pending-del');
  check('⌫ over removed and added words strikes the added ones',
    ctl.isEditing() && !!struck && struck.textContent === 'slow' && !!struck.closest('ins:not([class])'), p1.innerHTML);
  mousedown($('head'));
  await sleep(5);
  check('click-away commits it without sending', !ctl.isEditing() && addCalls.length === 2 && addCalls[1].alsoSend === false);
  check('striking an added word asks to drop it', addCalls[1].body === '[Edit]\nThe <del>slow</del> fox jumps over the dog.\n[/Edit]', addCalls[1].body);

  // — words git removed take no edit —
  select(p1, 'quick');
  const toastsBefore = toasts.length;
  key(p1, { key: 'Backspace' });
  check('⌫ on removed words opens no edit, and says why', !ctl.isEditing()
    && toasts.slice(toastsBefore).some((m) => /gone in this change/.test(m)), toasts.slice(toastsBefore));
  select(li1, 'request');
  const comma = key(li1, { key: ',' });
  check('punctuation over them is the quote comment\'s', !ctl.isEditing() && !comma.defaultPrevented);
  window.getSelection().removeAllRanges();

  // — a list item edits as a paragraph does —
  aim(li1, ' now');
  clickAt(li1);
  for (const ch of 'just') typeChar(li1, ch);
  key(li1, { key: 'Enter' });
  await sleep(5);
  const item = addCalls[2] || {};
  check('a list item\'s edit quotes the item as the file reads', item.anchor && item.anchor.snippet === 'Count per session now'
    && item.body === '[Edit]\nCount per session<ins> just</ins> now\n[/Edit]', item);
  check('and the item is back as it was', li1.innerHTML === LI1, li1.innerHTML);

  // — a stored edit re-marks its block in place —
  const stored = {
    id: 'd1',
    anchor_status: 'ok',
    anchor: { path: 'docs/plan.md', snippet: 'The slow fox jumps over the dog.', wholeBlock: true, heading: 'Limits' },
    messages: [{ author: 'user', body: '[Edit]\nThe slow fox <del>jumps </del><ins>leaps </ins>over the dog.\n[/Edit]', ts: 5 }],
  };
  needsSendFlag = true;
  let placed = ctl.decorateEditThreads([stored]);
  check('a stored edit finds its block by the file\'s text', placed.get('d1') === p1 && ctl.decoratedBlockFor('d1') === p1);
  const boldStrike = p1.querySelector('strong del.md-pending-del');
  check('a strike over a bold word stays bold', !!boldStrike && boldStrike.textContent === 'jumps', p1.innerHTML);
  const ins = p1.querySelector('ins.md-pending-ins');
  check('the insertion goes where it was typed, outside the bold', !!ins && ins.textContent === 'leaps ' && !ins.closest('strong')
    && p1.textContent === 'The slow fox jumps leaps over the dog.', p1.innerHTML);
  check('git\'s added words keep their mark, its removed ones are drawn',
    !!p1.querySelector('ins:not([class])') && p1.querySelector('.rv-git-del').getAttribute('data-text') === 'quick');
  ctl.decorateEditThreads([]);
  check('the block comes back verbatim when the edit goes', p1.innerHTML === P1, p1.innerHTML);
  const elsewhere = { ...stored, id: 'd2', anchor: { ...stored.anchor, path: 'docs/other.md' } };
  placed = ctl.decorateEditThreads([elsewhere]);
  check('an edit on another file\'s card marks nothing here', !placed.has('d2') && p1.innerHTML === P1);

  // — a pending edit reopens at its marks —
  placed = ctl.decorateEditThreads([stored]);
  const mark = p1.querySelector('ins.md-pending-ins');
  aimed = { node: mark.firstChild, offset: 2 };
  mark.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, clientX: 5, clientY: 5, detail: 1 }));
  check('a click on its mark reopens the edit', ctl.isEditing() && !!strip() && !!p1.querySelector('.rv-git-del'));
  select(p1, 'dog');
  eraseSelection(p1);
  mousedown($('head'));
  await sleep(5);
  check('click-away updates the stored edit', !ctl.isEditing() && updateCalls.length === 1 && updateCalls[0].threadId === 'd1');
  check('with the old marks kept and the new strike, still over the file\'s text',
    updateCalls[0].body === '[Edit]\nThe slow fox <del>jumps</del><del> </del><ins>leaps </ins>over the <del>dog</del>.\n[/Edit]', updateCalls[0].body);
  check('the block is back as it was', p1.innerHTML === P1, p1.innerHTML);

  // — a sent edit seals its block —
  needsSendFlag = false;
  ctl.decorateEditThreads([stored]);
  check('a sent edit rests in slate', !!p1.querySelector('del.md-sent-del') && !p1.querySelector('.md-pending-del'));
  aim(p1, ' the dog');
  clickAt(p1);
  check('a gap on it opens no edit', !ctl.isEditing());
  hostArmed = p1;
  const before = toasts.length;
  key(p1, { key: 'Backspace' });
  check('⌫ on it, armed by the page, says it is sent', toasts.slice(before).some((m) => /awaiting the agent/.test(m)), toasts.slice(before));
  hostArmed = null;
  ctl.decorateEditThreads([]);

  // — a comment on all of an armed block offers no edit —
  const whole = document.createRange();
  whole.selectNodeContents(p1);
  ctl.commentingOn(p1);
  check('a comment on a whole block the page armed offers no To edit', ctl.blockForRange(whole) === null);
  aim(p1, 'fox', 1);
  clickAt(p1);
  check('the next click forgets it', ctl.blockForRange(whole) === p1);

  // — the commit message edits as before —
  select(subject, 'rounding');
  key(subject, { key: 'Backspace' });
  key(subject, { key: 'Enter' });
  await sleep(5);
  const commit = addCalls[addCalls.length - 1] || {};
  check('the commit message still takes its edits', commit.anchor && commit.anchor.path === '(commit message)'
    && /<del>rounding<\/del>/.test(commit.body), commit);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

run().catch((e) => { console.error(e); process.exit(1); });
