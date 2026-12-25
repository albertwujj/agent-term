// What is picked out in a web page, and the text around it, read from beside the
// page's own scripts (page.js).
//
// A page can be built of shadow trees, open or closed, that a selection reaches
// into and the page's own tree does not show: Gerrit's have hundreds. So what is
// picked out is looked for in all of them, and the text around it is read in the
// order the reader sees, each tree in its place.

const AROUND = 400; // characters, on either side
const MOST_LOOKED = 3000; // elements, in looking for as much
const NO_TEXT = new Set(['script', 'style', 'noscript', 'template', 'svg', 'textarea', 'select', 'button']);
const LINE = /^(?:text|search|url|tel|email)$/; // the inputs that say what is picked out in them

// Chrome refuses to look into an icon's elements.
const treeIn = (element) => (element instanceof HTMLElement ? chrome.dom.openOrClosedShadowRoot(element) : null);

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

// The text from a place in the page on, or back from it.
function textFrom(node, offset, onward) {
  let text = '';
  let looked = 0;
  const add = (piece) => { text = onward ? text + piece : piece + text; };
  const enough = () => text.length > AROUND * 1.5 || looked > MOST_LOOKED;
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
  return trimmed(text.replace(/[ \t]*\n\s*\n/g, '\n').replace(/\n (?=\S)/g, '\n'), onward, enough());
}

// No more than there is to be, from the start of a line or a word. There may be
// more that was not read.
function trimmed(text, onward, more = false) {
  if (onward) {
    const all = text.trimEnd();
    if (!more && all.length <= AROUND) return all;
    const cut = all.slice(0, AROUND);
    const end = cut.lastIndexOf('\n') > AROUND / 2 ? cut.lastIndexOf('\n') : Math.max(cut.lastIndexOf(' '), AROUND / 2);
    return `${cut.slice(0, end).trimEnd()}\n...`;
  }
  const all = text.trimStart();
  if (!more && all.length <= AROUND) return all;
  const cut = all.slice(-AROUND);
  const line = cut.indexOf('\n');
  const start = line !== -1 && line < AROUND / 2 ? line + 1 : Math.min(cut.indexOf(' ') + 1 || AROUND / 2, AROUND / 2);
  return `...\n${cut.slice(start)}`;
}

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
      around: () => ({ before: trimmed(value.slice(0, start), false), after: trimmed(value.slice(end), true) }),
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
