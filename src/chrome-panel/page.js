// In a web page beside the panel, put there by it (page-comments.js): a button by
// what is picked out, and the box a comment on it is written in.
//
// Both are over the page in a closed tree of their own, and the box is a page of
// the extension (box.html): the site does not see what is written, and its own
// keys do nothing with it. All of it is gone when the panel's connection is.
//
// What a comment is on stays marked while it waits. The panel says which do. And that the
// user is at the page is told, now and then: it is use of the session (auto-hide.md).

import { dialogOf, focused, growToWords, picked, wholeWords } from './page-text';

const SETTLED_MS = 120; // a selection still changing
const USED_MS = 60_000; // told once in
const MARK = 'agent-term-comment';
const MARGIN = 14;
const MAC = /Mac/.test(navigator.platform);
const STYLE = `
  button { all: unset; box-sizing: border-box; display: block; padding: 4px 9px; border: 1px solid rgba(138, 180, 248, 0.5); border-radius: 5px;
    background: #202124; color: #e8eaed; box-shadow: 0 4px 14px rgba(0, 0, 0, 0.3); cursor: pointer; white-space: nowrap;
    font: 12px/1.3 system-ui, -apple-system, "Segoe UI", sans-serif; }
  button:hover { background: #303236; }
  small { margin-left: 7px; font-size: 11px; color: #9aa0a6; }
  #box { box-sizing: border-box; width: min(420px, calc(100vw - ${2 * MARGIN}px)); padding: 10px; border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 7px; background: #202124; box-shadow: 0 12px 32px rgba(0, 0, 0, 0.44); }
  #grip { height: 12px; margin: -4px -4px 6px; display: flex; align-items: center; justify-content: center; cursor: move; touch-action: none; }
  #grip::before { content: ''; width: 26px; height: 3px; border-radius: 2px; background: rgba(255, 255, 255, 0.22); }
  #grip:hover::before { background: rgba(255, 255, 255, 0.42); }
  iframe { display: block; width: calc(100% + 6px); height: 100px; margin: -3px; border: 0; }
  .light button { background: #ffffff; color: #1f2328; border-color: rgba(9, 105, 218, 0.5); box-shadow: 0 4px 14px rgba(15, 23, 42, 0.18); }
  .light button:hover { background: #eef1f4; }
  .light small { color: #59636e; }
  .light #box { background: #ffffff; border-color: rgba(15, 23, 42, 0.18); box-shadow: 0 12px 32px rgba(15, 23, 42, 0.24); }
  .light #grip::before { background: rgba(15, 23, 42, 0.22); }
  .light #grip:hover::before { background: rgba(15, 23, 42, 0.42); }
`;

// By the comment's key, where it is on, for as long as the page is. The one put
// here before this, when the terminal was here last, ends and hands them on.
const passages = globalThis.agentTermPage ? globalThis.agentTermPage() : new Map();
let port = null; // to the panel
let dark = true; // as it is (theme.js)

const sheetOf = (text) => { const sheet = new CSSStyleSheet(); sheet.replaceSync(text); return sheet; };
const markStyle = sheetOf(`::highlight(${MARK}) { background-color: rgba(250, 204, 21, 0.4); }`);

// An element over the page, or over the dialog that shuts the rest of it off.
function over(owner, content) {
  const host = document.createElement('div');
  host.popover = 'manual';
  host.style.cssText = 'all: initial !important; position: fixed !important; inset: auto !important; margin: 0 !important;';
  const tree = host.attachShadow({ mode: 'closed' });
  tree.adoptedStyleSheets = [sheetOf(STYLE)];
  const inside = document.createElement('div');
  const look = () => { inside.className = dark ? '' : 'light'; };
  look();
  inside.append(content);
  tree.append(inside);
  for (const type of ['mousedown', 'mouseup', 'click', 'dblclick', 'pointerdown', 'pointerup']) tree.addEventListener(type, (event) => event.stopPropagation());
  (dialogOf(owner) || document.documentElement).append(host);
  host.showPopover();
  return {
    host,
    look,
    // Under the passage's end, or over it where the window ends before that.
    put(at, { gap, from }) {
      const { width, height } = host.getBoundingClientRect();
      const most = { x: innerWidth - width - MARGIN, y: innerHeight - height - MARGIN };
      const below = at.bottom + gap;
      const y = below <= most.y ? below : at.top - gap - height;
      this.move(Math.min(from(at, width), most.x), Math.min(y, most.y));
    },
    move(x, y) {
      host.style.setProperty('left', `${Math.max(4, x)}px`, 'important');
      host.style.setProperty('top', `${Math.max(4, y)}px`, 'important');
    },
    remove: () => host.remove(),
  };
}
const inView = (box) => box && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth;

let asked = null; // the panel was asked for a box: { key, pick }
let box = null; // the one that is open: { key, frame, layer, at, moved, from }

// ---- the button ----

let pick = null; // what is picked out, with the button by it
let button = null;
let pressing = false; // the pointer is down: a drag may be going on
let closed = ''; // the text whose button was closed or used, until something else is picked out
let settling = 0;

function hideButton() {
  if (button) button.remove();
  button = null;
  pick = null;
}
function putButton() {
  const box = pick.box();
  if (inView(box)) button.put(box, { gap: 6, from: ({ right }, width) => right - width / 2 });
  else hideButton();
}
function showButton() {
  if (!port || pressing || asked || box) return;
  const now = picked();
  if (!now) closed = '';
  if (button && now && now.text === pick.text) { pick = now; putButton(); return; }
  hideButton();
  if (!now || now.text === closed || !inView(now.box())) return;
  pick = now;
  const press = document.createElement('button');
  const key = document.createElement('small');
  key.textContent = MAC ? '⌥⌘M' : 'Ctrl+Alt+M';
  press.append('Comment to agent', key);
  press.title = 'Goes to the agent in the AgentTerm panel, not to this site';
  press.addEventListener('mousedown', (event) => event.preventDefault()); // what is picked out stays so
  press.addEventListener('click', (event) => { if (event.isTrusted) ask(); });
  button = over(pick.owner, press);
  putButton();
}
function settle() {
  clearTimeout(settling);
  settling = setTimeout(showButton, SETTLED_MS);
}

// ---- the box ----

function ask() {
  const key = [...crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const { ranges, ...said } = wholeWords(pick);
  asked = { key, pick: { ...pick, ranges } };
  port.postMessage({ type: 'write', key, ...said });
  closed = pick.text;
  hideButton();
}
function openBox({ key, pick: { ranges, owner, box: where } }) {
  const at = where() || { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN };
  passages.set(key, ranges);
  const el = document.createElement('div');
  el.id = 'box';
  const grip = document.createElement('div');
  grip.id = 'grip';
  grip.title = 'Drag to move';
  const frame = document.createElement('iframe');
  frame.credentialless = true; // or a page that isolates itself lets no frame in
  frame.src = `${chrome.runtime.getURL('box.html')}#${key}`;
  el.append(grip, frame);
  const from = focused();
  box = { key, frame, at, moved: false, from, layer: over(owner, el) };
  placeBox();
  grip.addEventListener('pointerdown', (event) => {
    const start = box.layer.host.getBoundingClientRect();
    grip.setPointerCapture(event.pointerId);
    box.moved = true;
    grip.onpointermove = (move) => {
      const most = { x: innerWidth - start.width, y: innerHeight - start.height };
      box.layer.move(Math.min(start.left + move.clientX - event.clientX, most.x), Math.min(start.top + move.clientY - event.clientY, most.y));
    };
    grip.onlostpointercapture = () => { grip.onpointermove = null; };
  });
  frame.focus();
}
function placeBox() {
  if (!box.moved) box.layer.put(box.at, { gap: 8, from: ({ left }) => left });
}
function closeBox() {
  if (!box) return;
  const { layer, from } = box;
  const had = document.activeElement === layer.host;
  box = null;
  layer.remove();
  if (had && from && from.isConnected) from.focus({ preventScroll: true });
}

// ---- the page ----

function mark(keys) {
  const ranges = keys.flatMap((key) => passages.get(key) || []);
  if (!ranges.length) { CSS.highlights.delete(MARK); return; }
  if (!document.adoptedStyleSheets.includes(markStyle)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, markStyle];
  CSS.highlights.set(MARK, new Highlight(...ranges));
}
const isOurs = (event) => [button, box && box.layer].some((layer) => layer && layer.host === event.target);

let usedAt = 0;
function used(event) {
  if (!event.isTrusted || Date.now() - usedAt < USED_MS) return;
  usedAt = Date.now();
  port.postMessage({ type: 'used' });
}

let dragging = null; // since a single press: what was picked out before it
let placing = 0;
const place = () => {
  if (!button || placing) return;
  placing = requestAnimationFrame(() => { placing = 0; if (button) putButton(); });
};
const listeners = [
  ['selectionchange', settle],
  ['pointerdown', (event) => {
    if (isOurs(event)) return;
    pressing = true;
    asked = null;
    closed = '';
    hideButton();
    if (box) port.postMessage({ type: 'left', key: box.key });
  }],
  ['pointerup', () => { pressing = false; settle(); }],
  // As in the terminal, a drag covers whole words, once the page has seen its end, and
  // two presses or three pick out what they do.
  ['mousedown', (event) => { dragging = event.button === 0 && event.detail === 1 && !isOurs(event) ? String(getSelection()) : null; }],
  ['mouseup', (event) => {
    if (event.button !== 0 || dragging === null) return;
    const before = dragging;
    dragging = null;
    setTimeout(() => { if (port && String(getSelection()) !== before) growToWords(); }, 0);
  }],
  ['pointercancel', () => { pressing = false; }],
  ['dragend', () => { pressing = false; settle(); }],
  ['keyup', settle], // a box of the page does not tell of its selection from inside a tree
  ['keydown', (event) => {
    if (!button || !event.isTrusted) return;
    if (event.key === 'Escape') { closed = pick.text; hideButton(); return; }
    // The key word processors have for a comment.
    if (event.code !== 'KeyM' || !event.altKey || event.shiftKey || !(MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    ask();
  }],
  ['scroll', place],
  ['resize', place],
  ...['keydown', 'pointerdown', 'wheel'].map((type) => [type, used]),
];

function stop() {
  for (const [type, listener] of listeners) removeEventListener(type, listener, true);
  clearTimeout(settling);
  port = null;
  asked = null;
  pressing = false;
  hideButton();
  closeBox();
  mark([]);
}
function start(to) {
  if (port) stop();
  port = to;
  for (const [type, listener] of listeners) addEventListener(type, listener, { capture: true, passive: type === 'scroll' || type === 'wheel' });
  to.onDisconnect.addListener(() => { if (port === to) stop(); });
  to.onMessage.addListener(({ type, key, keys, height, ...now }) => {
    if (type === 'marks') mark(keys);
    else if (type === 'look') {
      dark = now.dark;
      for (const layer of [button, box && box.layer]) if (layer) layer.look();
    }
    else if (type === 'open') { if (asked && asked.key === key) openBox(asked); asked = null; }
    else if (!box || box.key !== key) return;
    else if (type === 'close') closeBox();
    else if (type === 'keyboard') { box.frame.blur(); box.frame.focus(); } // it may count as focused already
    else if (type === 'size') { box.frame.style.height = `${height}px`; placeBox(); }
  });
  settle();
}
const connected = (to) => { if (to.name === 'agent-term-page') start(to); };

chrome.runtime.onConnect.addListener(connected);
globalThis.agentTermPage = () => {
  chrome.runtime.onConnect.removeListener(connected);
  if (port) stop();
  return passages;
};
