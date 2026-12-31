// What is picked out in a web page, and the text around it, read from beside the
// page's own scripts (page.js).
//
// A page can be built of shadow trees, open or closed, that a selection reaches
// into and the page's own tree does not show: Gerrit's have hundreds. So what is
// picked out is looked for in all of them, and the text around it is read in the
// order the reader sees, each tree in its place.

import { wordEdges } from '../word-snap';

const AROUND = 260; // characters, on either side: a message has no more of a line (terminal-annotations.js)
const MOST_LOOKED = 3000; // elements, in looking for as much
const NO_TEXT = new Set(['script', 'style', 'noscript', 'template', 'svg', 'textarea', 'select', 'button']);
const LINE = /^(?:text|search|url|tel|email)$/; // the inputs that say what is picked out in them

// Chrome refuses to look into an icon's elements.
export const treeIn = (element) => (element instanceof HTMLElement ? chrome.dom.openOrClosedShadowRoot(element) : null);

function* treesIn(root) {
  for (const element of root.querySelectorAll('*')) {
    const tree = treeIn(element);
    if (tree) { yield tree; yield* treesIn(tree); }
  }
}

export function focused() {
  let element = document.activeElement;
  for (let tree = element && treeIn(element); tree && tree.activeElement; tree = treeIn(element)) element = tree.activeElement;
  return element;
}

// ---- the text around ----

const childrenOf = (element) => {
  const given = element.localName === 'slot' ? element.assignedNodes() : [];
  return [...(given.length ? given : (treeIn(element) || element).childNodes)];
};
function parentOf(node) {
  const parent = node.parentNode;
  if (parent instanceof ShadowRoot) return parent.host;
  if (!(parent instanceof Element)) return null;
  const tree = treeIn(parent);
  return tree ? [...tree.querySelectorAll('slot')].find((slot) => slot.assignedNodes().includes(node)) || null : parent;
}

const gapOf = (display) => (/^(?:inline|contents|ruby|none)/.test(display) ? '' : display === 'table-cell' ? ' ' : '\n');
// Laid out as what it is shown in, which for text given to a slot is the slot.
// What cannot be picked out, as a line's number, is not text of the page's: a
// page can turn that off for a block and on again for the text in it.
const textOf = (node, shownIn, from, to) => {
  if (!shownIn) return '';
  const { whiteSpace, userSelect } = getComputedStyle(shownIn);
  if (userSelect === 'none') return '';
  const text = node.data.slice(from, to).replace(/\u00a0/g, ' ');
  return /^(?:pre|break)/.test(whiteSpace) ? text : text.replace(/\s+/g, ' ');
};

// The rest of the line that a place in the page is on, from there on or back.
function textFrom(node, offset, onward) {
  let text = '';
  let looked = 0;
  const add = (piece) => { text = onward ? text + piece : piece + text; };
  const enough = () => text.includes('\n') || text.length > AROUND || looked > MOST_LOOKED;
  const inOrder = (nodes) => (onward ? nodes : nodes.reverse());
  function read(one, shownIn) {
    if (one.nodeType === Node.TEXT_NODE) { add(textOf(one, shownIn)); return; }
    if (!(one instanceof Element) || NO_TEXT.has(one.localName)) return;
    looked += 1;
    if (one.localName === 'br') { add('\n'); return; }
    const { display, visibility } = getComputedStyle(one);
    if (display === 'none' || visibility === 'hidden') return;
    add(gapOf(display));
    readAll(childrenOf(one), one);
    add(gapOf(display));
  }
  function readAll(nodes, shownIn) {
    for (const one of inOrder(nodes)) { if (enough()) return; read(one, shownIn); }
  }

  let here = node;
  if (node.nodeType === Node.TEXT_NODE) add(onward ? textOf(node, parentOf(node), offset) : textOf(node, parentOf(node), 0, offset));
  else {
    const nodes = [...node.childNodes];
    if (node instanceof ShadowRoot) here = node.host;
    readAll(onward ? nodes.slice(offset) : nodes.slice(0, offset), here);
  }
  while (!enough()) {
    const parent = parentOf(here);
    if (!parent) break;
    const nodes = childrenOf(parent);
    const at = nodes.indexOf(here);
    readAll(onward ? nodes.slice(at + 1) : nodes.slice(0, Math.max(at, 0)), parent);
    add(gapOf(getComputedStyle(parent).display));
    here = parent;
  }
  return lineOf(text, onward);
}
const lineOf = (text, onward) => (onward ? text.split('\n')[0].slice(0, AROUND) : text.split('\n').pop().slice(-AROUND));

// ---- what is picked out ----

// { text, ranges, box(), around() }: the ranges to mark, none in a box of the
// page; the box, in the window, of its end; and { before, after }. null: nothing.
export function picked() {
  const field = focused();
  if (field && (field.localName === 'textarea' || (field.localName === 'input' && LINE.test(field.type)))) {
    const { value, selectionStart: start, selectionEnd: end } = field;
    const text = value.slice(start, end);
    if (!text.trim()) return null;
    return {
      text, ranges: [], owner: field,
      box: () => field.getBoundingClientRect(),
      around: () => ({ before: lineOf(value.slice(0, start), false), after: lineOf(value.slice(end), true) }),
    };
  }
  const selection = getSelection();
  const text = selection.toString();
  if (!text.trim()) return null;
  const [at] = selection.getComposedRanges({ shadowRoots: [...treesIn(document)] });
  if (!at) return null;
  const ranges = rangesOf(at);
  return {
    text, ranges, owner: at.endContainer,
    box: () => { const boxes = ranges[ranges.length - 1].getClientRects(); return boxes.length ? boxes[boxes.length - 1] : null; },
    around: () => ({ before: textFrom(at.startContainer, at.startOffset, false), after: textFrom(at.endContainer, at.endOffset, true) }),
  };
}
// Whole words, as in the terminal (terminal-word-snap.js): what is picked out with the
// rest of the word at either end, to comment on.
export function wholeWords({ text, ranges, around }) {
  const { before, after } = around();
  const { head, tail } = wordEdges(before, text, after);
  const [start, end] = [before.slice(before.length - head), after.slice(0, tail)];
  const grown = ranges.map((range) => range.cloneRange());
  if (grown.length) {
    const [first, last] = [grown[0], grown[grown.length - 1]];
    first.setStart(...past(start, first.startContainer, first.startOffset, false));
    last.setEnd(...past(end, last.endContainer, last.endOffset, true));
  }
  return { selectedText: start + text + end, ranges: grown, before: before.slice(0, before.length - head), after: after.slice(tail) };
}
// The place past those letters, on from another or back. A word can go on in the next
// element; where that has something else, as a line's number, it is left there.
function past(letters, node, offset, onward) {
  let place = [node, offset];
  if (node.nodeType !== Node.TEXT_NODE) return place;
  const walk = document.createTreeWalker(node.getRootNode(), NodeFilter.SHOW_TEXT);
  walk.currentNode = node;
  let [from, left] = [offset, letters];
  for (let one = node; one && left; one = onward ? walk.nextNode() : walk.previousNode()) {
    if (one !== node) from = onward ? 0 : one.length;
    const count = Math.min(left.length, onward ? one.length - from : from);
    const to = onward ? from + count : from - count;
    const here = one.data.slice(Math.min(from, to), Math.max(from, to));
    if (here !== (onward ? left.slice(0, count) : left.slice(left.length - count))) break;
    left = onward ? left.slice(count) : left.slice(0, left.length - count);
    if (count) place = [one, to];
  }
  return place;
}
// What a drag picked out in the page grows to whole words, and so what a copy takes. Not
// in text that is being edited, where a part of a word is what is to be changed.
export function growToWords() {
  const now = picked();
  if (!now || !now.ranges.length || (now.owner.parentElement || now.owner).isContentEditable) return;
  const { selectedText, ranges } = wholeWords(now);
  if (selectedText === now.text) return;
  const [first, last] = [ranges[0], ranges[ranges.length - 1]];
  const ends = [[first.startContainer, first.startOffset], [last.endContainer, last.endOffset]];
  const selection = getSelection();
  if (selection.direction === 'backward') ends.reverse();
  selection.setBaseAndExtent(...ends[0], ...ends[1]);
}
// A range is in one tree. What goes from one into another is marked in those two.
function rangesOf({ startContainer, startOffset, endContainer, endOffset }) {
  const make = (set) => { const range = document.createRange(); set(range); return range; };
  const [first, last] = [startContainer.getRootNode(), endContainer.getRootNode()];
  if (first === last) return [make((range) => { range.setStart(startContainer, startOffset); range.setEnd(endContainer, endOffset); })];
  return [
    make((range) => { range.selectNodeContents(first); range.setStart(startContainer, startOffset); }),
    make((range) => { range.selectNodeContents(last); range.setEnd(endContainer, endOffset); }),
  ];
}

// The dialog it is in, if the rest of the page is shut off while that is open.
export function dialogOf(node) {
  for (let one = node; one; one = one.parentNode || one.host) {
    if (one.localName === 'dialog' && one.matches(':modal')) return one;
  }
  return null;
}
