// The Chrome side panel: an AgentTerm window's terminal beside the page, that of
// the session the page in front belongs to.
//
// It shows a copy of the window's terminal and the output that comes after
// (src/panel/server.js), and sends back what is typed. The grid is as wide as
// the panel and as tall as the window's (src/panel/page.js says why): in a
// taller panel the rows above it are drawn from the buffer, as they are beside
// a document (src/terminal-dock.js), and a shorter one shows its last rows.

import '@xterm/xterm/css/xterm.css';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { putLinks } from '../panel/links';
import { pageOf, tabFor } from '../panel/page-match';
import { byUse, isWith, toHave, whoseHidden, whoseLeft, whosePage } from '../panel/whose-page';
import { PAGE_CLIS, pageToStart, startFolders } from '../page-launch';
import { createOpenedFrom } from '../panel/opened-from';
import { altArrowInput, handleTerminalKeydown } from '../terminal-keyboard';
import { emptyRowsBelow } from '../terminal-dock';
import { paletteOf, rowsHtml } from '../terminal-rows';
import { TERMINAL_FONT, TERMINAL_THEME } from '../terminal-theme';
import { keepWraps } from '../kept-wraps';
import { putWidths, watchWidths } from '../printed-widths';
import { createPausedPill } from '../paused-pill';
import { toast } from '../comment-ui';
import { piecer } from '../panel/wire';
import { createSearch } from '../search';
import { isFindShortcut } from '../search-shortcut';
import { getViewerShortcutAction } from '../viewer-shortcut';
import { createSessionFront } from '../session-front';
import { createTabCloser } from './close-tabs';
import { folderLine, folderText } from './folder';
import { createIcons } from './icons';
import { askToLoad, newerIn } from './newer';
import { createOnePanel } from './one-panel';
import { createPageComments } from './page-comments';
import { createRefresh } from './refresh';
import { createRow } from './row';
import { createSurface } from './surface';
import { createTabGroups } from './tab-groups';
import { createTheme } from './theme';

const HOST = 'com.agentterm.panel';
const FONT_SIZE = 13; // some forty columns in the narrowest panel Chrome allows
const LOOK_MS = 1500;
const LOOK_LIVE_MS = 5000; // the user may be on other tabs for hours
const LINK_MS = 120000; // a panel opened this soon after a link was is for that link
const START_MS = 30000; // a window asked for that is not here by then will not come
const FOLLOW_MS = 350; // a tab passed on the way to another is not gone to
const USED_MS = 5000; // the window hears this often, at most, that it is in use
const SAID_MS = 4000;
const TELL_MS = 60; // the changes a tab makes at once are told as one
const TITLE_MOST = 300; // characters: a page can give itself any title, and any address
const URL_MOST = 2000;
const LARGEST_IMAGE = 40e6; // bytes; Chrome takes 64 MB from a panel at once, and an image grows by a third on the way
const RESIZED_MS = 250; // a drag of the panel's edge is one change of width
const platform = /Win/.test(navigator.platform) ? 'win32' : /Mac/.test(navigator.platform) ? 'darwin' : 'linux';
const byId = (id) => document.getElementById(id);
const room = byId('room');
const above = byId('above');
const grid = byId('grid');

const terminal = new Terminal({
  cursorBlink: true,
  altClickMovesCursor: false,
  fontSize: FONT_SIZE,
  fontFamily: TERMINAL_FONT,
  scrollback: 10000,
  overviewRuler: { width: 10 }, // the scrollbar, square and unlike Chrome's own beside it, with a tick for a comment that waits
  allowProposedApi: true,
  // surface.js opens links. This is for a program that has the mouse.
  linkHandler: { activate: (event, url) => { if (event.button === 0) pressLink(url); } },
  theme: { ...TERMINAL_THEME, overviewRulerBorder: 'rgba(0, 0, 0, 0)' }, // no rule beside it: the panel's edge is there
});
const fit = new FitAddon();
terminal.loadAddon(fit);
terminal.open(grid);
keepWraps(terminal);
watchWidths(terminal, { conpty: platform === 'win32' });

window.agentTermPanel = { terminal }; // for tests

let port = null;
let shown = null; // the window whose terminal this is, or was last
let live = false; // the terminal is here
let taking = false; // or has been asked for
let quietly = false; // and the keyboard is left where it is
let choosing = false; // another session was asked for, for a tab that has one
const away = new Map(); // the sessions whose terminals went from here, and why
let looking = 0; // asks again while what is shown goes by the windows there are
let sheetSays = ''; // what the sheet was built from
let tookKeyboard = false; // the sheet, from the terminal, which has it again once it is in sight

const send = (message) => { if (port) port.postMessage(message); }; // to the helper, or the window it names
const post = (message) => { if (shown) send({ ...message, to: shown.id }); };

// ---- what is on the panel ----

// Over the terminal, which goes on under it. says: what it is built from, so that it
// is left as it is while that is the same.
function sheet(build, says = '') {
  if (build && says && says === sheetSays) return;
  const el = byId('sheet');
  el.replaceChildren();
  if (build) build(el);
  if (build && grid.contains(document.activeElement)) { // what is typed goes to nothing the user does not see
    document.activeElement.blur();
    tookKeyboard = true;
  }
  document.body.classList.toggle('sheet', !!build);
  byId('yield').disabled = !!build; // nothing here to give back
  sheetSays = build ? says : '';
  choosing = false;
  if (build || !tookKeyboard) return;
  tookKeyboard = false;
  if (document.activeElement === document.body) terminal.focus();
}
const isCovered = () => document.body.classList.contains('sheet');
function words(el, text) {
  const p = document.createElement('p');
  p.textContent = text;
  el.append(p);
  return p;
}
// small: words, or a folder (folder.js).
function press(el, text, small, onPress) {
  const button = document.createElement('button');
  const name = document.createElement('span');
  name.textContent = text;
  button.append(name);
  if (small) {
    const more = document.createElement('small');
    more.append(small);
    more.classList.toggle('path', typeof small !== 'string');
    button.append(more);
  }
  button.addEventListener('click', onPress);
  el.append(button);
  return button;
}
function showName() {
  const win = its === undefined ? shown : its && windowOf(its);
  byId('title').textContent = win ? nameOf(win) : ''; // the bar goes with it
  byId('title').title = win ? nameOf(win) : '';
}
const folderName = (folder) => folder.split(/[\\/]/).filter(Boolean).pop() || folder;
const nameOf = (win) => win.title || win.cli || (win.cwd ? folderName(win.cwd) : '') || 'Terminal';

// Kept for as long as the panel is open, through a page loaded again (isUpdated).
const kept = {
  get: (name) => sessionStorage.getItem(name),
  set: (name, value) => (value ? sessionStorage.setItem(name, value) : sessionStorage.removeItem(name)),
};

// An AgentTerm of newer code started while the panel was open.
async function isUpdated() {
  try {
    const newer = newerIn(await (await fetch(chrome.runtime.getURL('panel.html'), { cache: 'no-store' })).text());
    if (newer === 'extension') sheet(askToLoad);
    else if (newer) {
      kept.set('tabs', JSON.stringify(sessionsByTab()));
      kept.set('starts', JSON.stringify([[...starting], [...startIn]]));
      location.reload();
    }
    return !!newer;
  } catch { return false; } // the folder is being written, or is gone: what is here goes on
}

// ---- the session of the tab in front ----

// The panel shows the session the tab in front is with, and on a tab that is with
// none it says so and has the ways to one. `its` is that session's window, by id, null
// for none, and undefined until the windows have said whose page it is.
//
// The terminal shown last stays in Chrome under what a tab with no session shows: the
// AgentTerm window does not come and go as the user passes from tab to tab, and what
// they had typed is there on the way back.
let its;
const windowOf = (id) => (windowsNow || []).find((win) => win.id === id) || known.get(id) || { id };
const isHere = () => live && its === shown.id && !!shown.cli;

// The windows have answered, for the page at url.
async function settle(url) {
  clearTimeout(looking);
  if (!live && !taking && await isUpdated()) return;
  const key = keyOf(url);
  if (key !== keyOf(inFront.url) || choosing) return; // asked again since, or once the list closes
  const windows = windowsNow || [];
  // A window closed under the panel for another to take its place, with its
  // session or for the next one: the panel goes on with that one.
  const left = kept.get('left');
  const heir = left && windows.find((win) => String(win.replaces) === left);
  if (heir) {
    kept.set('left', '');
    for (const pages of tabSessions.values()) {
      for (const [at, was] of pages) if (was.id === left && was.session === null) pages.set(at, { id: heir.id, session: heir.session ?? null });
    }
  }
  const first = !kept.get('opened');
  if (windows.length) kept.set('opened', 'yes');
  const back = windows.find((win) => win.id === kept.get('next'));
  kept.set('next', '');
  if (back) { choose(back); return; }
  let win = whosePage(windows, { tab: sessionOf(inFront.tab, key), out: groups.outOf(inFront.tab), starting: isStarting(inFront.tab) });
  if (!win && first && windows.length) { // a link's address may have led on, as one that signs in
    const from = windows.reduce((a, b) => ((b.linkAt || 0) > (a.linkAt || 0) ? b : a));
    if (from.linkInChrome && Date.now() - from.linkAt < LINK_MS) {
      if (from.cli) win = from;
      else if (from.shell) startIn.set(inFront.tab, from.shell);
    }
  }
  if (win && commented && win.id !== shown.id) { askWhose(); return; } // its answer comes first
  its = win ? win.id : null;
  if (win) {
    withTab(inFront.tab, win);
    send({ type: 'used', page: true, to: win.id }); // the user came to its tab
  }
  // The one the panel had in another Chrome window, or whose window was replaced, unless
  // it has a shell alone.
  const under = heir || (first && windows.find(({ id }) => id === before));
  if (!win && under && !under.shell && !live && !taking) take(under, { quiet: true });
  render({ quiet: !first });
}
// What the panel shows, by what is known now. quiet: as for take.
function render({ quiet = true } = {}) {
  if (its === undefined || choosing) return;
  clearTimeout(looking);
  showName();
  if (its !== null && !away.has(its)) {
    if (!live || shown.id !== its) { take(windowOf(its), { quiet }); return; }
    if (!shown.cli) { showChoices(); lookAgain(); return; } // it starts there
    sheet(null);
    pageComments.look(inFront.tab);
    return;
  }
  if (its === null) showChoices();
  else showAway(away.get(its));
  lookAgain();
}
const lookAgain = () => { looking = setTimeout(list, live ? LOOK_LIVE_MS : LOOK_MS); };
function showAway(why) {
  sheet((el) => {
    words(el, why === 'elsewhere' ? 'This terminal is in another panel.' : 'This terminal is in AgentTerm.');
    press(el, 'Take back', '', () => {
      kept.set('next', its); // for the page that is loaded in this one's place, if it is
      list();
    });
    press(el, 'Another session…', '', chooseOther).className = 'plain';
  }, `away ${its} ${why}`);
}
// The ways to a session for the tab in front: a new one, or one with a CLI running in a
// window the user has in sight. One that is hidden is opened again from here if this was its
// tab, and else brought back in AgentTerm first, as a closed one is. One whose CLI was left
// is resumed from here, while its window is at its picker, which only AgentTerm shows.
function showChoices() {
  if (!choosing && isStarting(inFront.tab)) {
    sheet((el) => words(el, startSays(starting.get(inFront.tab).cli)), `starting ${inFront.tab}`);
    return;
  }
  const windows = windowsNow || [];
  const with_ = sessionOf(inFront.tab, keyOf(inFront.url));
  const again = whoseLeft(windows, with_);
  const hidden = again ? null : whoseHidden(windows, { tab: with_, out: groups.outOf(inFront.tab) });
  const open = toHave(windows, shown && shown.id)
    .filter(({ id }) => !choosing || id !== its)
    .map((win) => ({ win, name: nameOf(win), note: about(win), folder: win.cwd }));
  const used = byUse(windows);
  const from = used[0] || windows[0];
  const folders = startFolders(from, used);
  const folder = folders.find((one) => one === startIn.get(inFront.tab)) || folders[0];
  const asked = choosing;
  let resume = null;
  sheet((el) => {
    if (!windows.length) { words(el, 'No AgentTerm window is open.'); return; }
    words(el, asked ? 'Another session for this tab' : 'No session in this tab').className = 'head';
    if (again) {
      const { id, prompt, cli } = again.left;
      resume = press(el, `Resume: ${prompt}`, '', () => {
        starting.set(inFront.tab, { cli, at: Date.now() });
        choosing = false;
        send({ type: 'connect', id: again.id });
        send({ type: 'resume', id, tab: inFront.tab, to: again.id });
        render();
      });
    }
    if (hidden) press(el, `Reopen: ${nameOf(hidden)}`, '', () => reopen(hidden));
    startButtons(el, { from, folder, folders });
    if (open.length) words(el, 'Open sessions').className = 'part';
    for (const { win, name, note, folder: at } of open) {
      press(el, name, note || (at && folderText(at, win.home)), () => choose(windowOf(win.id))).classList.add('open');
    }
    if (asked) press(el, 'Cancel', '', cancelChoice).className = 'plain';
  }, JSON.stringify([asked, windows.length, again && [again.id, again.left], hidden && [hidden.id, nameOf(hidden)], from && from.id, folder, folders, !!pageHere(), open.map(({ win, name, note, folder: at }) => [win.id, name, note, at])]));
  choosing = asked;
  if (resume && tookKeyboard) resume.focus(); // as the picker has it: Enter goes on with it
}
let otherAsked = false; // and the list is on its way
function chooseOther() {
  otherAsked = true;
  send({ type: 'list', why: 'choose', url: inFront.url });
}
// What a session is about: the page in front, if its conversation names that, or the
// pages it has open here. One started on a page has that page's title for a name until the user asks something.
let tabsNow = []; // Chrome's, when the windows answered last
const letters = (text) => text.replace(/[^\p{L}\p{N}]+/gu, '');
function about(win) {
  if (win.page && !win.page.at) return 'This page is in its conversation';
  const titles = (win.pages || []).map((url) => tabFor(url, tabsNow)).filter(Boolean)
    .map(({ id }) => tabsNow.find((tab) => tab.id === id).title)
    .filter((title) => !letters(nameOf(win)).startsWith(letters(title)));
  return [...new Set(titles)].join('\n');
}
function cancelChoice() {
  choosing = false;
  if (its === undefined) askWhose(); else render();
}
byId('others').addEventListener('click', chooseOther);
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !choosing) return;
  event.preventDefault();
  event.stopPropagation();
  cancelChoice();
  if (isHere() && !isCovered()) terminal.focus();
}, true);

// ---- the page in front ----

// The panel is its Chrome window's, the only one with a panel (one-panel.js), and
// stays when the tab changes. The windows are asked whose the page is (panel/pages.js),
// and where a link led on to a page that is no session's, it goes with the tab.
let nearAt = Date.now(); // when this Chrome window was used last
let inFront = { tab: null, url: '' }; // the tab in front, and its address
let following = 0;
let besideTold = ''; // the page and session last said to go together
const starting = new Map(); // by tab, the CLI asked for there and when
const isStarting = (tab) => starting.has(tab) && Date.now() - starting.get(tab).at < START_MS;
const tabSessions = new Map(); // by tab, the session ({ id, session }) at each page it was on, the last one last
const theme = createTheme({ changed: (dark) => pageComments.lookIs(dark) });

const keyOf = (url) => (pageOf(url) || {}).key || null;
const sessionsByTab = () => [...tabSessions].map(([tab, pages]) => [tab, [...pages]]);
const tabsWere = (tabs) => { for (const [tab, pages] of tabs) tabSessions.set(tab, new Map(pages)); };
function withTab(tab, win, key = keyOf(inFront.url)) {
  if (tab === null || !win) return;
  const pages = tabSessions.get(tab) || new Map();
  pages.delete(key);
  tabSessions.set(tab, pages.set(key, { id: win.id, session: win.session ?? null }));
  groups.back(tab, win.session ?? null);
  groups.soon();
  tellTabs();
}
// On the way back to a page, the one it was with there.
function sessionOf(tab, key) {
  const pages = tabSessions.get(tab);
  return (pages && (pages.get(key) || [...pages.values()].pop())) || null;
}

// The tabs of a session are in a group of its own (tab-groups.js).
let windowsNow = null; // what each AgentTerm window last said of itself
function noteWindows(windows) {
  const facts = (all) => JSON.stringify((all || []).map(({ id, session, title, tile, inSight }) => [id, session, title, tile, inSight]).sort());
  const changed = !windowsNow || facts(windows) !== facts(windowsNow);
  windowsNow = windows;
  for (const { id, inSight } of windows) if (!inSight && !holding.has(id)) away.set(id, 'yield'); // back in sight, it has its terminal
  if (changed) { groups.soon(); tellTabs(); }
}
const urlOf = (tab) => tab.pendingUrl || tab.url || '';
const askForGroups = () => send({ type: 'list', why: 'groups', url: inFront.url });
const groups = createTabGroups({
  windows: () => windowsNow,
  sessionOf(tab) {
    const its = sessionOf(tab.id, keyOf(urlOf(tab)));
    if (!its) return null;
    const win = (windowsNow || []).find((one) => isWith(its, one)); // one that had no session then may have it now
    return (win ? win.session : its.session) ?? null;
  },
  keep: (tab, session) => withTab(tab.id, { id: null, session }, keyOf(urlOf(tab))),
  put(tab, session) {
    const win = windowsNow.find((one) => one.session === session);
    if (!win) return;
    withTab(tab.id, win, keyOf(urlOf(tab)));
    send({ type: 'connect', id: win.id });
    send({ type: 'beside', url: urlOf(tab), chosen: true, to: win.id });
    if (tab.id === inFront.tab) askWhose();
  },
  drop(id) {
    tabSessions.delete(id);
    pageComments.leave(id);
    letGoWithoutTabs();
    tellTabs();
    if (id !== inFront.tab) return;
    its = undefined;
    askWhose();
  },
  ask: askForGroups,
});
async function tabInFront() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return { tab: tab ? tab.id : null, url: (tab && (tab.pendingUrl || tab.url)) || '' };
}
function askWhose() {
  clearTimeout(following);
  following = setTimeout(() => send({ type: 'list', why: 'follow', url: inFront.url }), FOLLOW_MS);
}
async function follow() {
  const was = inFront;
  const now = await tabInFront();
  if (now.tab === was.tab && keyOf(now.url) === keyOf(was.url)) { inFront = now; return; } // another place in the page
  nowInFront(now);
  // Its tab is likely still its own: nothing on the page has to wait for the answer.
  const with_ = sessionOf(now.tab, keyOf(now.url));
  its = live && with_ && isWith(with_, windowOf(shown.id)) ? shown.id : undefined;
  for (const [id, why] of away) if (why === 'elsewhere') away.delete(id);
  askWhose();
  lookAtPage(now.tab);
}
function nowInFront(now) {
  inFront = now;
  besideTold = '';
  choosing = false;
  otherAsked = false;
}
function lookAtPage(tab) {
  theme.look(tab);
  if (isHere()) pageComments.look(tab);
}

// ---- a new session on the page ----

// One press starts a session on the page in front, or on nothing where the tab has no
// web page. It is in the folder of the window used last if that is at its shell, or else in
// the one a session was used in last, unless the user chooses that of another window. A
// window whose shell is in that folder has it, if the shell is free (startFromPage in main).
const startIn = new Map(); // tab: the folder chosen there
function startButtons(el, { from, folder, folders }) {
  words(el, startsOn()).className = 'part';
  const choices = document.createElement('div');
  for (const cli of PAGE_CLIS) press(choices, cli, '', () => {
    startOnPage(cli, byUse(windowsNow).find((win) => folder && win.shell === folder) || from, folder);
    if (its) toast(startSays(cli), { dwell: SAID_MS });
    render();
  });
  el.append(choices);
  if (folder) {
    const tab = inFront.tab;
    el.append(folderLine({ folder, folders, home: from.home, onChoose(chosen) {
      startIn.set(tab, chosen);
      showChoices();
      el.querySelector('select')?.focus();
    } }));
  }
}
const startSays = (cli) => `Starting ${cli}…`;
const pageHere = () => pageToStart({ cli: PAGE_CLIS[0], url: inFront.url }).url;
const startsOn = () => (pageHere() ? 'New session on this page' : 'New session');
async function startOnPage(cli, win, folder) {
  const { tab, url } = inFront;
  starting.set(tab, { cli, at: Date.now() });
  choosing = false;
  const { title } = await chrome.tabs.get(tab);
  send({ type: 'connect', id: win.id });
  send({ type: 'start', cli, url, title, tab, folder, to: win.id });
}
// The session shown and the page go together: by the user's choice, or because
// they type in it here, which counts if the page is in the conversation.
function beside(chosen, url = inFront.url) {
  const now = `${shown.id} ${keyOf(url)}`;
  if (!keyOf(url) || (!chosen && now === besideTold)) return;
  if (url === inFront.url) besideTold = now;
  post({ type: 'beside', url, chosen });
}
// The user has this session on the tab in front.
function choose(win) {
  choosing = false;
  otherAsked = false;
  its = win.id;
  withTab(inFront.tab, win);
  if (live && shown.id === win.id) {
    render();
    terminal.focus();
  } else take(win);
  beside(true);
}
// Its window comes back behind Chrome, over another of AgentTerm's.
function reopen(win) {
  const { place } = windowsNow.find(({ inSight }) => inSight) || {};
  send({ type: 'connect', id: win.id });
  send({ type: 'reopen', over: place, to: win.id });
  choose(win);
}
chrome.windows.getCurrent().then(({ id: mine }) => {
  chrome.tabs.onActivated.addListener(({ windowId }) => {
    if (windowId !== mine) return;
    follow();
    tellTabs();
  });
  for (const event of [chrome.tabs.onAttached, chrome.tabs.onDetached]) event.addListener(tellTabs);
  chrome.tabs.onUpdated.addListener((id, { url, status, title, favIconUrl }, tab) => {
    if (url || title || favIconUrl) tellTabs();
    if (!tab.active || tab.windowId !== mine) return;
    if (url) follow();
    if (status) lookAtPage(id); // it loads, or has
  });
  chrome.permissions.onAdded.addListener(() => lookAtPage(inFront.tab));
  // Of the panels of several Chrome profiles, a link goes to the one used last.
  chrome.windows.onFocusChanged.addListener((id) => {
    if (id !== mine) return;
    nearAt = Date.now();
    send({ type: 'near', at: nearAt });
    if (its) send({ type: 'used', page: true, to: its }); // as in settle
    openedFrom.focused();
  });
});
// A link opened in a tab of its own is with the session of the page it was on.
// An empty tab counts the one in front as its opener too, and is with none, and so
// does one that another app opened.
const openedFrom = createOpenedFrom({
  notFrom: (id) => {
    if (tabSessions.has(id)) tabSessions.get(id).delete('');
    if (id === inFront.tab) askWhose();
  },
});
chrome.tabs.onCreated.addListener((tab) => {
  const { id, openerTabId, pendingUrl, url } = tab;
  if (!openedFrom.created(tab)) return;
  if (tabSessions.has(openerTabId) && !tabSessions.has(id) && !/^chrome:/.test(pendingUrl || url || '')) {
    withTab(id, sessionOf(openerTabId), '');
  }
});
chrome.tabs.onRemoved.addListener((id) => {
  for (const by of [tabSessions, starting, startIn]) by.delete(id);
  letGoWithoutTabs();
  tellTabs();
});

// ---- links ----

// The page beside the panel: the tab that has it, or a new one next to the one in
// front, or to the session's own if that is another's. A tab of another Chrome window
// comes over as it is, with what was being written in it. One that is pinned has its place
// there, and stays. with_: the tab is to be with the window's session, and not with none.
async function openLink(url, win, { with_ = true } = {}) {
  const tabs = await chrome.tabs.query({ currentWindow: true });
  const front = tabs.find((one) => one.active);
  const next = await groups.indexFor((windowsNow || []).find(({ id }) => id === win.id)?.session ?? win.session ?? null, tabs, front);
  const tab = tabFor(url, tabs) || await bringTab(url, front, next);
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true, ...(tab.url ? { url: tab.url } : {}) });
    return tab.id;
  }
  return (await chrome.tabs.create({ url, active: true, ...(front ? { index: next, ...(with_ ? { openerTabId: front.id } : {}) } : {}) })).id;
}
async function bringTab(url, front, index) {
  const others = await chrome.tabs.query({ currentWindow: false, windowType: 'normal' });
  const tab = tabFor(url, others.filter((one) => !one.pinned && (!front || one.incognito === front.incognito)));
  if (!tab) return null;
  try {
    await chrome.tabs.move(tab.id, { windowId: (await chrome.windows.getCurrent()).id, index });
    groups.moving(tab.id);
    return tab;
  } catch { return null; } // Chrome moves none while the user drags one
}
function pressLink(url) {
  const win = shown;
  beside(true, url);
  openLink(url, win).then((tab) => withTab(tab, win, keyOf(url))).catch((error) => console.warn('[links]', url, error));
}
// Asked for in AgentTerm: a page of the session, or the session itself. This
// Chrome window comes to the front on its tab, with the terminal beside it, unless the
// tab comes alone.
async function comeForward(id, toTab, { alone = false } = {}) {
  const answer = (ok) => send({ type: 'opened', ok, to: id });
  const win = windowOf(id);
  try {
    await toTab(win);
    nowInFront(await tabInFront());
    theme.look(inFront.tab);
    const { id: mine, state } = await chrome.windows.getCurrent();
    await chrome.windows.update(mine, { focused: true, ...(state === 'minimized' ? { state: 'normal' } : {}) });
  } catch {
    answer(false);
    return;
  }
  answer(true);
  if (alone) askWhose(); else choose(win);
}
// tab: the one it is for, as where a session was started on it. folder: no CLI runs in the
// window, and a session on the page would start in this folder.
const openFor = ({ url, tab = null, folder = null }, id) => comeForward(id, async (win) => {
  if (folder) { startIn.set(await openLink(url, win, { with_: false }), folder); return; }
  const there = tab !== null && await chrome.tabs.update(tab, { active: true }).catch(() => null);
  if (!there && !url) return;
  withTab(there ? tab : await openLink(url, win), win, keyOf(there ? urlOf(there) : url));
}, { alone: !!folder });

// Of the tabs the session is with, or that have a page of its own, the one last in
// front. With none left it has its last page again, or else an empty tab.
// tab: the one the user chose in AgentTerm, which may have closed since.
const showSession = ({ pages: urls, tab: chosen = null }, id) => comeForward(id, async (win) => {
  if (chosen !== null && await chrome.tabs.update(chosen, { active: true }).catch(() => null)) return;
  const own = new Set(urls.map(keyOf));
  const tabs = (await chrome.tabs.query({ currentWindow: true })).filter((tab) => {
    if (sessionIn(tab)) return isWith(sessionIn(tab), win);
    return own.has(keyOf(urlOf(tab))) && (groups.outOf(tab.id) ?? NaN) !== win.session;
  });
  if (tabs.length) await chrome.tabs.update(tabs.sort(lastFirst)[0].id, { active: true });
  else if (urls.length) await openLink(urls[0], win);
  else await chrome.tabs.create({ active: true });
});

// The tabs a session has here, told to each window whose terminal is, which lists
// them (panel/cover.js).
const sessionIn = (tab) => sessionOf(tab.id, keyOf(urlOf(tab)));
const lastFirst = (a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0);
const toldTabs = new Map(); // by window, what it was last told
let telling = 0;
const icons = createIcons({ changed: () => tellTabs() });
function tellTabs() {
  clearTimeout(telling);
  telling = setTimeout(async () => {
    const tabs = (await chrome.tabs.query({ currentWindow: true })).sort(lastFirst);
    for (const id of holding) {
      const its = tabs.filter((tab) => sessionIn(tab) && isWith(sessionIn(tab), windowOf(id)))
        .map((tab) => ({ id: tab.id, title: (tab.title || urlOf(tab)).slice(0, TITLE_MOST), url: urlOf(tab).slice(0, URL_MOST), ...icons.of(tab) }));
      const now = JSON.stringify(its);
      if (toldTabs.get(id) === now) continue;
      toldTabs.set(id, now);
      send({ type: 'tabs', tabs: its, to: id });
    }
  }, TELL_MS);
}

const refresh = createRefresh({
  row: createRow(byId('updated')),
  accessRow: createRow(byId('access')),
  say: (text) => toast(text, { dwell: SAID_MS }),
  isWriting: (tab) => pageComments.isWriting(tab),
});

// The session's window closes.
const tabCloser = createTabCloser({ hasUnsent: refresh.hasUnsent, moving: groups.moving, leave: (tab) => pageComments.leave(tab) });
async function closeTabs(id, { session, now }) {
  let closing = [];
  try {
    const tabs = await chrome.tabs.query({ windowType: 'normal' });
    const its = tabs.filter((tab) => {
      const was = sessionOf(tab.id, keyOf(urlOf(tab)));
      return !tab.pinned && was && isWith(was, { id, session });
    });
    if (now) await tabCloser.close(its); else closing = await tabCloser.look(its);
  } catch (error) { console.warn('[tabs]', error); } // they stay
  send({ type: 'tabs-closing', tabs: closing, to: id });
}
// And the other way: with no tab left, a session has nothing in Chrome, and its window has
// the terminal back.
function letGoWithoutTabs() {
  for (const id of holding) {
    const win = windowOf(id);
    if ([...tabSessions.values()].some((pages) => [...pages.values()].some((one) => isWith(one, win)))) continue;
    if (shown && shown.id === id) {
      dropped();
      taking = false;
      shown = null;
    }
    letGo(id);
    if (its === id) { its = undefined; askWhose(); }
  }
}

// ---- the helper ----

function list() {
  if (!port) connect();
  send({ type: 'list', why: 'list', url: inFront.url });
}
function connect() {
  port = chrome.runtime.connectNative(HOST);
  port.onMessage.addListener(piecer(heard));
  send({ type: 'near', at: nearAt });
  port.onDisconnect.addListener(() => {
    const why = chrome.runtime.lastError && chrome.runtime.lastError.message;
    port = null;
    taking = false;
    known.clear();
    holding.clear();
    away.clear();
    its = undefined;
    dropped();
    clearTimeout(looking);
    sheet((el) => {
      words(el, 'AgentTerm cannot be reached. Open it, then try again.');
      if (why) words(el, why);
      press(el, 'Try again', '', list);
    });
  });
}

function columns() {
  const size = fit.proposeDimensions();
  return size && Number.isFinite(size.cols) ? size.cols : 40;
}
// The terminal is not here any more, and nothing that was on it.
function dropped() {
  live = false;
  if (search.state.isOpen) search.close({ restoreFocus: false });
  saidRow.hide();
  surface.drop();
  setInWindow({});
  pageComments.off();
  front.clear();
}
const known = new Map(); // the windows whose terminals are here or were, by id
const holding = new Set(); // those whose terminals are here, seen or not
function letGo(id) {
  holding.delete(id);
  send({ type: 'let-go', to: id });
}
// Its terminal comes here, and is seen if the tab in front is with it (render).
// quiet: not by a press here, so the keyboard stays where it is.
function take(win, { quiet = false } = {}) {
  clearTimeout(looking);
  kept.set('left', '');
  away.delete(win.id);
  if (taking && shown.id === win.id) { quietly = quietly && quiet; return; }
  if ((live || taking) && shown.id !== win.id) { // the other window has what waited
    post({ type: 'park' });
    if (commented) commented({ ok: false, error: 'Another session is shown' });
    dropped();
  }
  taking = true;
  quietly = quiet;
  shown = win;
  known.set(win.id, win);
  holding.add(win.id);
  showName();
  send({ type: 'connect', id: win.id });
  post({ type: 'take', cols: columns() });
  toldTabs.delete(win.id); // it may have been elsewhere meanwhile
  tellTabs();
}

// Output held back while a passage is being read for a comment (surface.js).
let held = null;
// Said over the text, below what waits, so that neither covers a part of a line.
const paused = createPausedPill({ onResume: resume });
function resume() {
  surface.comments.leave();
  surface.letGo();
  terminal.focus();
}
const hold = () => { if (!held) held = []; };
function release() {
  if (!held) return;
  const pieces = held;
  held = null;
  paused.el.remove();
  for (const data of pieces) terminal.write(data);
}

// The comments not sent, told to the window whenever they change: it has them
// again when the terminal goes back, whatever ends this panel.
let toldWaiting = '';
function waitingChanged(say) {
  if (!live) return;
  pageComments.changed();
  const comments = say();
  const now = JSON.stringify(comments);
  if (now === toldWaiting) return;
  toldWaiting = now;
  post({ type: 'waiting', comments });
}
let arriving = []; // the window's, on their way here with the terminal
let inWindow = { count: 0, can: 0, name: '' }; // what waits in the window's document or review
function setInWindow({ count = 0, can = 0, name = '' }) {
  inWindow = { count, can, name };
  surface.comments.syncBar();
}

let commented = null; // called with the answer to the comment sent
function sendComment(text, { toPrompt }) {
  if (!live) return Promise.resolve({ success: false, error: 'The terminal is in AgentTerm' });
  return new Promise((resolve) => {
    commented = ({ ok, error }) => { commented = null; resolve({ success: ok, error }); };
    post({ type: 'comment', text, toPrompt });
  });
}

// ---- what the window knows of the text (panel/spot.js) ----

let asks = 0;
let answered = null; // called with the answer to the last
function askWindow(spot, keys) {
  asks += 1;
  post({ type: 'over', n: asks, spot, keys });
  return new Promise((resolve) => { answered = resolve; });
}
let pressed = false; // a press was sent, which another may be the second of
function pressInWindow(spot, { ms, keys }) {
  pressed = true;
  post({ type: 'press', spot, ms, keys });
}
function pressOff() {
  if (pressed) post({ type: 'press-off' });
  pressed = false;
}
// As in the window, a click that waits to be sure it is not the first of two is
// off once the reader goes on: with a key, or by scrolling.
for (const kind of ['keydown', 'wheel']) window.addEventListener(kind, pressOff, { capture: true, passive: true });
const saidRow = createRow(byId('said'));
function said({ text, page }) {
  // The page is one of AgentTerm's own, which its window shows.
  if (page) saidRow.show(text, { buttons: [[page.label, () => { saidRow.hide(); post({ type: 'help', name: page.name }); }]] });
  else toast(text, { dwell: SAID_MS });
}

// ---- find ----

const search = createSearch({ terminal, repaint: () => layNext(), engaged: () => surface.engaged() });
document.addEventListener('keydown', (event) => {
  if (!live || isCovered() || !isFindShortcut(event, platform)) return;
  const field = event.target.closest('input, textarea');
  if (field && field !== terminal.textarea && field.id !== 'search-input') return; // another's
  event.preventDefault(); // Chrome's own looks in the page
  event.stopPropagation();
  search.open();
}, true);

// The list of what AgentTerm can show, which its window has.
document.addEventListener('keydown', (event) => {
  if (!live || isCovered() || event.repeat || getViewerShortcutAction(event, platform) !== 'selector') return;
  event.preventDefault();
  event.stopPropagation();
  post({ type: 'selector' });
}, true);

// ---- what stands in front of the terminal (session-front.js) ----

const act = (name) => (...args) => post({ type: 'act', name, args });
window.pty = {
  platform,
  ...Object.fromEntries(['pickerPick', 'cancelResumeIntercept', 'restartOnCurrentCode'].map((name) => [name, act(name)])),
};
let pill = null;
const pillOff = () => { if (pill) pill.remove(); pill = null; };
let toldFront = '';
const front = createSessionFront({
  top: 'var(--at-front-top)',
  toast: (text) => toast(text, { dwell: SAID_MS }),
  pill: (text, ms) => { pillOff(); pill = toast(text, { dwell: ms }); },
  pillOff,
  fit: () => layNext(),
  focus: () => terminal.focus(),
  closed: () => terminal.focus(),
  // The window has it again when the terminal goes back, as with the comments.
  changed: () => {
    if (!live) return;
    const state = front.state();
    const now = JSON.stringify(state);
    if (now === toldFront) return;
    toldFront = now;
    post({ type: 'front', state });
  },
});
// The window is in use while its terminal is, and is not put away.
let usedAt = 0;
function used() {
  if (!live || isCovered() || Date.now() - usedAt < USED_MS) return;
  usedAt = Date.now();
  post({ type: 'used' });
}
for (const name of ['keydown', 'pointerdown', 'wheel']) document.addEventListener(name, used, { capture: true, passive: true });

// From a window whose terminal is not the one shown.
function heardAside(message) {
  const { type, from } = message;
  if (type === 'open') openFor(message, from);
  else if (type === 'come-forward') showSession(message, from);
  else if (type === 'updated') refresh.updated(message.url);
  else if (type === 'close-tabs') closeTabs(from, message);
  else if (type === 'sight') sightOf(from, message.inSight);
  else if (type === 'gone') windowGone(from);
  else if (type === 'returned') noteReturned(from, message.reason);
  else if (type === 'description') described(from, message);
}
function described(id, { title, tile, hue, cli, cwd, session, shell, left }) {
  const now = { title, tile, hue, cli, cwd, session, shell, left };
  const was = known.get(id) || {};
  known.set(id, { ...was, ...now });
  if (windowsNow && !windowsNow.some((win) => win.id === id)) askForGroups(); // it opened since they were listed
  else if (windowsNow) noteWindows(windowsNow.map((win) => (win.id === id ? { ...win, ...now } : win)));
  if (was.cli && !cli) hasEnded(id);
}
// The CLI was left, and the window has its terminal back soon. Its tabs are with none, and
// still know a session that can be resumed.
function hasEnded(id) {
  for (const pages of tabSessions.values()) {
    for (const [at, was] of pages) if (was.id === id && was.session === null) pages.delete(at);
  }
  if (its === id) its = null;
}
// Its window was hidden, or is in sight again: whether tabs are with it.
function sightOf(id, inSight) {
  if (!inSight) holding.delete(id);
  if (windowsNow) noteWindows(windowsNow.map((win) => (win.id === id ? { ...win, inSight } : win)));
  if (its === id && !inSight) its = undefined;
  if (its === id && live) return;
  askWhose();
}
function windowGone(id) {
  known.delete(id);
  holding.delete(id);
  if (windowsNow) noteWindows(windowsNow.filter((win) => win.id !== id));
}
// Given back by the user, it is not taken again for its tab: only for a press. One
// that went to another panel is, when they come to its tab the next time (follow).
function noteReturned(id, reason) {
  holding.delete(id);
  away.set(id, reason === 'hidden' ? 'yield' : reason);
}

function heard(message) {
  if (message.from && !(shown && message.from === shown.id)) { heardAside(message); return; }
  if (message.type === 'output' && held) {
    held.push(message.data);
    if (!paused.el.isConnected) byId('rows').append(paused.el);
    return;
  }
  if (message.type === 'copy' || message.type === 'returned' || message.type === 'gone') {
    if (message.type !== 'copy') {
      if (message.type === 'gone' && live) kept.set('left', shown.id);
      if (commented) commented({ ok: false, error: 'The terminal was given back' });
      dropped();
    } else if (live) surface.renewed(false);
    release();
    arriving = [];
    toldWaiting = '';
  }
  if (message.type === 'returned' || message.type === 'gone') taking = false;
  if (message.type === 'returned') noteReturned(shown.id, message.reason);
  if (message.type === 'windows') {
    noteWindows(message.windows || []);
    if (message.why !== 'groups') chrome.tabs.query({}).then((tabs) => {
      tabsNow = tabs;
      if (message.why !== 'choose') { settle(message.url); return; }
      if (!otherAsked) return; // a session was chosen meanwhile, or another tab
      otherAsked = false;
      choosing = true;
      showChoices();
    });
  }
  else if (message.type === 'description') {
    described(shown.id, message);
    shown = known.get(shown.id);
    if (its === shown.id && shown.cli) { // a session begins there
      withTab(inFront.tab, shown);
      starting.delete(inFront.tab);
    }
    if (live) render(); else showName();
    if (shown.cli) front.cliRuns();
  }
  // Each after the output it came after, and the terminal's own arrival.
  else if (message.type === 'in-front') {
    terminal.write('', () => {
      toldFront = '';
      front.accept(message.state, message.picker);
    });
  }
  else if (message.type === 'front') terminal.write('', () => front.heard(message.name, message.payload));
  else if (message.type === 'go') { // the window has nothing left to show
    const { id } = shown;
    if (its === id) choose(windowOf(message.id));
    else take(windowOf(message.id), { quiet: true });
    letGo(id);
  }
  else if (message.type === 'waiting') arriving.push(message.comment);
  else if (message.type === 'elsewhere') setInWindow(message);
  else if (message.type === 'drop') surface.comments.discard({ focus: false });
  else if (message.type === 'commented') { if (commented) commented(message); }
  else if (message.type === 'pressable') { if (message.n === asks && answered) answered(message.cells); }
  else if (message.type === 'said') said(message);
  else if (message.type === 'copy') {
    // In the output's order: what came before the copy is read before it.
    terminal.write('\x1bc', () => terminal.resize(message.cols, message.rows));
  } else if (message.type === 'output') terminal.write(message.data);
  else if (message.type === 'links') {
    terminal.write('', () => { try { putLinks(terminal, message.links); } catch {} });
  } else if (message.type === 'widths') {
    terminal.write('', () => { try { putWidths(terminal, message.widths); } catch {} });
  } else if (message.type === 'open') openFor(message, shown.id);
  else if (message.type === 'come-forward') showSession(message, shown.id);
  else if (message.type === 'updated') refresh.updated(message.url);
  else if (message.type === 'close-tabs') closeTabs(shown.id, message);
  else if (message.type === 'sight') sightOf(shown.id, message.inSight);
  else if (message.type === 'copied') {
    terminal.write('', () => {
      const here = live; // copied anew: what waits is here, and newer than what came
      live = true;
      taking = false;
      render();
      lay();
      if (here) { surface.renewed(true); search.textMoved(); return; } // the keyboard is where it was
      if (!quietly && its === shown.id) {
        if (isCovered()) tookKeyboard = true; else terminal.focus(); // once the CLI is there
      }
      surface.accept(arriving);
    });
  } else if (message.type === 'returned') {
    if (message.reason === 'elsewhere' && onePanel.left()) return;
    render();
  } else if (message.type === 'gone') {
    windowGone(shown.id);
    if (its === shown.id) its = undefined;
    shown = null; // one that crashed is said to be gone at each list, which must not ask for the next
    list();
  }
}

byId('yield').addEventListener('click', () => post({ type: 'yield' }));

// ---- input ----

// The window's own terminal reads the same output and answers a CLI's questions
// about the terminal. An answer from here as well would be typed into the CLI.
for (const id of [
  { final: 'c' }, { prefix: '>', final: 'c' }, { prefix: '=', final: 'c' },
  { final: 'n' }, { prefix: '?', final: 'n' }, { prefix: '>', final: 'q' },
  { intermediates: '$', final: 'p' }, { prefix: '?', intermediates: '$', final: 'p' },
]) terminal.parser.registerCsiHandler(id, () => true);
for (const id of [4, 10, 11, 12]) terminal.parser.registerOscHandler(id, (data) => data.includes('?'));
terminal.parser.registerDcsHandler({ intermediates: '$', final: 'q' }, () => true);
// A CLI's own copy: the window cannot write the clipboard from behind Chrome.
terminal.parser.registerOscHandler(52, (data) => {
  const payload = data.slice(data.indexOf(';') + 1);
  if (payload === '?' || !live) return true;
  try {
    const text = new TextDecoder().decode(Uint8Array.from(atob(payload), (c) => c.charCodeAt(0)));
    if (text) navigator.clipboard.writeText(text).catch(() => {});
  } catch {}
  return true;
});

const FOCUS_RE = /^\x1b\[[IO]$/; // a CLI that asked is told of the focus
terminal.onData((data) => {
  if (!live || isCovered()) return;
  post({ type: 'input', data });
  if (!FOCUS_RE.test(data)) beside(false);
});
terminal.attachCustomKeyEventHandler((event) => {
  // Left to the browser: xterm takes text from its own field, and an image is below.
  const chord = platform === 'darwin' ? event.metaKey : event.ctrlKey;
  if (chord && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'v') return false;
  const proceed = handleTerminalKeydown({
    event, terminal, platform,
    searchState: search.state,
    openSearchBar: search.open,
    closeSearchBar: search.close,
    writeClipboardText: (text) => navigator.clipboard.writeText(text),
  });
  const altArrow = proceed && altArrowInput(event, platform);
  if (!altArrow) return proceed;
  event.preventDefault();
  terminal.input(altArrow, true);
  return false;
});

// An image goes to the window, which saves it and has its path typed, as for one
// pasted there. Text that comes with it is what is meant, there too.
document.addEventListener('paste', (event) => {
  if (!live || isCovered() || event.target.closest('input') || !event.clipboardData) return;
  if (event.target.closest('textarea') && event.target !== terminal.textarea) return;
  const image = [...event.clipboardData.files].find(({ type }) => type.startsWith('image/'));
  if (!image || event.clipboardData.getData('text/plain')) return;
  event.preventDefault();
  event.stopPropagation();
  if (image.size > LARGEST_IMAGE) { said({ text: 'This image is too large to paste' }); return; }
  const { id } = shown;
  const reader = new FileReader();
  reader.onload = () => send({ type: 'image', data: reader.result.slice(reader.result.indexOf(',') + 1), to: id });
  reader.readAsDataURL(image);
}, true);

// ---- the grid in the panel ----

const palette = paletteOf(TERMINAL_THEME);
const cellSize = () => {
  const dims = terminal._core && terminal._core._renderService && terminal._core._renderService.dimensions;
  return dims ? dims.css.cell : { width: 0, height: 0 };
};
// The width a character has in the font, to space the drawn rows on the grid.
const glyph = (() => {
  const context = document.createElement('canvas').getContext('2d');
  context.font = `${FONT_SIZE}px ${TERMINAL_FONT}`;
  return context.measureText('W').width;
})();

function lay() {
  const cell = cellSize();
  if (!cell.height) return;
  const holds = Math.floor(room.clientHeight / cell.height);
  const below = emptyRowsBelow(terminal, Math.min(holds, terminal.rows));
  grid.style.height = `${terminal.rows * cell.height}px`;
  grid.style.bottom = `${-below * cell.height}px`;
  surface.moved();
  const count = Math.max(0, holds - terminal.rows);
  above.hidden = !count;
  if (!count) return;
  above.style.bottom = `${terminal.rows * cell.height}px`;
  above.style.font = `${FONT_SIZE}px ${TERMINAL_FONT}`;
  above.style.lineHeight = `${cell.height}px`;
  above.style.height = `${count * cell.height}px`;
  above.style.letterSpacing = `${cell.width - glyph}px`;
  above.style.setProperty('--cell-w', `${cell.width}px`);
  const from = terminal.buffer.active.viewportY - count;
  const rows = rowsHtml(terminal, from, count, palette, undefined, surface.marks(from, from + count - 1));
  while (above.children.length > count) above.lastChild.remove();
  while (above.children.length < count) {
    const row = document.createElement('div');
    row.style.height = `${cell.height}px`;
    above.append(row);
  }
  rows.forEach((html, index) => {
    const row = above.children[index];
    if (row.drawn !== html) { row.innerHTML = html; row.drawn = html; }
  });
}
let laying = 0;
const layNext = () => { if (!laying) laying = requestAnimationFrame(() => { laying = 0; lay(); }); };
terminal.onRender(layNext);
terminal.onScroll(layNext);
terminal.onSelectionChange(layNext);
above.addEventListener('wheel', (event) => {
  const { height } = cellSize();
  if (height) terminal.scrollLines(Math.trunc(event.deltaY / height) || Math.sign(event.deltaY));
}, { passive: true });

// What stands in front of the terminal, and the search, begin below the bar and the rows.
const overRows = byId('rows');
const overTerminal = new ResizeObserver(() => {
  document.body.style.setProperty('--at-front-top', `${overRows.offsetTop + overRows.offsetHeight}px`);
});
for (const one of [byId('bar'), overRows]) overTerminal.observe(one);

let resized = 0;
new ResizeObserver(() => {
  layNext();
  clearTimeout(resized);
  resized = setTimeout(() => {
    if (live && columns() !== terminal.cols) post({ type: 'take', cols: columns() });
  }, RESIZED_MS);
}).observe(room);

const surface = createSurface({
  terminal, room, cellSize, hold, release, resume, waitingChanged,
  isHeld: () => !!held,
  redraw: layNext,
  isLive: () => live,
  darwin: platform === 'darwin',
  openLink: pressLink,
  ask: askWindow,
  press: pressInWindow,
  pressOff,
  more: search.marks,
  send: sendComment,
  others: () => inWindow,
  elsewhere: (act) => post({ type: 'elsewhere', act }),
});
const pageComments = createPageComments({
  comments: surface.comments,
  dark: theme.isDark(),
  isLive: isHere,
  used,
  onPage: () => post({ type: 'used', page: true }),
  sent: (url) => beside(true, url),
  left: (tab) => refresh.left(tab),
});

tabsWere(JSON.parse(kept.get('tabs') || '[]'));
const [started, chosen] = JSON.parse(kept.get('starts') || '[[],[]]');
for (const [tab, one] of started) starting.set(tab, one);
for (const [tab, folder] of chosen) startIn.set(tab, folder);
for (const name of ['tabs', 'starts']) kept.set(name, '');
let before = null; // the window whose terminal the panel of another Chrome window had
const onePanel = createOnePanel({
  state: () => {
    groups.stop(); // the panel that asks goes on with them
    return { shown: live || taking ? shown.id : null, tabs: sessionsByTab() };
  },
});
Promise.all([
  onePanel.take().then((had) => {
    if (!had) return;
    before = had.shown;
    tabsWere(had.tabs);
  }).then(() => groups.start()),
  tabInFront().then((now) => { inFront = now; theme.look(now.tab); }),
]).catch((error) => console.warn('[panel]', error)).then(list);
