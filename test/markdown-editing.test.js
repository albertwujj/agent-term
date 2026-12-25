// Guards the editing core end to end, driving the REAL src/markdown-viewer.js
// in jsdom through the actual gestures (click → key → edit → blur/Enter/Esc →
// undo → ⌘↩):
//  - first-key dispatch opens the editor; every block — paragraphs, headings,
//    and markup (bold, links, lists) — edits directly on the rendered text
//    (contenteditable); the source is frozen and never touched
//  - committing decorates the block in place — wrapped paragraphs and
//    headings included — never duplicating it
//  - write-back preserves untouched soft-wrap points and the heading marker
//  - Enter sends a rendered edit (entry Enter starts it with a break atom;
//    Shift+Enter breaks while editing); Esc reverts; undo dissolves the batch
//  - ⌘↩ sends: the [Edit] envelope carries <del>/<ins> (a break rides as a
//    real "\n" inside <ins>), the disk is NOT written (an edit is a
//    comment), unconsumed edits render sent (slate)
//  - agent changes get the green bar; it ages one level per user send.
// This exists because a strip refactor once crashed the whole pending render
// pass (pending edits lost all presentation) and no test noticed.

const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
  pretendToBeVisual: true,
});
global.window = dom.window;
global.document = dom.window.document;
global.Node = dom.window.Node;
global.requestAnimationFrame = dom.window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
global.cancelAnimationFrame = dom.window.cancelAnimationFrame = (id) => clearTimeout(id);
dom.window.matchMedia = dom.window.matchMedia || (() => ({
  matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
}));
if (!dom.window.CSS) dom.window.CSS = { escape: (s) => s };
// The selection-comment path needs the CSS Custom Highlight API; jsdom lacks
// it. Stub the two entry points the viewer checks so the REAL selection code
// runs against real jsdom ranges (not a reimplementation).
if (!dom.window.CSS.highlights) dom.window.CSS.highlights = new Map();
if (!dom.window.Highlight) dom.window.Highlight = class { constructor() {} };
dom.window.Range.prototype.getClientRects = dom.window.Range.prototype.getClientRects
  || (() => [{ width: 10, height: 10, left: 0, right: 10, top: 0, bottom: 10 }]);
dom.window.Range.prototype.getBoundingClientRect = dom.window.Range.prototype.getBoundingClientRect
  || (() => ({ width: 10, height: 10, left: 0, right: 10, top: 0, bottom: 10 }));

const { createMarkdownViewer } = require('../src/markdown-viewer');

// Source lines (1-based): 1 heading | 3-4 wrapped paragraph | 6 single-line
// paragraph | 8 markup line | 10 tail paragraph (stale-thread target)
const FIXTURE = [
  '# Heading Words Here',
  '',
  'A scratch document for validating the comment round-trip. Each',
  'section invites a different kind of comment.',
  '',
  'Second paragraph on one source line only.',
  '',
  'This line has **bold** inline markup in it.',
  '',
  'Tail paragraph stays put.',
  '',
  'A closing paragraph kept clean for the preflight check.',
  '',
  'A spare paragraph kept clean for the enter-send check.',
  '',
  'A last paragraph kept clean for the send-anyway check.',
  '',
  '<p>',
  '  <img src="assets/a.jpg" width="120" alt="shot a">',
  '  &nbsp;',
  '  <img src="assets/b.jpg" width="120" alt="shot b">',
  '</p>',
  '',
  '![shot c](assets/c.jpg)',
].join('\n');

// Store mock mimicking main's md-add-threads: tick the turn, one open thread
// per payload, note as a second message.
// Pre-seeded stale sent thread: its envelope line is a PREFIX of the live
// tail paragraph (the doc moved on). It must never strike live text — the
// honest fallback is the sent source box replacing the target.
let store = {
  version: 1,
  turn: 1,
  threads: [{
    id: 't-stale',
    title: '',
    anchor: { snippet: 'Tail paragraph', context: '', wholeBlock: false, heading: '' },
    anchor_status: 'ok',
    messages: [{ author: 'user', body: '[Edit]\nTail paragraph<del> junk</del>\n[/Edit]', ts: 1, turn: 1 }],
  }],
};
const sentBatches = [];
let focusTerminalCalls = 0;
// Preflight mock: default "runbook found"; tests flip it to acked/canceled.
let preflightResult = { runbook: '/fake/agent-threads/md/user-intent.md' };
let lastAllowMissingRunbook = null;
let cloneRequests = 0;
const helped = [];
const writes = [];
let threadSeq = 0;
// Mutable disk: the test simulates agent writes by mutating these directly.
let diskContent = FIXTURE;
let diskMtime = 1;

const noop = () => {};
const toasts = [];
const viewer = createMarkdownViewer({
  readMarkdownFile: async () => ({ success: true, path: '/fake/doc.md', content: diskContent, mtimeMs: diskMtime, size: diskContent.length }),
  statMarkdownFile: async () => ({ success: true, mtimeMs: diskMtime, size: diskContent.length }),
  submitMarkdownThreads: async ({ threads, batchKind, allowMissingRunbook }) => {
    sentBatches.push({ threads, batchKind });
    lastAllowMissingRunbook = allowMissingRunbook;
    store = { ...store, turn: store.turn + 1 };
    for (const t of threads) {
      store.threads.push({
        id: `t-${++threadSeq}`,
        title: '',
        anchor: t.anchor,
        anchor_status: 'ok',
        messages: [
          { author: 'user', body: t.body, ts: 1, turn: store.turn },
          ...(t.note ? [{ author: 'user', body: t.note, ts: 1, turn: store.turn }] : []),
        ],
      });
    }
    return { success: true, data: store };
  },
  preflightMarkdownRunbook: async () => preflightResult,
  requestRunbookClone: async () => { cloneRequests++; return { ok: true }; },
  openHelp: (name) => helped.push(name),
  readMarkdownThreads: async () => ({ success: true, data: store }),
  addMarkdownThreadMessage: async () => ({ success: true, data: store }),
  writeMarkdownFile: async ({ content }) => {
    writes.push(content);
    diskContent = content;
    diskMtime += 1;
    return { success: true, path: '/fake/doc.md', mtimeMs: diskMtime, size: content.length };
  },
  showToast: (message) => toasts.push(message),
  openURL: noop,
  getTerminalMetrics: () => ({ cols: 80, rows: 24, cellWidth: 8, cellHeight: 16 }),
  focusTerminal: () => { focusTerminalCalls += 1; },
  openSearchBar: noop,
  closeSearchBar: noop,
  getSearchState: () => ({ isOpen: false }),
  onClose: noop,
  platform: 'darwin',
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const primary = () => document.querySelectorAll('.md-viewer-body')[0];
const key = (init) => document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, ...init }));

function clickBlock(matchText) {
  const el = Array.from(primary().querySelectorAll('[data-md-anchor-id]'))
    .find((b) => b.textContent.includes(matchText));
  el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  return el;
}

function editing() {
  return primary().querySelector('.md-rendered-editing');
}

// Opens the editor after the block's last word, the way a click on the spot
// just after its last character does. jsdom has no layout, so the hit-test and
// the character boxes are stubbed for this one click: the caret would land
// after the last character, whose box ends left of the click.
const BOX = { width: 10, height: 10, left: 0, right: 10, top: 0, bottom: 10 };
function openAtEnd(matchText) {
  const el = Array.from(primary().querySelectorAll('[data-md-anchor-id]'))
    .find((b) => b.textContent.includes(matchText));
  const nodes = [];
  const walker = document.createTreeWalker(el, 4, null);
  let n;
  while ((n = walker.nextNode())) nodes.push(n);
  const last = nodes.reverse().find((t) => /\S/.test(t.data));
  const offset = last.data.search(/\S\s*$/) + 1;
  const savedHit = document.caretRangeFromPoint;
  const savedRects = dom.window.Range.prototype.getClientRects;
  document.caretRangeFromPoint = () => { const r = document.createRange(); r.setStart(last, offset); r.collapse(true); return r; };
  dom.window.Range.prototype.getClientRects = () => [BOX];
  try {
    el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, clientX: 12, clientY: 5, detail: 1 }));
  } finally {
    document.caretRangeFromPoint = savedHit;
    dom.window.Range.prototype.getClientRects = savedRects;
  }
  return el;
}

// ⌫ inside the open editor, as Chromium hands it over: a beforeinput delete
// whose target range is the char before the caret.
function erase(el) {
  const r = dom.window.getSelection().getRangeAt(0);
  const ev = new dom.window.InputEvent('beforeinput', { inputType: 'deleteContentBackward', bubbles: true, cancelable: true });
  ev.getTargetRanges = () => [{ startContainer: r.startContainer, startOffset: r.startOffset - 1, endContainer: r.startContainer, endOffset: r.startOffset }];
  el.dispatchEvent(ev);
}

// Simulates the outcome of native typing in the contenteditable block, then
// ends the edit via blur, Enter, or Escape.
async function renderedEdit(matchText, newText, endKey = 'blur') {
  openAtEnd(matchText);
  await sleep(5);
  const el = editing();
  if (!el) throw new Error(`no rendered editor on ${matchText}`);
  el.textContent = newText;
  // A key fires on the focused editing surface, not the document (capture on
  // document still sees it) — the editor's send/break keys guard on the target.
  if (endKey === 'blur') el.dispatchEvent(new dom.window.Event('blur'));
  else el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: endKey }));
  await sleep(10);
  return el;
}

// Actions rest folded; clicking a pending mark expands the strip first.
async function clickStripButton(label) {
  if (!primary().querySelector('.md-pending-strip:not(.sent)')) {
    const mark = primary().querySelector('del.md-pending-del, ins.md-pending-ins');
    if (mark) {
      mark.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
      await sleep(10);
    }
  }
  const strip = primary().querySelector('.md-pending-strip:not(.sent)');
  Array.from(strip.querySelectorAll('button')).find((b) => b.textContent === label)
    .dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
}

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail !== undefined ? `  ${JSON.stringify(detail)}` : ''}`); }
}

async function run() {
  await viewer.open({ filePath: '/fake/doc.md' });
  await sleep(30);

  // --- stale sent thread must not bite live text (line-boundary rule) ---
  check('stale thread does not strike text into a longer live line',
    primary().querySelectorAll('p del.md-sent-del').length === 0);
  check('stale thread falls back to the sent box', primary().querySelectorAll('.md-pending-diff.sent').length === 1);

  // --- letters with no clicked target must pass through untouched ---
  {
    const before = document.body.innerHTML.length;
    const ev = new dom.window.KeyboardEvent('keydown', { key: 'g', bubbles: true, cancelable: true });
    const notPrevented = document.dispatchEvent(ev);
    await sleep(10);
    check('a letter without an active target is not consumed',
      notPrevented && !ev.defaultPrevented && document.body.innerHTML.length === before);
  }

  // --- first-key dispatch: letters and digits comment, space edits ---
  clickBlock('Second paragraph');
  await sleep(5);
  key({ key: 'K' }); // an aside starts sentence-case as naturally as not
  await sleep(10);
  {
    const caps = document.querySelector('.md-comment-card textarea, textarea.cu-ta');
    check('an uppercase letter opens the comment composer seeded with it',
      !!caps && caps.value === 'K', caps && caps.value);
    if (caps) caps.value = '';
  }
  key({ key: 'Escape' });
  await sleep(10);
  clickBlock('Second paragraph');
  await sleep(5);
  key({ key: '3' }); // ...and with a count ("3 issues:") as naturally as with a word
  await sleep(10);
  {
    const digit = document.querySelector('.md-comment-card textarea, textarea.cu-ta');
    check('a digit opens the comment composer seeded with it',
      !!digit && digit.value === '3' && !editing(), digit && digit.value);
    if (digit) digit.value = '';
  }
  key({ key: 'Escape' });
  await sleep(10);
  clickBlock('Second paragraph');
  await sleep(5);
  key({ key: ' ' }); // an armed block holds no caret: Space turns the page
  key({ key: 'Backspace' }); // and ⌫ has nothing to act on
  await sleep(10);
  check('Space and ⌫ on an armed block open no edit and no comment',
    !editing() && !document.querySelector('.md-comment-card'));
  key({ key: 'Escape' });
  await sleep(10);

  // --- wrapped paragraph: edits directly on the rendered text ---
  openAtEnd('A scratch document');
  await sleep(5);
  const para = editing();
  check('a click after the last word opens editing on the rendered block', !!para && para.contentEditable === 'true');
  erase(para);
  await sleep(5);
  check('no textarea for a mappable block', !document.querySelector('.md-block-editor'));
  const editStripBtns = Array.from(document.querySelectorAll('.md-editing-strip button'));
  check('a labeled send rides the live edit', editStripBtns.some((b) => b.textContent.startsWith('Send')), editStripBtns.map((b) => b.textContent));
  check('the live-edit control sits inline in the pane', !!(document.querySelector('.md-editing-strip')
    && document.querySelector('.md-editing-strip').closest('.md-spread-pane')));
  check('a clickable undo rides the live edit', editStripBtns.some((b) => b.textContent === 'Revert'));
  check('the live-edit control carries the note field (same control as revisit)',
    !!document.querySelector('.md-editing-strip textarea'));
  {
    // The strip sits in one copy; the other copy carries a blank right after
    // the block's twin, so both copies keep the same height below the block
    // (a right page runs from the other copy at the left page's offset).
    const twin = Array.from(document.querySelectorAll('.md-viewer-body')[1].querySelectorAll('p'))
      .find((el) => el.textContent.includes('A scratch'));
    const blank = twin && twin.nextElementSibling;
    check('the live-edit strip has a blank after the block\'s twin in the other copy',
      !!(blank && blank.classList.contains('md-editing-strip-spacer')),
      blank && blank.className);
    check('the blank is in the copy the strip is not', document.querySelectorAll('.md-editing-strip-spacer').length === 1
      && !document.querySelector('.md-editing-strip-spacer').closest('.md-viewer-body').contains(document.querySelector('.md-editing-strip')));
  }
  {
    // Strike-in-place, a unit at a time: ⌫ strikes the last unit (here the
    // full stop) rather than removing it — the text stays whole, the unit
    // now sits in a <del>.
    const original = FIXTURE.split('\n').slice(2, 4).join('\n');
    const struck = para && para.querySelector('del.md-pending-del');
    check('⌫ strikes the last unit in place, the full stop a unit of its own',
      !!struck && struck.textContent === '.' && para.textContent === original,
      { struck: struck && struck.textContent, text: para && para.textContent.slice(-8) });
  }

  // --- action-by-action history: ⌘Z steps back one action, ⌘⇧Z forward ---
  para.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: 'z', metaKey: true }));
  await sleep(10);
  check('cmd+z undoes the entry strike, session stays open',
    !para.querySelector('del.md-pending-del') && editing() === para,
    para.innerHTML.slice(-40));
  para.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: 'z', metaKey: true, shiftKey: true }));
  await sleep(10);
  check('cmd+shift+z redoes the strike',
    !!para.querySelector('del.md-pending-del'), para.innerHTML.slice(-40));

  para.textContent = 'A scratch for validating the comment round-trip. Each\nsection invites a different kind of comment.';
  para.dispatchEvent(new dom.window.Event('blur'));
  await sleep(10);
  const wrapped = primary().querySelector('p.md-pending-block');
  check('wrapped paragraph decorates in place on commit', !!wrapped);
  check('no source box for a mappable edit', primary().querySelectorAll('.md-pending-diff:not(.sent)').length === 0);
  check('decoration strikes exactly the deleted word',
    wrapped && wrapped.querySelector('del.md-pending-del') && wrapped.querySelector('del.md-pending-del').textContent.trim() === 'document');
  check('the block is decorated, not duplicated',
    Array.from(primary().querySelectorAll('p')).filter((el) => el.textContent.includes('A scratch')).length === 1);
  check('the in-edit strip leaves with the edit', !document.querySelector('.md-editing-strip'));
  check('the strip\'s blank leaves with it', !document.querySelector('.md-editing-strip-spacer'));
  check('a resting pending edit carries no strip', !primary().querySelector('.md-pending-strip:not(.sent)'));
  wrapped.querySelector('del.md-pending-del').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await sleep(10);
  const wrappedNow = primary().querySelector('p.md-pending-block');
  const strip = primary().querySelector('.md-pending-strip:not(.sent)');
  check('clicking the struck text reopens the edit, its strip under the block',
    !!(strip && wrappedNow && editing() === wrappedNow && wrappedNow.nextElementSibling === strip));
  check('the reopened edit keeps its marks', !!(wrappedNow && wrappedNow.querySelector('del.md-pending-del')));
  check('the resting note row steps aside while the strip is up',
    !document.querySelector('.md-pending-note-mark'));
  const labels = strip ? Array.from(strip.querySelectorAll('button')).map((b) => b.textContent) : [];
  check('the revealed edit is the shared composer bubble (Revert + Send)',
    !!(strip && labels.includes('Revert') && labels.some((l) => l.startsWith('Send'))), labels);
  check('the note is the composer textarea, same widget as a comment',
    !!(strip && strip.querySelector('textarea') && /note/i.test(strip.querySelector('textarea').placeholder || '')));
  editing().dispatchEvent(new dom.window.Event('blur')); // a press elsewhere commits
  await sleep(10);
  check('click-away closes the strip and the edit rests again',
    !primary().querySelector('.md-pending-strip:not(.sent)') && !!primary().querySelector('.md-pending-note-mark'));

  await clickStripButton('Revert');
  await sleep(10);
  check('undo restores the paragraph',
    Array.from(primary().querySelectorAll('p')).some((el) => el.textContent.includes('A scratch document')));
  check('undo leaves no pending presentation',
    primary().querySelectorAll('.md-pending-diff:not(.sent), .md-pending-block, .md-pending-strip:not(.sent)').length === 0);

  // --- selection-shaped entries strike the whole selection, not one char ---
  {
    // A triple-click's live range ends at the NEXT block's start; the entry
    // clamps it to the armed block instead of degrading to a caret strike.
    const p = Array.from(primary().querySelectorAll('p'))
      .find((el) => el.textContent.includes('Second paragraph'));
    const sel = dom.window.getSelection();
    const r = document.createRange();
    r.setStart(p.firstChild, 0);
    r.setEnd(p.nextElementSibling, 0);
    sel.removeAllRanges(); sel.addRange(r);
    p.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true }));
    await sleep(10); // the arm sits behind a setTimeout(0)
    key({ key: 'Backspace' });
    await sleep(10);
    const ed = editing();
    const struck = ed ? Array.from(ed.querySelectorAll('del.md-pending-del')).map((d) => d.textContent).join('') : '';
    check('a selection reaching the next block strikes this whole block',
      !!ed && struck === 'Second paragraph on one source line only.', JSON.stringify(struck));
    key({ key: 'Escape' });
    await sleep(10);
  }
  {
    // A virtual-drag selection lives only in the armed record — no live DOM
    // range. The record alone must carry the entry strike.
    const p = Array.from(primary().querySelectorAll('p'))
      .find((el) => el.textContent.includes('Second paragraph'));
    const at = p.textContent.indexOf('paragraph');
    const sel = dom.window.getSelection();
    const r = document.createRange();
    r.setStart(p.firstChild, at);
    r.setEnd(p.firstChild, at + 'paragraph'.length);
    sel.removeAllRanges(); sel.addRange(r);
    p.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true }));
    await sleep(10);
    sel.removeAllRanges();
    key({ key: 'Backspace' });
    await sleep(10);
    const ed = editing();
    const struck = ed ? Array.from(ed.querySelectorAll('del.md-pending-del')).map((d) => d.textContent).join('') : '';
    check('an armed selection record strikes without a live range',
      !!ed && struck === 'paragraph', JSON.stringify(struck));
    key({ key: 'Escape' });
    await sleep(10);
  }
  {
    // A caret parked inside struck text must not grow the strike: typing there
    // splits the del and the insertion takes the seam, outside both halves.
    const p = Array.from(primary().querySelectorAll('p'))
      .find((el) => el.textContent.includes('Second paragraph'));
    const at = p.textContent.indexOf('source');
    const sel = dom.window.getSelection();
    const r = document.createRange();
    r.setStart(p.firstChild, at);
    r.setEnd(p.firstChild, at + 'source'.length);
    sel.removeAllRanges(); sel.addRange(r);
    p.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true }));
    await sleep(10);
    key({ key: 'Backspace' });
    await sleep(10);
    const ed = editing();
    const del = ed && ed.querySelector('del.md-pending-del');
    const mid = document.createRange();
    mid.setStart(del.firstChild, 2);
    mid.collapse(true);
    sel.removeAllRanges(); sel.addRange(mid);
    ed.dispatchEvent(new dom.window.InputEvent('beforeinput', {
      inputType: 'insertText', data: 'X', bubbles: true, cancelable: true,
    }));
    await sleep(10);
    const dels = Array.from(ed.querySelectorAll('del.md-pending-del')).map((d) => d.textContent);
    const ins = ed.querySelector('ins.md-pending-ins');
    check('typing mid-strike splits the del around a clean ins',
      dels.join('|') === 'so|urce' && !!ins && ins.textContent === 'X' && !ins.closest('del'),
      ed && ed.innerHTML.slice(0, 160));
    const tailDel = Array.from(ed.querySelectorAll('del.md-pending-del')).pop();
    const end = document.createRange();
    end.setStart(tailDel.firstChild, tailDel.textContent.length);
    end.collapse(true);
    sel.removeAllRanges(); sel.addRange(end);
    ed.dispatchEvent(new dom.window.InputEvent('beforeinput', {
      inputType: 'insertText', data: 'Y', bubbles: true, cancelable: true,
    }));
    await sleep(10);
    const nested = ed.querySelector('del.md-pending-del ins.md-pending-ins');
    check('typing at the strike edge hops out of the del',
      !nested && ed.textContent.includes('urceY'), ed && ed.innerHTML.slice(0, 160));
    key({ key: 'Escape' });
    await sleep(10);
  }

  // --- a word-merge edit strikes only what was removed (no duplication) ---
  // "one source" -> "onesource" (delete the space). A prior word-snap turned
  // this into a duplicated "one onesource"; the minimal diff strikes just the
  // removed space.
  {
    openAtEnd('Second paragraph');
    await sleep(5);
    const ed = editing();
    ed.textContent = 'Second paragraph on onesource line only.';
    ed.dispatchEvent(new dom.window.Event('blur'));
    await sleep(10);
    const merged = primary().querySelector('p.md-pending-block');
    const del = merged && merged.querySelector('del.md-pending-del');
    check('word-merge edit strikes only the removed space',
      !!del && del.textContent === ' ' && !merged.querySelector('ins.md-pending-ins'), del && JSON.stringify(del.textContent));
    check('word-merge edit does not duplicate the word',
      merged && (merged.textContent.match(/source/g) || []).length === 1, merged && merged.textContent);
    await clickStripButton('Revert'); // undo
    await sleep(10);
  }

  // --- undo works even when a commit-adjacent click left a comment target ---
  await renderedEdit('A scratch document', 'A scratch for validating the comment round-trip. Each\nsection invites a different kind of comment.');
  clickBlock('Second paragraph'); // sets the active comment target
  await sleep(10);
  await clickStripButton('Revert');
  await sleep(10);
  check('undo re-renders even with an active comment target',
    !primary().querySelector('p.md-pending-block') && !primary().querySelector('.md-pending-strip:not(.sent)')
    && Array.from(primary().querySelectorAll('p')).some((el) => el.textContent.includes('A scratch document')));

  // --- heading edits on its rendered text, marker invisible ---
  openAtEnd('Heading');
  await sleep(5);
  const h1edit = editing();
  check('heading edits on the rendered text without its marker',
    !!h1edit && h1edit.tagName === 'H1' && !h1edit.textContent.includes('#'));
  h1edit.textContent = 'Heading Deeds Here';
  h1edit.dispatchEvent(new dom.window.Event('blur'));
  await sleep(10);
  const h1 = primary().querySelector('h1.md-pending-block');
  check('heading decorates in place after commit', !!h1);
  check('heading decoration carries del/ins', !!(h1 && h1.querySelector('del.md-pending-del') && h1.querySelector('ins.md-pending-ins')));
  await clickStripButton('Revert');
  await sleep(10);

  // --- stray spaces from word deletion stay on the typeset path ---
  for (const [label, value] of [['double space', 'Heading  Here'], ['trailing space', 'Heading Words '], ['leading space', ' Words Here']]) {
    await renderedEdit('Heading', value);
    check(`${label} still decorates the heading in place`,
      !!primary().querySelector('h1.md-pending-block') && primary().querySelectorAll('.md-pending-diff:not(.sent)').length === 0);
    await clickStripButton('Revert');
    await sleep(10);
  }

  // --- Esc reverts a rendered edit ---
  await renderedEdit('Second paragraph', 'Second paragraph rewritten entirely.', 'Escape');
  check('esc reverts the rendered edit',
    Array.from(primary().querySelectorAll('p')).some((el) => el.textContent === 'Second paragraph on one source line only.')
    && !editing() && primary().querySelectorAll('.md-pending-block').length === 0);

  // --- markup block strikes in place, like prose (the source textarea is gone) ---
  {
    // Click the markup line, select the word "bold" (its own text node inside
    // <strong>), and ⌫: the entry key strikes the selection in place on the
    // rendered contenteditable — no source textarea anywhere.
    clickBlock('bold');
    await sleep(5);
    const markupP = Array.from(primary().querySelectorAll('p')).find((el) => el.textContent.includes('bold'));
    const boldNode = markupP.querySelector('strong').firstChild;
    const range = document.createRange();
    range.setStart(boldNode, 0);
    range.setEnd(boldNode, 'bold'.length);
    const sel = dom.window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    markupP.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true })); // the selection arms
    await sleep(10);
    key({ key: 'Backspace' });
    await sleep(5);
    const ed = editing();
    check('markup block edits on the rendered surface, no source textarea',
      !!ed && ed.contentEditable === 'true' && !document.querySelector('.md-block-editor'));
    const struck = ed && ed.querySelector('del.md-pending-del');
    check('striking a markup word marks it in place, not in a textarea',
      !!struck && struck.textContent === 'bold' && !document.querySelector('.md-block-editor'), struck && struck.textContent);
    ed.dispatchEvent(new dom.window.Event('blur'));
    await sleep(10);
    const marked = primary().querySelector('p.md-pending-block');
    // The overlay strikes the RENDERED word inside its <strong>; the raw ** never
    // enters the decoration (nor, therefore, the [Edit] envelope that overlayToEnvelope
    // derives from these same marks — the real-app drive asserts the sent body).
    check('the markup edit rests decorated in place, striking the rendered word',
      !!marked && marked.querySelector('strong del.md-pending-del')
      && marked.querySelector('strong del.md-pending-del').textContent === 'bold');
    check('the markup decoration carries no source syntax',
      !!marked && !marked.innerHTML.includes('**') && primary().querySelectorAll('.md-pending-diff:not(.sent)').length === 0);
    await clickStripButton('Revert'); // clean the block for the sections below
    await sleep(10);
  }

  // --- queued comments rest as marks; click reopens the composer ---
  clickBlock('bold');
  await sleep(5);
  key({ key: 'k' }); // letter enters comment mode
  await sleep(10);
  const composer = document.querySelector('.md-comment-card textarea, textarea.cu-ta');
  check('a letter on a target opens the comment composer', !!composer);
  composer.value = 'keep this list tight';
  clickBlock('Second paragraph'); // click away queues the draft
  await sleep(10);
  const qmark = primary().querySelector('.md-queued-comment-mark');
  check('a clicked-away comment rests as a small mark, not a card',
    !!qmark && !primary().querySelector('.md-queued-comment-card'));
  check('the mark reads the draft back on hover', qmark && qmark.title.includes('keep this list tight'), qmark && qmark.title);
  qmark.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await sleep(10);
  const reopened = document.querySelector('.md-comment-card textarea, textarea.cu-ta');
  check('clicking the mark reopens the composer with the draft', !!reopened && reopened.value === 'keep this list tight');
  reopened.value = '';
  clickBlock('Second paragraph'); // empty draft dissolves
  await sleep(10);
  check('an emptied draft leaves nothing behind',
    !primary().querySelector('.md-queued-comment-mark') && !document.querySelector('.md-comment-card textarea, textarea.cu-ta'));

  // Escape backs out of a revisit (the comment survives as its mark);
  // Discard deletes the comment — draft or queued original alike.
  clickBlock('bold');
  await sleep(5);
  key({ key: 'k' });
  await sleep(10);
  document.querySelector('.md-comment-card textarea, textarea.cu-ta').value = 'delete me later';
  clickBlock('Second paragraph'); // queue it
  await sleep(10);
  primary().querySelector('.md-queued-comment-mark').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await sleep(10);
  key({ key: 'Escape' });
  await sleep(10);
  check('escape on a revisit restores the queued mark',
    !!primary().querySelector('.md-queued-comment-mark') && !document.querySelector('.md-comment-card textarea, textarea.cu-ta'));
  primary().querySelector('.md-queued-comment-mark').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await sleep(10);
  const discardBtn = Array.from(document.querySelectorAll('.md-comment-card button'))
    .find((b) => b.textContent === 'Discard');
  check('the bubble offers Discard', !!discardBtn);
  discardBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await sleep(10);
  check('discard on a revisit deletes the queued comment',
    !primary().querySelector('.md-queued-comment-mark') && !document.querySelector('.md-comment-card textarea, textarea.cu-ta'));
  clickBlock('Second paragraph'); // clear the lingering active target
  await sleep(10);
  key({ key: 'Escape' });
  await sleep(10);

  // --- an edit and a comment on the SAME block coexist, and the edit stays
  //     rollback-able. layoutSpread freezes on any queued comment (its rebuild
  //     would wipe the marks), which used to leave a commit/undo on a commented
  //     block unrendered — the edit was neither shown nor undoable. ---
  clickBlock('Second paragraph');
  await sleep(5);
  key({ key: 'n' }); // letter -> comment on this block
  await sleep(10);
  const shComposer = document.querySelector('.md-comment-card textarea, textarea.cu-ta');
  check('a comment opens on the block to be edited', !!shComposer);
  if (shComposer) shComposer.value = 'a note on this block';
  clickBlock('bold'); // click away queues the comment
  await sleep(10);
  check('the comment rests as a mark before the edit', !!primary().querySelector('.md-queued-comment-mark'));
  // Edit the SAME block while its comment is queued.
  await renderedEdit('Second paragraph', 'Second paragraph on ONE source line only.', 'blur');
  await sleep(10);
  check('an edit on a commented block renders (not frozen by the queued comment)',
    primary().querySelectorAll('.md-viewer-body .md-pending-block, .md-viewer-body ins.md-pending-ins, .md-viewer-body del.md-pending-del').length > 0);
  check('the comment mark survives the edit re-render', !!primary().querySelector('.md-queued-comment-mark'));
  // The edit's Revert is reachable: clicking the struck/inserted text reveals the bubble.
  const shMark = primary().querySelector('.md-viewer-body ins.md-pending-ins, .md-viewer-body del.md-pending-del');
  shMark.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await sleep(10);
  const shStrip = primary().querySelector('.md-pending-strip:not(.sent)');
  check('the edit is rollback-able on a commented block (Undo in the bubble)',
    !!(shStrip && Array.from(shStrip.querySelectorAll('button')).some((b) => b.textContent === 'Revert')));
  await clickStripButton('Revert');
  await sleep(10);
  check('undo clears the edit but keeps the comment',
    primary().querySelectorAll('.md-pending-block, ins.md-pending-ins, del.md-pending-del').length === 0
      && !!primary().querySelector('.md-queued-comment-mark'));
  // Clean up so the block is pristine for the selection section below.
  primary().querySelector('.md-queued-comment-mark').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await sleep(10);
  const shCleanup = document.querySelector('.md-comment-card textarea, textarea.cu-ta');
  if (shCleanup) shCleanup.value = '';
  clickBlock('bold');
  await sleep(10);
  key({ key: 'Escape' });
  await sleep(10);

  // --- SELECTION comment (drag-select + letter) also rests as a mark ---
  // (the block-comment path above shares the queue plumbing, but the
  // selection path reaches it differently — this is the case the real app
  // exercises and the jsdom suite previously missed.)
  {
    const target = Array.from(primary().querySelectorAll('p'))
      .find((el) => el.textContent.includes('one source line only'));
    const node = Array.from(target.childNodes).find((n) => n.nodeType === 3 && n.textContent.includes('source'));
    const at = node.textContent.indexOf('source');
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + 'source'.length);
    const sel = dom.window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    primary().dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true }));
    await sleep(10);
    key({ key: 'c' }); // letter opens the selection comment composer
    await sleep(10);
    const selComposer = document.querySelector('.md-comment-card textarea, textarea.cu-ta');
    check('a letter on a live selection opens the comment composer', !!selComposer);
    if (selComposer) {
      selComposer.value = 'tighten this phrase';
      clickBlock('This line has'); // click away queues the selection comment
      await sleep(10);
      check('a queued SELECTION comment rests as a mark, not a card',
        !!primary().querySelector('.md-queued-comment-mark') && !primary().querySelector('.md-queued-comment-card'));
      const selMark = primary().querySelector('.md-queued-comment-mark');
      check('the selection-comment mark reads the draft back', selMark && selMark.title.includes('tighten this phrase'));
      selMark.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
      await sleep(10);
      const selReopen = document.querySelector('.md-comment-card textarea, textarea.cu-ta');
      check('clicking the selection mark reopens its composer', !!selReopen && selReopen.value === 'tighten this phrase');
      selReopen.value = '';
      clickBlock('This line has');
      await sleep(10);
      clickBlock('This line has');
      await sleep(10);
      key({ key: 'Escape' });
      await sleep(10);
    }
  }

  // --- agent change lands with the fresh green bar (age 0) ---
  diskContent = diskContent.replace(
    'section invites a different kind of comment.',
    'section invites a different kind of comment today.',
  );
  diskMtime += 1;
  await sleep(1700); // refresh poll + debounce
  const changedP = () => Array.from(primary().querySelectorAll('p')).find((el) => el.textContent.includes('comment today'));
  check('agent change lands with the fresh green bar',
    !!changedP() && changedP().classList.contains('md-change-bar')
    && !changedP().classList.contains('md-change-age-1') && !changedP().classList.contains('md-change-age-2'));

  // --- three rendered edits, one batch: wrap points and marker preserved ---
  await renderedEdit('A scratch document', 'A scratch document for validating the comment. Each\nsection invites a different kind of comment today.');
  await renderedEdit('Second paragraph', 'Second paragraph on a single source line only.');
  await renderedEdit('Heading', 'Heading Here');

  // The single-line edit carries a note: open its strip via a mark, type, fold
  // back. The note rides the batch as the thread's second message.
  {
    const p2 = () => Array.from(primary().querySelectorAll('p')).find((el) => el.textContent.includes('source line only'));
    p2().querySelector('del.md-pending-del, ins.md-pending-ins')
      .dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await sleep(10);
    const ta = primary().querySelector('.md-pending-strip:not(.sent) textarea');
    ta.value = 'keep it to one line';
    ta.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    await sleep(5);
    p2().querySelector('del.md-pending-del, ins.md-pending-ins')
      .dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await sleep(10);
  }

  key({ key: 'Enter', metaKey: true });
  await sleep(30);
  check('send never writes the document (an edit is a comment)', writes.length === 0, writes.length);
  check('three edit threads sent', sentBatches.length === 1 && sentBatches[0].threads.length === 3, sentBatches[0] && sentBatches[0].threads.length);
  const bodies = (sentBatches[0] ? sentBatches[0].threads : []).map((t) => t.body || '');
  check('soft-wrapped edit reaches the agent, line boundary intact',
    bodies.some((b) => b.includes('for validating the comment') && b.includes('. Each')), bodies);
  check('heading edit keeps its marker in the envelope',
    bodies.some((b) => b.includes('# Heading')), bodies);
  check('single-line edit reaches the agent',
    bodies.some((b) => b.includes('source line only')), bodies);
  check('envelopes carry merged <del>/<ins>', bodies.some((b) => /\[Edit\]\n.*<del>.*<\/del><ins>.*<\/ins>.*\n\[\/Edit\]/s.test(b)), bodies);
  check('empty tags are omitted from envelopes', bodies.every((b) => !b.includes('<ins></ins>') && !b.includes('<del></del>')));
  check('batchKind is edits', sentBatches[0] && sentBatches[0].batchKind === 'edits');
  await sleep(20);
  check('sent paragraph decorates slate in place', !!primary().querySelector('p.md-sent-block'));
  check('sent heading decorates slate in place', !!primary().querySelector('h1.md-sent-block'));
  check('no pending presentation remains after send',
    primary().querySelectorAll('.md-pending-block, .md-pending-diff:not(.sent)').length === 0);
  check('the agent-change bar ages one level on send (turn clock)',
    !!changedP() && changedP().classList.contains('md-change-bar') && changedP().classList.contains('md-change-age-1'));

  // --- the sent edit seals its block: amber border, no chip, no in-place re-edit ---
  check('the sent edit seals its block', !!primary().querySelector('p.md-sealed') && !!primary().querySelector('h1.md-sealed'));
  check('the sealed block drops the awaiting-agent chip (the border is the signal)',
    !primary().textContent.includes('awaiting agent'));
  clickBlock('Second paragraph');
  await sleep(5);
  key({ key: 'Backspace' });
  await sleep(5);
  check('a sealed block refuses in-place editing (roll back to change)', !editing());
  key({ key: 'Escape' });
  await sleep(5);

  // --- a sealed block takes comments only: a selection on it is armed as a
  //     clicked block is, so every key typed comments and ⌫ says why ---
  {
    const sealed = Array.from(primary().querySelectorAll('p.md-sealed')).find((el) => el.textContent.includes('Second paragraph'));
    const selectIn = (word) => {
      const walker = document.createTreeWalker(sealed, 4, null);
      let n;
      while ((n = walker.nextNode()) && !n.data.includes(word));
      const range = document.createRange();
      range.setStart(n, n.data.indexOf(word));
      range.setEnd(n, n.data.indexOf(word) + word.length);
      dom.window.getSelection().removeAllRanges();
      dom.window.getSelection().addRange(range);
      primary().dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true }));
    };
    const hintText = () => (document.querySelector('.md-bar-hint.on') || { textContent: '' }).textContent;
    selectIn('paragraph');
    await sleep(10);
    check('a selection on a sealed block says type to comment', hintText() === 'type to comment', hintText());
    const before = toasts.length;
    key({ key: 'Backspace' });
    await sleep(5);
    check('⌫ there strikes nothing and says why', !editing() && toasts.slice(before).some((t) => /awaiting the agent/.test(t)), toasts.slice(before));
    key({ key: ',' });
    await sleep(10);
    const ta = document.querySelector('.md-comment-card textarea');
    check('punctuation there opens a comment', !!ta && ta.value === ',' && !editing(), ta && ta.value);
    check('whose card offers no To edit', !Array.from(document.querySelectorAll('.md-comment-card button')).some((b) => b.textContent.startsWith('To edit')));
    // Back out of the card and the selection, and no further: one Esc past
    // nothing open would roll the band up.
    for (let i = 0; i < 3 && (document.querySelector('.md-comment-card') || document.querySelector('.md-bar-hint.on')); i++) {
      key({ key: 'Escape' });
      await sleep(5);
    }
    dom.window.getSelection().removeAllRanges();
  }

  // --- the sealed edit's note is an annotation, not content: it rests as the
  //     same bordered waiting row a sent comment gets, never as a bare line ---
  {
    const rowFor = () => Array.from(primary().querySelectorAll('.md-thread-waiting-line'))
      .find((el) => el.textContent.includes('keep it to one line'));
    check('the sealed edit\'s note rests as the bordered waiting row', !!rowFor());
    check('no bare note line sits in the article flow',
      Array.from(primary().querySelectorAll('.md-pending-diff-note'))
        .every((el) => el.closest('.md-pending-diff')));
    rowFor().dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await sleep(10);
    const card = primary().querySelector('.md-thread-card.waiting');
    check('clicking the row reads the thread back, envelope skipped (the seal shows it)',
      !!card && card.textContent.includes('keep it to one line') && !card.textContent.includes('[Edit]'));
    card.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await sleep(10);
    check('clicking the card folds it back to the row',
      !!rowFor() && !primary().querySelector('.md-thread-card.waiting'));
  }

  // --- runbook preflight: a bad path cancels; a missing runbook puts the
  //     choice in the card (cancel keeps the edit, the clone path waits for
  //     the runbook, send anyway sends with the flag) ---
  {
    const writesBefore = writes.length;
    const sentBefore = sentBatches.length;
    const strip = () => dom.window.document.querySelector('.md-runbook-notice');
    const stripButton = (label) => Array.from(strip() ? strip().querySelectorAll('.cu-btn') : [])
      .find((b) => b.textContent === label);
    // Cancel: the edit stays pending, nothing sent (and never written). Use a
    // clean block — the earlier batch sealed "Second paragraph" (a sent edit is
    // no longer editable in place).
    preflightResult = { canceled: true };
    await renderedEdit('A closing paragraph', 'A closing paragraph, revised for preflight.');
    key({ key: 'Enter', metaKey: true });
    await sleep(20);
    check('preflight cancel writes nothing and sends nothing',
      writes.length === writesBefore && sentBatches.length === sentBefore);
    check('preflight cancel leaves the edit pending', !!primary().querySelector('p.md-pending-block'));

    // Missing: the strip appears with the three choices, under the edit that
    // was sent from the keyboard with no composer on screen; nothing is sent.
    const clonePrompt = 'Clone agent-threads into ai/agent-threads';
    preflightResult = { runbook: null, clonePrompt };
    key({ key: 'Enter', metaKey: true });
    await sleep(30);
    check('a missing runbook puts the choice in the page',
      !!stripButton('Ask the agent to clone it into ai/') && !!stripButton('Send anyway') && !!stripButton('Cancel'));
    check('under the pending edit', !!strip() && !!strip().previousElementSibling
      && strip().previousElementSibling.classList.contains('md-pending-block'));
    check('the strip names what is missing and links the setup step',
      !!strip() && strip().textContent.startsWith('agent-threads is not installed.')
        && strip().querySelector('a').textContent === 'setup');
    check("the clone button's tooltip is the prompt it sends",
      !!stripButton('Ask the agent to clone it into ai/') && stripButton('Ask the agent to clone it into ai/').title === clonePrompt);
    check('and nothing is sent yet', sentBatches.length === sentBefore);
    // Cancel on the strip: it goes and the edit stays pending.
    stripButton('Cancel').click();
    await sleep(10);
    check('cancel on the strip keeps the edit pending and sends nothing',
      !strip() && !!primary().querySelector('p.md-pending-block') && sentBatches.length === sentBefore);
    // The setup page takes the document's place, so the send is off as well.
    key({ key: 'Enter', metaKey: true });
    await sleep(30);
    strip().querySelector('a').click();
    await sleep(10);
    check('the setup link opens the page by its name, and calls the send off',
      helped.join() === 'setupComponents' && !strip() && !!primary().querySelector('p.md-pending-block') && sentBatches.length === sentBefore);

    // The clone path: the prompt goes out once, the strip waits, and the send
    // goes ahead on its own when the poll finds the runbook.
    const clonesBefore = cloneRequests;
    key({ key: 'Enter', metaKey: true });
    await sleep(30);
    stripButton('Ask the agent to clone it into ai/').click();
    await sleep(20);
    check('the clone button asks the terminal for the clone once', cloneRequests === clonesBefore + 1, cloneRequests - clonesBefore);
    check('and the strip waits, with send anyway and cancel',
      !!strip() && /^Waiting for the agent to clone it\./.test(strip().textContent)
        && !!stripButton('Send anyway') && !!stripButton('Cancel') && !stripButton('Ask the agent to clone it into ai/'));
    check('with nothing sent while it waits', sentBatches.length === sentBefore);
    preflightResult = { runbook: '/fake/agent-threads/md/user-intent.md' };
    await sleep(1300); // past the strip's one-second poll
    check('when the runbook appears the send goes ahead on its own', sentBatches.length === sentBefore + 1, sentBatches.length - sentBefore);
    check('without the allow-missing flag', lastAllowMissingRunbook === false, lastAllowMissingRunbook);
    check('the strip is gone', !strip());
    check('and nothing was written', writes.length === writesBefore);

    // Send anyway: a fresh pending edit sends, flagged allow-missing-runbook.
    preflightResult = { runbook: null };
    await renderedEdit('A last paragraph', 'A last paragraph, revised for send anyway.');
    key({ key: 'Enter', metaKey: true });
    await sleep(30);
    stripButton('Send anyway').click();
    await sleep(30);
    check('send anyway sends the batch', sentBatches.length === sentBefore + 2, sentBatches.length - sentBefore);
    check('flagged allow-missing-runbook', lastAllowMissingRunbook === true, lastAllowMissingRunbook);
    check('and still writes nothing', writes.length === writesBefore);
  }

  // --- Line breaks in prose: a first-key Enter starts the edit with a break
  //     atom at the caret; Shift+Enter breaks while editing; plain Enter
  //     still sends (like a comment and like ⌘↩). ---
  {
    preflightResult = { runbook: '/fake/agent-threads/md/user-intent.md' };
    const sentBefore = sentBatches.length;
    const fcBefore = focusTerminalCalls;
    const opened = openAtEnd('A spare paragraph');
    await sleep(5);
    // Enter at the fresh gap caret breaks the line there instead of sending.
    opened.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }));
    await sleep(10);
    const el = editing();
    check('a click after the last word opens the editor', !!el);
    check('Enter at the fresh gap does not send', sentBatches.length === sentBefore, sentBatches.length - sentBefore);
    const atom = el && el.querySelector('ins.md-pending-break');
    check('Enter at the fresh gap inserts a break atom carrying a real newline', !!atom && atom.textContent === '\n');
    // Shift+Enter breaks again mid-edit — prose included, no longer code-only.
    el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: 'Enter', shiftKey: true }));
    await sleep(10);
    check('shift+enter breaks the line while editing', el.querySelectorAll('ins.md-pending-break').length === 2);
    check('shift+enter does not send', sentBatches.length === sentBefore, sentBatches.length - sentBefore);
    // Plain Enter: commits and sends, exactly like Cmd+Enter; the envelope
    // hands the agent the break inside <ins> (the agent decides what the new
    // line becomes in source).
    el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
    await sleep(30);
    check('enter sends the edit', sentBatches.length === sentBefore + 1, sentBatches.length - sentBefore);
    check('enter seals the sent block', !!primary().querySelector('p.md-sealed') && !editing());
    check('enter hands the keyboard back to the terminal', focusTerminalCalls > fcBefore);
    const breakBodies = (sentBatches[sentBatches.length - 1].threads || []).map((t) => t.body || '');
    check('the envelope carries the break inside <ins>',
      breakBodies.some((b) => /<ins>[^<]*\n[^<]*<\/ins>/.test(b)), breakBodies);
  }

  // --- an HTML image run is a black box: comments route by the image anchor
  //     (its whitespace spacers are not anchorable text), edits refuse ---
  {
    preflightResult = { runbook: '/fake/agent-threads/md/user-intent.md' };
    const sentBefore = sentBatches.length;
    const imgBlock = Array.from(primary().querySelectorAll('[data-md-anchor-id]'))
      .find((b) => b.querySelector && b.querySelector('img[data-md-src="assets/a.jpg"]'));
    check('the HTML img run renders as images, no literal tag text',
      !!imgBlock && imgBlock.querySelectorAll('img[data-md-src]').length === 2
        && !imgBlock.textContent.includes('<img'));
    imgBlock.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await sleep(5);
    key({ key: 'Enter' }); // entry Enter would open the editor on a prose block
    await sleep(10);
    check('an image-only block refuses the in-place editor', !editing());
    key({ key: 'w' }); // a letter still comments
    await sleep(10);
    const imgComposer = document.querySelector('.md-comment-card textarea, textarea.cu-ta');
    check('a letter on the image block still opens the comment composer', !!imgComposer);
    if (imgComposer) {
      imgComposer.value = 'swap the middle shot';
      imgComposer.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
      await sleep(30);
      const sent = sentBatches.length > sentBefore
        ? sentBatches[sentBatches.length - 1].threads : [];
      const anchor = sent.length ? sent[sent.length - 1].anchor : null;
      check('the comment anchors by the image, not by whitespace',
        !!anchor && anchor.src === 'assets/a.jpg' && !!anchor.wholeBlock, anchor);
    }
    // The guard reads rendered text, not authoring form: a markdown-syntax
    // image block refuses the editor the same way.
    const mdImgBlock = Array.from(primary().querySelectorAll('[data-md-anchor-id]'))
      .find((b) => b.querySelector && b.querySelector('img[data-md-src="assets/c.jpg"]'));
    mdImgBlock.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await sleep(5);
    key({ key: 'Enter' });
    await sleep(10);
    check('a markdown image block refuses the in-place editor the same way', !editing());
    key({ key: 'Escape' });
    await sleep(5);
  }

  // --- To edit: a comment card converts to an edit, its text typing over
  // the entry point (the select-then-type muscle-memory miss). The chord is
  // Cmd/Ctrl+E inside the composer; the modifier follows the platform the
  // shared composer sniffs (Node's own navigator here, not jsdom's).
  {
    const selectWord = (blockText, word) => {
      const target = Array.from(primary().querySelectorAll('p'))
        .find((el) => el.textContent.includes(blockText));
      const node = Array.from(target.childNodes).find((n) => n.nodeType === 3 && n.textContent.includes(word));
      const at = node.textContent.indexOf(word);
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + word.length);
      const sel = dom.window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      primary().dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true }));
      return target;
    };
    // The card's textarea only: the edit strip's note composer is a .cu-ta too.
    const composerEl = () => document.querySelector('.md-comment-card textarea');
    const chordMod = (typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(String(navigator.platform || '')))
      ? { metaKey: true } : { ctrlKey: true };
    const editInsteadBtn = () => Array.from(document.querySelectorAll('.md-comment-card button'))
      .find((b) => b.textContent.startsWith('To edit'));
    const switchKey = (ta) => ta.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
      bubbles: true, cancelable: true, key: 'e', ...chordMod,
    }));

    // 1. selection + letters → switch: the letters type over the selection.
    selectWord('This line has', 'markup');
    await sleep(10);
    key({ key: 'c' });
    await sleep(10);
    let ta = composerEl();
    check('a fresh comment card offers To edit with its chord',
      !!ta && !!editInsteadBtn() && /Ctrl\+E|⌘E/.test(editInsteadBtn().textContent), editInsteadBtn() && editInsteadBtn().textContent);
    ta.value = 'ca'; // the second keystroke landed in the card too
    // Chromium collapses the document selection into the focused textarea;
    // the switch must work from the armed record alone.
    dom.window.getSelection().removeAllRanges();
    switchKey(ta);
    await sleep(10);
    let el = editing();
    check('Cmd/Ctrl+E closes the card and opens the block editor', !composerEl() && !!el);
    check('the selection is struck and the card text inserted over it',
      !!el && el.querySelector('del.md-pending-del') && el.querySelector('del.md-pending-del').textContent === 'markup'
        && el.querySelector('ins.md-pending-ins') && el.querySelector('ins.md-pending-ins').textContent === ' ca',
      el && el.innerHTML);
    key({ key: 'Escape' });
    await sleep(10);
    check('Esc reverts the converted edit', !editing() && !primary().querySelector('del.md-pending-del'));

    // 2. block click + letter: a comment on the whole block, which has no spot
    //    to edit at, so no To edit.
    clickBlock('This line has');
    await sleep(5);
    key({ key: 'K' });
    await sleep(10);
    ta = composerEl();
    check('a block-comment card offers no To edit', !!ta && !editInsteadBtn());
    ta.value = '';
    key({ key: 'Escape' });
    await sleep(10);

    // 3. emptied card + selection → the bare switch: selection back live in
    //    the editor, no marks yet.
    const selTarget = selectWord('This line has', 'markup');
    await sleep(10);
    key({ key: 'c' });
    await sleep(10);
    ta = composerEl();
    ta.value = '';
    dom.window.getSelection().removeAllRanges();
    switchKey(ta);
    await sleep(10);
    el = editing();
    const live = dom.window.getSelection();
    check('an empty card switches with the selection re-armed live in the editor',
      !!el && el === selTarget && !el.querySelector('del, ins')
        && live.rangeCount === 1 && !live.getRangeAt(0).collapsed && live.toString() === 'markup',
      el && [el.innerHTML, live.toString()]);
    key({ key: 'Escape' });
    await sleep(10);

    // 4. a reopened queued comment is a comment: no switch offered. (The
    //    comment sits on a sealed block — comments still route there — and the
    //    click-away lands on the one block the editor still edits.)
    clickBlock('A closing paragraph');
    await sleep(5);
    key({ key: 'q' });
    await sleep(10);
    composerEl().value = 'queued aside';
    clickBlock('This line has'); // click away queues it
    await sleep(10);
    const qMark = primary().querySelector('.md-queued-comment-mark');
    qMark.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await sleep(10);
    check('a reopened queued comment offers no To edit', !!composerEl() && !editInsteadBtn());
    composerEl().value = ''; // emptying a reopened draft deletes it on click-away
    clickBlock('This line has');
    await sleep(10);
    key({ key: 'Escape' });
    await sleep(10);
    check('queued-comment cleanup left no mark', !primary().querySelector('.md-queued-comment-mark'));

    // 5. a block the editor refuses keeps the card and its text.
    const imgBlock = Array.from(primary().querySelectorAll('[data-md-anchor-id]'))
      .find((b) => b.querySelector && b.querySelector('img[data-md-src="assets/c.jpg"]'));
    imgBlock.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await sleep(5);
    key({ key: 'x' });
    await sleep(10);
    ta = composerEl();
    switchKey(ta);
    await sleep(10);
    check('an image block refuses the switch and keeps the card', !editing() && composerEl() === ta && ta.value === 'x');
    key({ key: 'Escape' });
    await sleep(10);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0); // the viewer's poll interval would keep node alive
}

run().catch((e) => { console.error(e); process.exit(1); });
