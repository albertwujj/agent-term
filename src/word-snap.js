// A selection covers whole words, everywhere: in prose, in code, in terminal
// output. What the user marks is an intent for the agent, so part of a word
// is never what they mean (and copying part of one is a rare need): an end
// that falls inside a word grows to the word's edge. In prose the spaces at
// either end fall away too; code and terminal output keep them (`trim:
// false`), since a line's indentation is part of what a copy pastes. Offsets
// are UTF-16, matching DOM Range and the viewers' text-offset helpers.
// Unicode word segmentation finds the words, CJK included.
//
// Electron-free: the md viewer uses the offset form; the review preload
// bundles the DOM form; the terminal maps its cells to the offset form
// (terminal-word-snap.js). An edit strikes and restores the page's words and
// punctuation marks whole (pageUnits, edit-marks.js), while text you typed
// is ordinary text, a letter at a time.

let segmenter;

// The word with `offset` strictly inside it (an offset at a word's edge is
// already a word boundary), or null.
function wordAround(text, offset) {
  segmenter ||= new Intl.Segmenter(undefined, { granularity: 'word' });
  for (const part of segmenter.segment(text)) {
    const end = part.index + part.segment.length;
    if (part.index >= offset) break;
    if (part.isWordLike && offset < end) return { start: part.index, end };
  }
  return null;
}

function snapStart(text, offset, { trim = true } = {}) {
  const word = wordAround(text, offset);
  let at = word ? word.start : offset;
  while (trim && at < text.length && /\s/.test(text[at])) at++;
  return at;
}

function snapEnd(text, offset, { trim = true } = {}) {
  const word = wordAround(text, offset);
  let at = word ? word.end : offset;
  while (trim && at > 0 && /\s/.test(text[at - 1])) at--;
  return at;
}

// How far a selection grows, given as its text and that on either side of it on its
// line: { head, tail }, the characters it takes of each. For a page that is not ours
// (chrome-panel/page-text.js), where the text around is read past what is not shown.
function wordEdges(before, text, after) {
  const keep = { trim: false };
  return {
    head: before.length - snapStart(before + text, before.length, keep),
    tail: snapEnd(text + after, text.length, keep) - text.length,
  };
}

// The DOM form: a range snapped within the blocks its ends sit in (blockOf
// maps a node to its block element). An end in a node `exact` accepts (your
// own text in an edit) stays where it is; one in a node `keepSpaces` accepts
// (code) grows to whole words but keeps the spaces at its end. Null when the
// snap leaves nothing (a selection of only spaces) or an end has no block.
function snapRangeToWords(range, blockOf, { exact = () => false, keepSpaces = () => false } = {}) {
  const startBlock = blockOf(range.startContainer);
  const endBlock = blockOf(range.endContainer);
  if (!startBlock || !endBlock) return null;
  const flatOffset = (block, node, offset) => {
    const before = document.createRange();
    before.selectNodeContents(block);
    before.setEnd(node, offset);
    return before.toString().length;
  };
  const startAt = flatOffset(startBlock, range.startContainer, range.startOffset);
  const endAt = flatOffset(endBlock, range.endContainer, range.endOffset);
  const start = exact(range.startContainer) ? startAt
    : snapStart(startBlock.textContent, startAt, { trim: !keepSpaces(range.startContainer) });
  const end = exact(range.endContainer) ? endAt
    : snapEnd(endBlock.textContent, endAt, { trim: !keepSpaces(range.endContainer) });
  if (startBlock === endBlock && end <= start) return null;
  const pointAt = (block, offset, isEnd) => {
    const SHOW_TEXT = (window.NodeFilter && window.NodeFilter.SHOW_TEXT) || 4;
    const walker = document.createTreeWalker(block, SHOW_TEXT, null);
    let left = offset; let node; let last = null;
    while ((node = walker.nextNode())) {
      if (left < node.data.length || (isEnd && left === node.data.length)) return [node, left];
      left -= node.data.length;
      last = node;
    }
    return last ? [last, last.data.length] : [block, 0];
  };
  const snapped = document.createRange();
  snapped.setStart(...pointAt(startBlock, start, false));
  snapped.setEnd(...pointAt(endBlock, end, true));
  return snapped;
}

// The words of a text with the punctuation touching them: Unicode word
// boundaries, as a selection snaps to (`book/books` is two words, `don't`
// and `3.14` one), punctuation between two words going with the one before
// (`book/`, `books`) and punctuation that opens a run with the one after
// (`(maybe)`). The unit of undo steps (startsNewWord) and of the spacing a
// new word gets (newWordSpacing). Returns [{ start, end }] in order.
function wordSpans(text) {
  const spans = [];
  segmenter ||= new Intl.Segmenter(undefined, { granularity: 'word' });
  for (const run of String(text || '').matchAll(/\S+/g)) {
    const start = run.index;
    let open = null; // the span being built
    let lead = null; // punctuation waiting for the word after it
    for (const part of segmenter.segment(run[0])) {
      const s = start + part.index;
      const e = s + part.segment.length;
      if (part.isWordLike) {
        if (open) spans.push(open);
        open = { start: lead != null ? lead : s, end: e };
        lead = null;
      } else if (open) {
        open.end = e;
      } else if (lead == null) {
        lead = s;
      }
    }
    if (open) spans.push(open);
    else if (lead != null) spans.push({ start: lead, end: start + run[0].length });
  }
  return spans;
}

// The page's units, as an edit strikes and restores them: each word
// (Unicode word boundaries, so `don't`, `3.14` and `node.js` stay whole) and
// each run of punctuation between them (`(`, `maybe`, `)`; `waits`, `.`;
// `book`, `/`, `books`). Returns [{ start, end, word }] in order, `word`
// false for a punctuation run.
function pageUnits(text) {
  const units = [];
  segmenter ||= new Intl.Segmenter(undefined, { granularity: 'word' });
  for (const run of String(text || '').matchAll(/\S+/g)) {
    let punct = null; // the punctuation run being built
    for (const part of segmenter.segment(run[0])) {
      const s = run.index + part.index;
      const e = s + part.segment.length;
      if (part.isWordLike) {
        if (punct) { units.push(punct); punct = null; }
        units.push({ start: s, end: e, word: true });
      } else if (punct) {
        punct.end = e;
      } else {
        punct = { start: s, end: e, word: false };
      }
    }
    if (punct) units.push(punct);
  }
  return units;
}

// The spaces text typed at a resting caret (between words) needs to stand as
// a word of its own: one before it right after a word, one after it right
// before a word. A word ends before the caret unless that is a space, the
// start, or an opening bracket or quote; one starts after it on a letter or
// digit, or an opening bracket or quote leading into one. Null when the text
// goes in as typed: it starts with a space, it is closing punctuation right
// after a word (`foo,`), or the caret is between two words with no space
// between them (`book/|books`), where you type what joins them. The edit's
// insertAtGap (edit-marks.js) uses it.
const OPENERS = /[(\[{“‘«]/;
const QUOTES = /["']/;
const CLOSERS = /^[,.;:!?)\]]/;

// Whether `ch` opens a bracket or a quotation: what follows it belongs with
// it, so no word goes between it and the word before.
function isOpener(ch) {
  return OPENERS.test(ch || '');
}

// Whether a word starts at `k`: on a letter or digit, or on an opening
// bracket or quote leading into one.
function wordStartsAt(value, k) {
  const at = (i) => value[i] || '';
  return /[\p{L}\p{N}]/u.test(at(k))
    || ((OPENERS.test(at(k)) || QUOTES.test(at(k))) && /[\p{L}\p{N}]/u.test(at(k + 1)));
}

function newWordSpacing(text, caret, value) {
  if (!text || /^\s/.test(text)) return null;
  const at = (k) => value[k] || '';
  const before = at(caret - 1);
  const afterWord = /\S/.test(before) && !OPENERS.test(before)
    && !(QUOTES.test(before) && !/\S/.test(at(caret - 2)));
  if (afterWord && CLOSERS.test(text)) return null;
  const after = at(caret);
  if (/\S/.test(before) && /\S/.test(after)) {
    const words = wordSpans(value);
    if (words.some((w) => w.end === caret) && words.some((w) => w.start === caret)) return null;
  }
  return { lead: afterWord ? ' ' : '', trail: wordStartsAt(value, caret) ? ' ' : '' };
}

// The span ⌫ (backward) or Delete takes for a page `unit` (pageUnits) from a
// caret: the unit, and the spaces between it and the caret, unless taking
// them would join the text either side (Delete at `the |(maybe)` leaves
// `the maybe)`). Used by the edit's erase (edit-marks.js).
function wordEraseSpan(text, unit, caret, backward) {
  const from = backward ? unit.start : Math.min(caret, unit.start);
  const to = backward ? Math.max(caret, unit.end) : unit.end;
  const joins = /\S/.test(text[from - 1] || '') && /\S/.test(text[to] || '') && /\s/.test(text.slice(from, to));
  return joins ? { from: unit.start, to: unit.end } : { from, to };
}

// Undo and redo step a word at a time, for typing and for erasing your own
// text alike: a change that goes on from where the last one left the caret
// joins its step unless it starts another word. `run` is the text typed (or
// erased) in the step so far and `text` the change, which comes after it, or
// before it for ⌫ (`before`). Spaces typed ahead of a word ride with it.
// Shared by the edit (markdown-viewer.js, review-commit-edit.js) and the
// comment box (comment-undo.js).
function startsNewWord(run, text, before = false) {
  const was = wordSpans(run || '').length;
  if (!was || !text) return false;
  return wordSpans(before ? text + run : run + text).length > was;
}

// Held, ⌫ strikes or restores a page word, and ⌘Z undoes a step, every
// HOLD_WORD_MS: key repeat at letter speed would run past where you meant
// to stop.
const HOLD_WORD_MS = 150;

module.exports = { snapStart, snapEnd, wordEdges, snapRangeToWords, wordSpans, pageUnits, isOpener, wordStartsAt, newWordSpacing, wordEraseSpan, startsNewWord, HOLD_WORD_MS };
