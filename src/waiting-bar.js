// What waits to be sent, in a bar: its count, whose press goes to the next
// one, and what is done with all of it at once: Send, To prompt, Discard.
// One piece for every bar that has them, so each offers the same: the
// terminal's own, in the window and in Chrome's panel (terminal-comments.js),
// the bar of a document or a review as pages (markdown-viewer.js,
// web-viewer.js), and the bar of a view with the terminal in it
// (full-view.js, web-column-view.js). Each counts what waits in the other
// places too, and all three buttons act on what is counted.
//
// Discard asks when it would take back more than one: most of it is off
// screen. The button itself asks, and a second press is the answer; left
// alone, it is Discard again.

const { toPromptAction } = require('./comment-ui');

const ASKS_MS = 5000;
const DOUBLE_CLICK_MS = 400; // the second press of a double click is no answer
// The kinds of what waits give way to how many there are when they would take
// more than a third of the bar, which is as wide as the window.
const WORDS_SHARE = 1 / 3;
const CHAR_PX = 7; // at the bars' 13 px

// In the order they are said.
const KINDS = [
  ['confirmed', 'decision confirmed', 'decisions confirmed'],
  ['comments', 'comment', 'comments'],
  ['edits', 'edit', 'edits'],
  ['replies', 'reply', 'replies'],
  ['terminal', 'on the terminal', 'on the terminal'],
  ['pages', 'on a web page', 'on web pages'],
];

const countOf = (counts, kind) => {
  const n = counts ? Number(counts[kind]) : 0;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

function waitingWords(counts) {
  return KINDS.map(([kind, one, many]) => [countOf(counts, kind), one, many])
    .filter(([n]) => n > 0).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
}

function unsentCount(counts) {
  return KINDS.reduce((sum, [kind]) => sum + countOf(counts, kind), 0);
}

// What a view's bar says of the comments that are with the terminal, from what
// the window says of it (renderer.js, terminalStateForView).
function countsOnTerminal({ comments = 0, pages = 0 } = {}) {
  return { terminal: comments - pages, pages };
}

// What the latest press began on. The bar can come under a pointer that is down, for
// the comment the press sets aside, or between the two presses of a double click on
// something else: neither is a press of what is there then. (A click with no detail
// is the keyboard's, and has no press.)
let began = null;
const meant = (event, button) => !event.detail || (event.detail === 1 && (!began || button.contains(began)));

let styled = false;
function ensureStyles() {
  if (styled) return;
  styled = true;
  const style = document.createElement('style');
  style.textContent = `
    /* One group: a frame with a dot, amber as what is not sent is elsewhere, that
       comes and goes as one with its buttons. It is told by it from the bar's own
       buttons, which stay. Only Send has a line; the others are words until the
       pointer is on them. The same in every bar, over each bar's rules for its
       buttons, which the :not(#_) is for: it matches always, and weighs as an id. */
    .at-waiting { display: flex; align-items: center; white-space: nowrap; }
    .at-waiting[hidden], .at-waiting button[hidden] { display: none; }
    .at-waiting::before { content: ''; flex: 0 0 auto; width: 7px; height: 7px; border-radius: 50%; background: #e0a048; }
    .at-waiting { flex: 0 0 auto; }
    .at-waiting:not(#_) { gap: 2px; padding: 1px 2px 1px 9px; border-radius: 6px; background: rgba(224, 160, 72, 0.13); box-shadow: 0 0 0 1px rgba(224, 160, 72, 0.42); }
    .at-waiting:not(#_) button { width: auto; white-space: nowrap; background: none; border-color: transparent; }
    .at-waiting:not(#_) button:hover:not(:disabled) { background: rgba(255, 255, 255, 0.12); }
    .at-waiting:not(#_) button.at-waiting-send { border-color: rgba(138, 180, 248, 0.6); color: #d7e3fc; }
    .at-waiting:not(#_) button.at-waiting-send:hover:not(:disabled) { background: rgba(138, 180, 248, 0.2); }
    .at-waiting button:disabled:not(.at-waiting-count) { opacity: 0.45; cursor: default; }
    /* In the pages' bar (viewer-band.js), whose buttons are squares for a
       sign unless they say otherwise, and close together. */
    .vb-shell:not(.vb-full) .vb-bar .at-waiting { margin-right: 5px; }
    .vb-bar .at-waiting .vb-btn { height: 16px; padding: 0 8px; }
    .vb-shell.vb-full:not(.hidden) .vb-bar .at-waiting .vb-btn { height: auto; padding: 1px 9px; }
  `;
  document.head.appendChild(style);
  document.addEventListener('pointerdown', (event) => { began = event.target; }, true);
  // The bars there are, when the window's width changes.
  window.addEventListener('resize', () => {
    for (const el of document.querySelectorAll('.at-waiting')) if (el.fitWaiting) el.fitWaiting();
  });
}

// A press on the bars leaves the keyboard where it is: on a Send it would go to,
// the next Enter would send.
const keepsKeyboard = (button) => { button.addEventListener('mousedown', (event) => event.preventDefault()); return button; };

const plainButton = (className, title, onClick) => {
  const one = document.createElement('button');
  one.type = 'button';
  one.className = className;
  one.title = title;
  one.addEventListener('click', onClick);
  return one;
};

// el: the bar itself, or none for a group to put in one. button(className,
// title, onClick) makes a button as the bar's others are. classes: more names
// for the parts. onSend({ toPrompt }) may return a promise, and neither button
// sends again until it settles; a view's returns none, since its Send may wait for
// the reader to choose, and another one meanwhile offers the choice again. discards(): how many Discard would take back
// now, when that can be more than was counted (words in an open composer).
function createWaiting({ el = null, button, classes = {}, onNext, onSend, onDiscard, discards } = {}) {
  ensureStyles();
  const root = el || document.createElement('span');
  root.classList.add('at-waiting', ...(classes.group ? classes.group.split(' ') : []));
  const make = button || plainButton;
  const part = (name, label, title, onClick) => {
    const one = keepsKeyboard(make(['at-waiting-' + name, classes.button, classes[name]].filter(Boolean).join(' '), title, (event) => onClick(event, one)));
    one.textContent = label;
    return one;
  };
  const act = (toPrompt) => {
    send.disabled = true; // a double click sends once
    toPromptBtn.disabled = true;
    let done = null;
    try { done = onSend({ toPrompt }); } catch {}
    const doubled = new Promise((resolve) => { setTimeout(resolve, DOUBLE_CLICK_MS); });
    Promise.allSettled([done, doubled]).then(() => { send.disabled = false; toPromptBtn.disabled = false; });
  };
  const count = part('count', '', '', () => { if (onNext) onNext(); });
  const send = part('send', 'Send', 'Send everything waiting', (event, one) => { if (meant(event, one)) act(false); });
  const toPromptBtn = part('to-prompt', 'To prompt', toPromptAction(() => {}).title, (event, one) => { if (meant(event, one)) act(true); });
  const discard = part('discard', 'Discard', '', (event, one) => { if (asked || meant(event, one)) pressDiscard(); });
  root.append(count, send, toPromptBtn, discard);

  let words = [];
  let total = 0;
  let droppable = 0;
  let asked = 0; // when the button asked, or 0
  let timer = 0;

  function settle() {
    clearTimeout(timer);
    asked = 0;
    discard.textContent = 'Discard';
    discard.title = droppable ? 'Discard everything waiting' : 'The agent has these already';
  }
  function pressDiscard() {
    const n = Math.max(droppable, typeof discards === 'function' ? discards() : 0);
    if (n > 1 && !asked) {
      asked = Date.now();
      discard.textContent = `Discard all ${n}?`;
      discard.title = 'Press again to discard them';
      timer = setTimeout(settle, ASKS_MS);
      return;
    }
    if (asked && Date.now() - asked < DOUBLE_CLICK_MS) return;
    settle();
    if (onDiscard) onDiscard();
  }

  root.fitWaiting = () => {
    const all = words.join(' · ');
    const narrow = words.length > 1 && all.length * CHAR_PX > window.innerWidth * WORDS_SHARE;
    count.textContent = narrow ? `${total} waiting` : all;
    count.title = [narrow ? all : '', count.dataset.does || ''].filter(Boolean).join('. ');
  };

  // counts: how many wait, by kind (KINDS). can: how many of them Discard can
  // take back, when not all: the agent has the rest. elsewhere: { count, can,
  // name } of what waits in a document or a review that is not on screen. next:
  // what the count's press does, or '' for nothing.
  function set(counts, { can, elsewhere = null, next = 'Go to the next one waiting' } = {}) {
    const here = unsentCount(counts);
    const there = elsewhere && elsewhere.count > 0 ? elsewhere : { count: 0, can: 0 };
    const unsent = here + there.count;
    const drops = (Number.isFinite(can) ? Math.min(can, here) : here) + Math.min(there.can, there.count);
    const said = [...waitingWords(counts), ...(there.count ? [`${there.count} in ${there.name}`] : [])];
    const changed = drops !== droppable || said.join() !== words.join();
    words = said;
    total = unsent;
    droppable = drops;
    if (changed) settle(); // it asked about others
    root.hidden = !words.length;
    send.hidden = !unsent;
    toPromptBtn.hidden = !unsent;
    discard.hidden = !unsent;
    discard.disabled = !drops;
    count.disabled = !next;
    count.dataset.does = next;
    root.fitWaiting();
  }
  settle();
  set(null);
  return { el: root, count, set };
}

module.exports = { countsOnTerminal, createWaiting, waitingWords, unsentCount };
