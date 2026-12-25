// A review in the middle of three columns, the terminal either side of it:
// the md viewer's column view (full-view.js) for a page that lives in a
// <webview>. A review is worked on as a document is, a comment answered in
// the terminal and the answer read there, and on the band's page the
// terminal is under the review, a few rows of it.
//
// The band's content element is what takes the window, where it is: it goes
// into the page's top layer (a popover), so the <webview> is never moved in
// the document, which would load its page again and lose a comment being
// written. In it, a grid of three columns over a bar, the frame full-view.js
// lays a document in: the terminal's sides (terminal-dock.js puts them in
// the slot and says how wide they are) and the page between them, on the
// frame's ground.
//
// The page is then as narrow as a document's column, and lays itself out
// for that by its own stylesheet (tools/review.py, the narrow layout): a
// diff's old lines over its new ones, the outline away. Nothing here tells
// it which view it is in.
//
// Only where a view fills the window (preload.js, viewsFillWindow): a
// window sent full screen with the view takes its element out of the
// document on the way back (full-view.js, leaveFullscreen).

const {
  VIEW_NAMES, signViewButton, SURFACE_CLASS, ensureViewStyles, FRAME, FRAME_OVER, FRAME_UNDER,
  bindViewBar, viewBarHint,
} = require('./full-view');
const { raiseAll } = require('./top-layer');
const { documentColumnRoom } = require('./markdown-viewer');
const { PAGE_LEAST, PAGE_WIDTH } = require('./terminal-dock');

const CLASS = 'web-column-view';
// A view left for another that may follow (a document opened from the
// terminal beside the review) keeps the terminal's width that long.
const FOLLOWING_VIEW_MS = 1200;

function ensureStyles() {
  ensureViewStyles(); // the bar, the toast, the signs
  if (document.getElementById('web-column-view-style')) return;
  const style = document.createElement('style');
  style.id = 'web-column-view-style';
  style.textContent = `
    /* The box that fills the window under the session's bar (--at-view-top,
       index.html), with the sizes, edges and ink a popover is given by
       default taken off. Three columns over the bar: before the terminal
       comes, and in a window with no room for it, the page has all three. */
    .vb-content.${CLASS} {
      position: fixed; inset: 0; top: var(--at-view-top, 0px); z-index: 10001;
      width: auto; height: auto; margin: 0; border: 0; padding: 0; color: inherit;
      background-color: ${FRAME}; outline: none; pointer-events: auto;
      display: grid;
      grid-template-columns:
        minmax(0, var(--at-terminal-left, 0px))
        minmax(min(100%, ${Math.ceil(PAGE_WIDTH * PAGE_LEAST)}px), 1fr)
        minmax(0, var(--at-terminal-right, 0px));
      grid-template-rows: minmax(0, 1fr) minmax(0, var(--at-terminal-under, 0px)) auto;
    }
    .${CLASS}::backdrop { background: none; }
    /* The band's shade at its content's edges is the band's. */
    .vb-shell .vb-content.${CLASS}::before, .vb-shell .vb-content.${CLASS}::after { content: none; }
    /* The page, in the frame as a document's sheet is: as deep over it and
       under it, so the three tops are level. */
    .${CLASS} > .web-viewer-view {
      grid-column: 2; grid-row: 1; width: auto; height: auto; min-width: 0; min-height: 0;
      margin: ${FRAME_OVER}px 0 ${FRAME_UNDER}px; background: ${FRAME};
    }
    .${CLASS} > .md-full-view-bar { grid-column: 1 / -1; grid-row: 3; }
    .${CLASS} > .md-full-view-terminal { display: contents; }
    /* With no room beside the page, the terminal under it, across the view
       (src/terminal-dock.js, planUnder). */
    .${CLASS} > .md-full-view-terminal > .at-terminal-side.under { grid-column: 1 / -1; grid-row: 2; }
    /* The page's own find, over the page. */
    .${CLASS} > .web-find {
      top: ${FRAME_OVER + 8}px; right: calc(var(--at-terminal-right, 0px) + 20px);
    }
  `;
  document.head.appendChild(style);
}

// The page's ground is the frame's while the view is up, so its cards lie in
// the frame as the terminal's sheets do, with no box of another grey round
// them. Put into the guest and taken out again (insertCSS): the page is not
// told which view it is in.
const GUEST_GROUND_CSS = `body{background:${FRAME} !important}`;

// host(): the band's content element, with the <webview> in it. view(): the
// <webview>. terminal: the shell's dock (terminal-dock.js). terminalState():
// what the bar says of the terminal beside the page (renderer.js,
// terminalStateForView). onPages: the bar's button to the band's page.
// onBar(event): a press on the bar off its buttons, which leaves for the
// terminal alone or, with the modifier, for the page. onOutline: its button for
// the page's outline, which has no room beside a page this narrow and is
// opened over it. onNext, onSend, onResume: the bar's count of what waits
// (it shows the next), its Send, and the button of its word that the
// terminal's output is held.
function createWebColumnView({ host: hostOf, view: viewOf, terminal, terminalState, onPages, onBar, onOutline, onNext, onSend, onResume } = {}) {
  let current = null; // { host, bar, slot, title, pending, count, send, paused, pausedWords, ground }
  let releaseTimer = 0;
  // What waits in the page, as the page last said (setPending).
  let waiting = { confirm: 0, unsent: 0 };
  // What the page says the next key does (setHint), shown after the title
  // as a document's view shows its key guide (markdown-viewer.js, barToView).
  let hintText = '';

  const can = () => {
    const host = typeof hostOf === 'function' ? hostOf() : null;
    return !!(host && terminal && typeof host.showPopover === 'function'
      && typeof window !== 'undefined' && window.pty && window.pty.viewsFillWindow);
  };

  // A press must not take the keyboard from where it is. The terminal keeps
  // it by the press doing nothing to it. The page is another process's: the
  // window takes the keyboard from it just after the press, wherever this
  // document puts it meanwhile, so it is given back after that, unless the
  // button put it somewhere (the terminal, a composer) or ended the view.
  // Left nowhere, an Esc for the page would be the window's, and end the view.
  const pageView = () => (typeof viewOf === 'function' ? viewOf() : null);
  const button = (className, title, onClick) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = className;
    el.title = title;
    let pageHad = false;
    el.addEventListener('mousedown', (event) => {
      event.preventDefault();
      pageHad = !!pageView() && document.activeElement === pageView();
    });
    el.addEventListener('click', () => {
      const giveBack = pageHad;
      pageHad = false;
      if (typeof onClick === 'function') onClick();
      if (!giveBack) return;
      setTimeout(() => {
        const view = pageView();
        const active = document.activeElement;
        if (!current || !view || (active && active !== view && active !== document.body)) return;
        try { view.blur(); view.focus(); } catch {}
      }, 0);
    });
    return el;
  };

  function groundGuest(entry) {
    const view = typeof viewOf === 'function' ? viewOf() : null;
    if (!view || typeof view.insertCSS !== 'function') return;
    let asked = null;
    try { asked = view.insertCSS(GUEST_GROUND_CSS); } catch {}
    Promise.resolve(asked).then((key) => {
      if (!key) return;
      if (current === entry) entry.ground = key;
      else { try { view.removeInsertedCSS(key).catch(() => {}); } catch {} }
    }, () => {});
  }

  function ungroundGuest(entry) {
    const view = typeof viewOf === 'function' ? viewOf() : null;
    if (!view || !entry.ground) return;
    try { view.removeInsertedCSS(entry.ground).catch(() => {}); } catch {}
    entry.ground = null;
  }

  function sync() {
    if (!current) return;
    let said = null;
    try { said = typeof terminalState === 'function' ? terminalState() : null; } catch {}
    const state = said || { paused: false, waiting: false, comments: 0 };
    current.paused.hidden = !state.paused;
    current.pausedWords.textContent = state.waiting ? 'Output paused · new output waiting' : 'Output paused';
    // What is the reader's to act on, in the words a document's view has
    // for it (markdown-viewer.js, syncFullViewPending): the page's first,
    // then the comments waiting on the terminal beside it. A Send takes the
    // last two.
    const comments = state.comments > 0 ? state.comments : 0;
    const parts = [
      [waiting.confirm, 'decision to confirm', 'decisions to confirm'],
      [waiting.unsent, 'unsent', 'unsent'],
      [comments, 'on the terminal', 'on the terminal'],
    ].filter(([n]) => n > 0).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
    current.pending.hidden = !parts.length;
    current.count.textContent = parts.join(' · ');
    current.send.hidden = !(waiting.unsent > 0 || comments > 0);
  }

  // The page's count of what waits in it (the review overlay, 'rv-pending').
  function setPending({ confirm = 0, unsent = 0 } = {}) {
    const n = (value) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);
    waiting = { confirm: n(confirm), unsent: n(unsent) };
    sync();
  }

  function enter() {
    if (current) return true;
    if (!can()) return false;
    const host = hostOf();
    ensureStyles();
    const bar = document.createElement('div');
    bar.className = 'md-full-view-bar';
    const title = document.createElement('span');
    title.className = 'md-full-view-title';
    const space = document.createElement('span');
    space.className = 'md-full-view-space';
    const paused = document.createElement('span');
    paused.className = 'md-full-view-paused';
    paused.setAttribute('role', 'status');
    paused.hidden = true;
    const pausedWords = paused.appendChild(document.createElement('span'));
    const resume = button('md-full-view-resume', 'Show the output that is waiting (Esc in the terminal)', onResume);
    resume.textContent = 'Resume';
    paused.appendChild(resume);
    // What waits in the page (said by the page: setPending) and the comments
    // waiting on the terminal beside it.
    const pending = document.createElement('span');
    pending.className = 'md-full-view-pending';
    pending.hidden = true;
    const count = button('md-full-view-count', 'Go to the next one waiting', onNext);
    const send = button('md-full-view-send', 'Send everything waiting', onSend);
    send.textContent = 'Send';
    pending.append(count, send);
    const outline = button('web-column-outline', 'The review\'s outline, over the page', onOutline);
    outline.textContent = 'Outline';
    const pages = signViewButton(button('md-full-view-pages',
      `${VIEW_NAMES.pages}: the review as wide as the window, old and new side by side`, onPages), 'pages');
    const hint = document.createElement('span');
    hint.className = 'md-bar-hint';
    // The view to go to last, in the bar's corner, where the band's bar
    // has its three columns (full-view.js). The way out to the terminal
    // alone is a press on the bar itself, as under a document's view
    // (bindViewBar), and with the modifier that press is the page.
    const hover = viewBarHint();
    bar.append(title, hint, space, hover, paused, pending, outline, pages);
    bindViewBar(bar, hover, { onBar });
    const slot = document.createElement('div');
    slot.className = 'md-full-view-terminal';
    const entry = { host, bar, slot, title, hint, pending, count, send, paused, pausedWords, ground: null };
    showHint(entry);
    host.classList.add(CLASS, SURFACE_CLASS);
    host.setAttribute('role', 'region');
    host.setAttribute('aria-label', VIEW_NAMES.column);
    host.append(slot, bar);
    clearTimeout(releaseTimer);
    // The terminal keeps the grid it has until it is shown in the view, and
    // its room is there from the start, so the page is given its width once.
    // As much as a document's, so the terminal is as wide beside a review as
    // beside a document, and going from one to the other costs it no change
    // of width (test/e2e/review-column.mjs holds the two to each other).
    const page = documentColumnRoom();
    terminal.hold();
    terminal.reserve(slot, { page });
    try {
      host.setAttribute('popover', 'manual');
      host.showPopover();
    } catch {
      host.removeAttribute('popover');
      terminal.undock(slot);
      slot.remove();
      bar.remove();
      host.classList.remove(CLASS, SURFACE_CLASS);
      host.removeAttribute('role');
      host.removeAttribute('aria-label');
      terminal.release();
      return false;
    }
    current = entry;
    raiseAll(); // what was on the window before the view is over it still
    terminal.dock(slot, { page });
    groundGuest(entry);
    sync();
    return true;
  }

  // follows: the viewer is leaving for something that may open in a view of
  // its own, which takes the terminal as it is.
  function leave({ follows = false } = {}) {
    if (!current) return false;
    const entry = current;
    current = null;
    const { host, bar, slot } = entry;
    ungroundGuest(entry);
    terminal.undock(slot); // home first, unless another view has it by now
    // Out of the top layer while it still has the view's box; a popover on
    // its way out hands the keyboard to what had it when it opened, and
    // that is undone.
    const active = document.activeElement;
    try { if (host.matches(':popover-open')) host.hidePopover(); } catch {}
    host.removeAttribute('popover');
    if (active && active !== document.activeElement && active.isConnected) {
      try { active.focus({ preventScroll: true }); } catch {}
    }
    slot.remove();
    bar.remove();
    for (const toast of host.querySelectorAll('.md-full-view-toast')) toast.remove();
    host.classList.remove(CLASS, SURFACE_CLASS);
    host.removeAttribute('role');
    host.removeAttribute('aria-label');
    clearTimeout(releaseTimer);
    const release = () => { if (!current) terminal.release(); };
    if (follows) releaseTimer = setTimeout(release, FOLLOWING_VIEW_MS);
    else release();
    return true;
  }

  // The page was loaded again (the agent's edit rendered): what was put in
  // it went with the old page.
  function pageLoaded() {
    if (!current) return;
    current.ground = null;
    groundGuest(current);
  }

  function setTitle(text) {
    if (current) current.title.textContent = text || '';
  }

  function showHint(entry) {
    entry.hint.textContent = hintText;
    entry.hint.classList.toggle('on', !!hintText);
  }
  function setHint(text) {
    hintText = text || '';
    if (current) showHint(current);
  }

  function toast(message, { variant = 'info' } = {}) {
    if (!current || !message) return null;
    const { host } = current;
    for (const old of host.querySelectorAll('.md-full-view-toast')) old.remove();
    const el = document.createElement('div');
    el.className = `md-full-view-toast${variant === 'error' ? ' error' : ''}`;
    el.setAttribute('role', 'status');
    el.textContent = String(message);
    el.addEventListener('click', () => el.remove());
    host.appendChild(el);
    const stay = variant === 'error' ? 6000 : 2600;
    setTimeout(() => el.classList.add('out'), stay);
    setTimeout(() => el.remove(), stay + 400);
    return el;
  }

  return {
    can,
    enter,
    leave,
    pageLoaded,
    setTitle,
    setHint,
    toast,
    // The terminal beside the page has changed what the bar says of it.
    terminalChanged: sync,
    setPending,
    isOn: () => !!current,
    get host() { return current ? current.host : null; },
  };
}

module.exports = { createWebColumnView };
