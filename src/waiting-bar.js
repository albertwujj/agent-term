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
//
// Before it in the same bar, that the terminal's output is held, with the
// button that lets it go (createPaused).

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

let styled = false;
function ensureStyles() {
  if (styled) return;
  styled = true;
  const style = document.createElement('style');
  style.textContent = `
    .at-waiting { display: flex; flex: 0 0 auto; align-items: center; gap: 8px; white-space: nowrap; }
    .at-waiting[hidden], .at-waiting button[hidden] { display: none; }
    .at-waiting button:disabled:not(.at-waiting-count) { opacity: 0.45; cursor: default; }
    /* Send, the same in every bar and over each bar's own rules for its buttons:
       told apart by its line and its words alone. The bar is there for as long
       as something waits, so nothing in it calls for the eye. */
    .at-waiting.at-waiting.at-waiting button.at-waiting-send { border-color: rgba(138, 180, 248, 0.6); color: #d7e3fc; }
    .at-waiting.at-waiting.at-waiting button.at-waiting-send:hover:not(:disabled) { background: rgba(138, 180, 248, 0.2); }
    .at-paused { display: flex; flex: 0 1 auto; min-width: 0; align-items: center; gap: 8px; white-space: nowrap; color: #dbe6fb; }
    .at-paused[hidden] { display: none; }
    .at-paused > span { min-width: 0; overflow-x: clip; text-overflow: ellipsis; } /* sideways alone: some fonts' letters are taller than a bar's line */
    .at-paused > button { flex: 0 0 auto; }
    @media (max-width: 70em) { .at-paused-more { display: none; } } /* what else is in the bar needs the room */
    .at-paused::before { content: ''; flex: 0 0 auto; width: 7px; height: 7px; border-radius: 50%; background: #8ab4f8; }
    .at-paused:not([hidden]):has(+ .at-waiting:not([hidden])) { padding-right: 12px; border-right: 1px solid #4b515b; }
    /* In the pages' bar (viewer-band.js), whose buttons are squares for a
       sign unless they say otherwise. The words are of its buttons' size. */
    .vb-bar .at-paused { font-size: 11px; }
    .vb-shell.vb-full:not(.hidden) .vb-bar .at-paused { font-size: 13px; }
    .vb-bar .at-waiting { gap: 4px; }
    .vb-shell.vb-full:not(.hidden) .vb-bar .at-waiting { gap: 8px; }
    .vb-bar :is(.at-paused, .at-waiting) .vb-btn { width: auto; padding: 0 8px; white-space: nowrap; }
    .vb-shell.vb-full:not(.hidden) .vb-bar :is(.at-paused, .at-waiting) .vb-btn { padding: 3px 9px; }
    .vb-shell .vb-bar .at-waiting button.at-waiting-count { border-color: transparent; background: none; }
    .vb-shell .vb-bar .at-waiting button.at-waiting-count:hover { background: rgba(255, 255, 255, 0.1); }
  `;
  document.head.appendChild(style);
  // The bars there are, when the window's width changes.
  window.addEventListener('resize', () => {
    for (const el of document.querySelectorAll('.at-waiting')) if (el.fitWaiting) el.fitWaiting();
  });
}

const plainButton = (className, title, onClick) => {
  const one = document.createElement('button');
  one.type = 'button';
  one.className = className;
  one.title = title;
  one.addEventListener('click', onClick);
  return one;
};

// classes: more names for it (group) and for its button (resume).
function createPaused({ button = plainButton, classes = {}, onResume } = {}) {
  ensureStyles();
  const root = document.createElement('span');
  root.className = ['at-paused', classes.group].filter(Boolean).join(' ');
  root.setAttribute('role', 'status');
  root.hidden = true;
  const words = root.appendChild(document.createElement('span'));
  words.textContent = 'Output paused';
  const more = words.appendChild(document.createElement('span'));
  more.className = 'at-paused-more';
  const resume = button(['at-paused-resume', classes.resume].filter(Boolean).join(' '),
    'Show the output that is waiting (Esc in the terminal, or a right-click there)', () => { if (onResume) onResume(); });
  resume.textContent = 'Resume';
  root.appendChild(resume);
  return {
    el: root,
    set({ paused = false, waiting = false } = {}) {
      root.hidden = !paused;
      more.textContent = waiting ? ' · new output waiting' : '';
    },
  };
}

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
    const one = make(['at-waiting-' + name, classes.button, classes[name]].filter(Boolean).join(' '), title, onClick);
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
  const send = part('send', 'Send', 'Send everything waiting', () => act(false));
  const toPromptBtn = part('to-prompt', 'To prompt', toPromptAction(() => {}).title, () => act(true));
  const discard = part('discard', 'Discard', '', () => pressDiscard());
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

module.exports = { countsOnTerminal, createPaused, createWaiting, waitingWords, unsentCount };
