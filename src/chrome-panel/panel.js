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
import { isWith, whosePage } from '../panel/whose-page';
import { PAGE_CLIS, pageToStart } from '../page-launch';
import { createOpenedFrom } from '../panel/opened-from';
import { altArrowInput, handleTerminalKeydown } from '../terminal-keyboard';
import { emptyRowsBelow } from '../terminal-dock';
import { paletteOf, rowsHtml } from '../terminal-rows';
import { TERMINAL_FONT, TERMINAL_THEME } from '../terminal-theme';
import { createPausedPill } from '../paused-pill';
import { toast } from '../comment-ui';
import { piecer } from '../panel/wire';
import { createSearch } from '../search';
import { isFindShortcut } from '../search-shortcut';
import { createSessionFront } from '../session-front';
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
const LINK_MS = 120000; // a panel opened this soon after a link was is for that link
const FOLLOW_MS = 350; // a tab passed on the way to another is not gone to
const USED_MS = 5000; // the window hears this often, at most, that it is in use
const SAID_MS = 4000;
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

window.agentTermPanel = { terminal }; // for tests

let port = null;
let shown = null; // the window whose terminal this is, or was last
let live = false; // the terminal is here
let taking = false; // or has been asked for
let quietly = false; // and the keyboard is left where it is
let choosing = false; // the list of sessions is over the terminal
const away = new Set(); // the sessions given back to AgentTerm
let looking = 0; // asks again while the list of windows is shown
let listed = ''; // what that list shows

const send = (message) => { if (port) port.postMessage(message); }; // to the helper, or the window it names
const post = (message) => { if (shown) send({ ...message, to: shown.id }); };

// ---- what is on the panel ----

function sheet(build) {
  const el = byId('sheet');
  el.replaceChildren();
  if (build) build(el);
  document.body.classList.toggle('sheet', !!build);
  byId('yield').disabled = !!build; // nothing here to give back
  listed = '';
  choosing = false;
}
function words(el, text) {
  const p = document.createElement('p');
  p.textContent = text;
  el.append(p);
}
function press(el, text, small, onPress) {
  const button = document.createElement('button');
  button.textContent = text;
  if (small) {
    const more = document.createElement('small');
    more.textContent = small;
    button.append(more);
  }
  button.addEventListener('click', onPress);
  el.append(button);
}
function showName() {
  byId('title').textContent = shown ? nameOf(shown) : 'AgentTerm';
  byId('title').title = shown ? nameOf(shown) : '';
}
const folderName = (folder) => folder.split(/[\\/]/).filter(Boolean).pop() || folder;
const nameOf = (win) => win.title || win.cli || (win.cwd ? folderName(win.cwd) : '') || 'Terminal';

// A panel just opened goes to the session of the page in front, or the one the
// panel of another Chrome window had, or the window a link was just opened from,
// or the one window there is, or the first to come. Kept for as long as the panel
// is open, through a page loaded again (isUpdated).
const kept = {
  get: (name) => sessionStorage.getItem(name),
  set: (name, value) => (value ? sessionStorage.setItem(name, value) : sessionStorage.removeItem(name)),
};

// AgentTerm writes the extension's folder at each start (src/panel/setup.js),
// so the code there may be newer than what is running here. The page is Chrome's
// to read again whenever it loads. The manifest and the background script are
// read when the extension is, and loading that closes the panel, which only a
// press can open: that one is asked for.
async function isUpdated() {
  const fromFolder = async (name) => (await fetch(chrome.runtime.getURL(name), { cache: 'no-store' })).text();
  const buildIn = (html) => (html.match(/<meta name="build" content="([^"]*)">/) || [])[1];
  try {
    const { version_name: version } = JSON.parse(await fromFolder('manifest.json'));
    if (version !== chrome.runtime.getManifest().version_name) {
      sheet((el) => {
        words(el, 'AgentTerm has a newer version of this panel. Loading it closes the panel: open it again from the toolbar.');
        press(el, 'Load it', '', () => chrome.runtime.reload());
      });
      return true;
    }
    const build = buildIn(await fromFolder('panel.html'));
    if (build && build !== document.querySelector('meta[name="build"]').content) {
      location.reload();
      return true;
    }
  } catch {} // the folder is being written, or is gone: what is here goes on
  return false;
}

async function showList(windows) {
  clearTimeout(looking);
  // A window closed under the panel for another to take its place, with its
  // session or for the next one: the panel goes there with it.
  const heir = kept.get('left') && windows.find((win) => String(win.replaces) === kept.get('left'));
  if (heir) { kept.set('next', heir.id); kept.set('left', ''); }
  if (live || taking || await isUpdated() || live || taking) return;
  const next = windows.find((win) => win.id === kept.get('next'));
  const own = whosePage(windows, { away, tab: sessionOf(inFront.tab, keyOf(inFront.url)) });
  const first = !kept.get('opened');
  if (windows.length) kept.set('opened', 'yes');
  kept.set('next', '');
  if (next) { take(next); return; }
  if (first && own && own.take) { withTab(inFront.tab, own.win); take(own.win); return; }
  const moved = first && windows.find((win) => win.id === before);
  if (moved) { take(moved); return; }
  if (first && windows.length) {
    const from = windows.reduce((a, b) => ((b.linkAt || 0) > (a.linkAt || 0) ? b : a));
    const linked = Date.now() - (from.linkAt || 0) < LINK_MS;
    if (linked && from.linkInChrome) withTab(inFront.tab, from); // whose address may have led on, as one that signs in
    if (windows.length === 1 || linked) { take(from); return; }
  }
  looking = setTimeout(list, LOOK_MS);
  const now = JSON.stringify(windows.map((win) => [win.id, nameOf(win), win.cwd, win.pages]));
  if (now === listed) return;
  byId('title').textContent = 'AgentTerm';
  byId('title').title = '';
  const tabs = await chrome.tabs.query({});
  if (live || taking) return;
  sheet((el) => {
    if (!windows.length) words(el, 'No AgentTerm window is open.');
    for (const win of windows) press(el, nameOf(win), about(win, tabs), () => choose(win));
  });
  listed = now;
}
// What a session is about: the pages it has open here, or else its folder.
function about(win, tabs) {
  const titles = (win.pages || []).map((url) => tabFor(url, tabs)).filter(Boolean)
    .map(({ id }) => tabs.find((tab) => tab.id === id).title);
  return [...new Set(titles)].join('\n') || win.cwd || '';
}
// The sessions over the terminal, which goes on under them.
async function showSessions(windows) {
  const tabs = await chrome.tabs.query({});
  if (!live) return;
  sheet((el) => {
    for (const win of windows) {
      const here = win.id === shown.id;
      press(el, nameOf(win) + (here ? ' (shown now)' : ''), about(win, tabs), () => { if (here) sheet(null); else choose(win); });
    }
    const from = windows.find(({ id }) => id === shown.id) || windows[0];
    if (startsOn(inFront.url).length) press(el, 'New session on this page', '', () => { sheet(null); showStart(from); });
    press(el, 'Cancel', '', () => sheet(null));
  });
  choosing = true;
}
byId('others').addEventListener('click', () => send({ type: 'list', why: 'choose' }));
document.addEventListener('keydown', (event) => {
  if (!choosing || event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  sheet(null);
  terminal.focus();
}, true);

// ---- the page in front ----

// The panel is its Chrome window's, the only one with a panel (one-panel.js), and
// stays when the tab changes. The session
// goes with the page: the windows are asked whose it is (panel/pages.js). Where
// a link led on to a page that is no session's, it goes with the tab.
let nearAt = Date.now(); // when this Chrome window was used last
let inFront = { tab: null, url: '' }; // the tab in front, and its address
let following = 0;
let besideTold = ''; // the page and session last said to go together
const declined = new Set(); // pages whose offer was closed
const noStart = new Set(); // tabs whose offer of a new session was closed, or passed over
let start = null; // that offer, while it is there: its tab, and the window it would start from
const tabSessions = new Map(); // by tab, the session ({ id, session }) at each page it was on, the last one last
const whose = createRow(byId('whose'));
const theme = createTheme({ changed: (dark) => pageComments.lookIs(dark) });

const keyOf = (url) => (pageOf(url) || {}).key || null;
function withTab(tab, win, key = keyOf(inFront.url)) {
  if (tab === null || !win) return;
  const pages = tabSessions.get(tab) || new Map();
  pages.delete(key);
  tabSessions.set(tab, pages.set(key, { id: win.id, session: win.session ?? null }));
  groups.soon();
}
// On the way back to a page, the one it was with there.
function sessionOf(tab, key) {
  const pages = tabSessions.get(tab);
  return (pages && (pages.get(key) || [...pages.values()].pop())) || null;
}

// The tabs of a session are in a group of its own (tab-groups.js).
let windowsNow = null; // what each AgentTerm window last said of itself
function noteWindows(windows) {
  const facts = (all) => JSON.stringify((all || []).map(({ id, session, title, tile }) => [id, session, title, tile]).sort());
  const changed = !windowsNow || facts(windows) !== facts(windowsNow);
  windowsNow = windows;
  if (changed) groups.soon();
}
const urlOf = (tab) => tab.pendingUrl || tab.url || '';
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
  ask: () => send({ type: 'list', why: 'groups', url: inFront.url }),
});
async function tabInFront() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return { tab: tab ? tab.id : null, url: (tab && (tab.pendingUrl || tab.url)) || '' };
}
function askWhose() {
  clearTimeout(following);
  if (keyOf(inFront.url)) following = setTimeout(() => send({ type: 'list', why: 'follow', url: inFront.url }), FOLLOW_MS);
}
const lookAtPage = (tab) => { theme.look(tab); pageComments.look(tab); };
async function follow() {
  const was = inFront;
  inFront = await tabInFront();
  if (inFront.tab === was.tab && keyOf(inFront.url) === keyOf(was.url)) return; // another place in the page
  besideTold = '';
  start = null;
  whose.hide();
  askWhose();
  lookAtPage(inFront.tab);
}
function showWhose(windows, url) {
  const key = keyOf(url);
  if (key !== keyOf(inFront.url) || choosing) return;
  if (commented) { askWhose(); return; } // its answer comes first
  const current = shown && (live || taking || away.has(shown.id)) ? shown.id : null;
  const tab = sessionOf(inFront.tab, key);
  const found = whosePage(windows, { current, away, tab });
  if (!found) {
    const here = windows.find(({ id }) => id === current);
    if (here && ((here.page && here.page.at) || (tab && isWith(tab, here)))) withTab(inFront.tab, here);
    offerStart(windows, here || windows[0], tab, url);
    return;
  }
  if (found.take) {
    withTab(inFront.tab, found.win);
    take(found.win, { quiet: true });
    return;
  }
  if (declined.has(key)) return;
  start = null;
  whose.show(`This page is from: ${nameOf(found.win)}`, {
    buttons: [['Switch', () => choose(found.win)]],
    onClose: () => declined.add(key),
  });
}
// A page no session has yet, as one opened from a chat: one press starts a session on
// it. That is in the shell that is shown, or else in the folder a session was used in
// last; for another folder, or a session without the page, there is the picker, and
// the shell behind it. Closed once, or gone past by going on with the session shown,
// it is not offered again in that tab, where one page follows another. The list of
// sessions still has it.
const startsOn = (url) => PAGE_CLIS.filter((cli) => pageToStart({ cli, url }));
function offerStart(windows, from, tab, url) {
  if (!from || !startsOn(url).length || noStart.has(inFront.tab)) return;
  if (!windows.some((win) => !win.shell && (win.page || (tab && isWith(tab, win))))) showStart(from);
}
function showStart(from) {
  start = { tab: inFront.tab, from };
  const folder = folderName(from.shell || from.startsIn || from.cwd || '');
  whose.show('New session on this page', {
    note: folder && `in ${folder}`,
    buttons: [
      ...startsOn(inFront.url).map((cli) => [cli, () => startOnPage(cli, from)]),
      ...(from.shell ? [] : [['picker', () => startOnPage(null, from)]]),
    ],
    onClose: passStart,
  });
}
function passStart() {
  if (!start) return;
  noStart.add(start.tab);
  start = null;
  whose.hide();
}
// cli: null opens the picker of a new window beside the page, which offers it still.
async function startOnPage(cli, win) {
  if (cli) passStart();
  else noStart.delete(inFront.tab);
  const { title } = await chrome.tabs.get(inFront.tab);
  toast(cli ? `Starting ${cli}…` : 'Opening the picker…', { dwell: SAID_MS });
  send({ type: 'connect', id: win.id });
  send({ type: 'start', cli, url: inFront.url, title, to: win.id });
}
// The session shown and the page go together: by the user's choice, or because
// they type in it here, which counts if the page is in the conversation.
function beside(chosen, url = inFront.url) {
  const now = `${shown.id} ${keyOf(url)}`;
  if (!keyOf(url) || (!chosen && now === besideTold)) return;
  if (url === inFront.url) {
    besideTold = now;
    if (chosen) passStart();
  }
  post({ type: 'beside', url, chosen });
  if (!chosen) askWhose(); // whether it counted
}
function choose(win) {
  take(win);
  beside(true);
  withTab(inFront.tab, win);
}
chrome.windows.getCurrent().then(({ id: mine }) => {
  chrome.tabs.onActivated.addListener(({ windowId }) => { if (windowId === mine) follow(); });
  chrome.tabs.onUpdated.addListener((id, { url, status }, tab) => {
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
chrome.tabs.onRemoved.addListener((id) => tabSessions.delete(id));

// ---- links ----

// The page beside the panel: the tab that has it, or a new one next to the one in
// front, or to the session's own if that is another's. A tab of another Chrome window comes over as it is, with what was being
// written in it. One that is pinned has its place there, and stays.
async function openLink(url, win) {
  const tabs = await chrome.tabs.query({ currentWindow: true });
  const front = tabs.find((one) => one.active);
  const next = await groups.indexFor((windowsNow || []).find(({ id }) => id === win.id)?.session ?? win.session ?? null, tabs, front);
  const tab = tabFor(url, tabs) || await bringTab(url, front, next);
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true, ...(tab.url ? { url: tab.url } : {}) });
    return tab.id;
  }
  return (await chrome.tabs.create({ url, active: true, ...(front ? { index: next, openerTabId: front.id } : {}) })).id;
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
// Chrome window comes to the front on its tab, with the terminal beside it.
async function comeForward(id, toTab) {
  const answer = (ok) => send({ type: 'opened', ok, to: id });
  const win = known.get(id) || { id };
  try {
    await toTab(win);
    const { id: mine, state } = await chrome.windows.getCurrent();
    await chrome.windows.update(mine, { focused: true, ...(state === 'minimized' ? { state: 'normal' } : {}) });
  } catch {
    answer(false);
    return;
  }
  answer(true);
  if (!live || shown.id !== id) take(win);
}
const openFor = (url, id) => comeForward(id, async (win) => withTab(await openLink(url, win), win, keyOf(url)));

// Of the tabs the session was with, or that have a page of its own, the one last
// in front. None: the tab in front stays.
async function showSession(urls, id) {
  const own = new Set(urls.map(keyOf));
  const keyIn = (tab) => keyOf(tab.pendingUrl || tab.url);
  let its = null;
  await comeForward(id, async (win) => {
    const tabs = (await chrome.tabs.query({ currentWindow: true })).filter((tab) => {
      const session = sessionOf(tab.id, keyIn(tab));
      return session ? isWith(session, win) : own.has(keyIn(tab));
    });
    if (!tabs.length) return;
    its = tabs.reduce((a, b) => ((b.lastAccessed || 0) > (a.lastAccessed || 0) ? b : a));
    withTab(its.id, win, keyIn(its));
    await chrome.tabs.update(its.id, { active: true });
  });
  // A page can be another session's own as well: it is this one's now.
  if (its && own.has(keyIn(its)) && shown && shown.id === id) beside(true, its.pendingUrl || its.url);
}

const refresh = createRefresh({
  row: createRow(byId('updated')),
  accessRow: createRow(byId('access')),
  say: (text) => toast(text, { dwell: SAID_MS }),
  isWriting: (tab) => pageComments.isWriting(tab),
});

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
    away.clear();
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
// quiet: not by a press here, so the keyboard stays where it is.
function take(win, { quiet = false } = {}) {
  clearTimeout(looking);
  kept.set('left', '');
  start = null;
  whose.hide();
  away.delete(win.id);
  if (taking && shown.id === win.id) return;
  if ((live || taking) && shown.id !== win.id) { // the other window has what waited
    post({ type: 'park' });
    if (commented) commented({ ok: false, error: 'Another session is shown' });
    dropped();
  }
  taking = true;
  quietly = quiet;
  shown = win;
  known.set(win.id, win);
  showName();
  send({ type: 'connect', id: win.id });
  post({ type: 'take', cols: columns() });
  askWhose(); // it may be no session's, and this one's to start on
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
  if (!live || choosing || !isFindShortcut(event, platform)) return;
  const field = event.target.closest('input, textarea');
  if (field && field !== terminal.textarea && field.id !== 'search-input') return; // another's
  event.preventDefault(); // Chrome's own looks in the page
  event.stopPropagation();
  search.open();
}, true);

// ---- what stands in front of the terminal (session-front.js) ----

const act = (name) => (...args) => post({ type: 'act', name, args });
window.pty = {
  platform,
  ...Object.fromEntries(['pickerPick', 'pickerBringForward', 'pickerStartNew', 'pickerClose', 'cancelResumeIntercept',
    'startHiddenPromptSearch', 'cancelHiddenPromptSearch', 'restartOnCurrentCode'].map((name) => [name, act(name)])),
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
// The picker again, while no CLI runs. With one running the chord is its own.
document.addEventListener('keydown', (event) => {
  const chord = (event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 's';
  if (!chord || !live || shown.cli) return;
  event.preventDefault();
  event.stopPropagation();
  act('reopenPicker')();
}, true);
// The window is in use while its terminal is, and is not put away.
let usedAt = 0;
function used() {
  if (!live || Date.now() - usedAt < USED_MS) return;
  usedAt = Date.now();
  post({ type: 'used' });
}
for (const name of ['keydown', 'pointerdown', 'wheel']) document.addEventListener(name, used, { capture: true, passive: true });

// From a window whose terminal is not the one shown.
function heardAside(message) {
  const { type, from } = message;
  if (type === 'open') openFor(message.url, from);
  else if (type === 'come-forward') showSession(message.pages, from);
  else if (type === 'updated') refresh.updated(message.url);
  else if (type === 'gone') windowGone(from);
  else if (type === 'returned') noteReturned(from, message.reason);
  else if (type === 'description') described(from, message);
}
function described(id, { title, tile, hue, cli, cwd, session, shell }) {
  const now = { title, tile, hue, cli, cwd, session, shell };
  known.set(id, { ...known.get(id), ...now });
  if (windowsNow) noteWindows(windowsNow.map((win) => (win.id === id ? { ...win, ...now } : win)));
}
function windowGone(id) {
  known.delete(id);
  if (windowsNow) noteWindows(windowsNow.filter((win) => win.id !== id));
}
// Given back by the user, it is not taken again for a page: only for a press.
function noteReturned(id, reason) {
  if (reason !== 'elsewhere') away.add(id);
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
    if (message.why === 'groups') return;
    if (message.why === 'follow') showWhose(message.windows, message.url);
    else if (message.why === 'choose') showSessions(message.windows);
    else showList(message.windows || []);
  }
  else if (message.type === 'description') {
    described(shown.id, message);
    shown = known.get(shown.id);
    const { cli } = shown;
    if (start && start.from.id === shown.id) showStart(shown);
    showName();
    if (cli) front.cliRuns();
  }
  // Each after the output it came after, and the terminal's own arrival.
  else if (message.type === 'in-front') terminal.write('', () => { toldFront = ''; front.accept(message.state, message.picker); });
  else if (message.type === 'front') terminal.write('', () => front.heard(message.name, message.payload));
  else if (message.type === 'go') { // the window has nothing left to show
    const { id } = shown;
    take({ id: message.id });
    send({ type: 'leave', id });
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
  } else if (message.type === 'open') openFor(message.url, shown.id);
  else if (message.type === 'come-forward') showSession(message.pages, shown.id);
  else if (message.type === 'updated') refresh.updated(message.url);
  else if (message.type === 'copied') {
    terminal.write('', () => {
      const here = live; // copied anew: what waits is here, and newer than what came
      live = true;
      taking = false;
      sheet(null);
      lay();
      if (here) { surface.renewed(true); search.textMoved(); return; } // the keyboard is where it was
      if (!quietly) terminal.focus();
      surface.accept(arriving);
      pageComments.look(inFront.tab);
    });
  } else if (message.type === 'returned') {
    if (message.reason === 'elsewhere' && onePanel.left()) return;
    sheet((el) => {
      words(el, message.reason === 'elsewhere' ? 'This terminal is in another panel.' : 'This terminal is in AgentTerm.');
      press(el, 'Take back', '', () => {
        kept.set('next', shown.id); // for the page that is loaded in this one's place, if it is
        list();
      });
      press(el, 'Another terminal', '', list);
    });
  } else if (message.type === 'gone') {
    windowGone(shown.id);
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
  if (!live) return;
  post({ type: 'input', data });
  if (!FOCUS_RE.test(data)) beside(false);
  if (data === '\r' && !shown.shell) passStart();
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
  if (!live || event.target.closest('input') || !event.clipboardData) return;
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

// What stands in front of the terminal, and the search, begin below the rows.
const overRows = byId('rows');
new ResizeObserver(() => {
  document.body.style.setProperty('--at-front-top', `${overRows.offsetTop + overRows.offsetHeight}px`);
}).observe(overRows);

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
  isLive: () => live,
  used,
  sent: (url) => beside(true, url),
  left: (tab) => refresh.left(tab),
});

let before = null; // the window whose terminal the panel of another Chrome window had
const onePanel = createOnePanel({
  state: () => {
    groups.stop(); // the panel that asks goes on with them
    return { shown: live || taking ? shown.id : null, tabs: [...tabSessions].map(([tab, pages]) => [tab, [...pages]]) };
  },
});
Promise.all([
  onePanel.take().then((had) => {
    if (!had) return;
    before = had.shown;
    for (const [tab, pages] of had.tabs) tabSessions.set(tab, new Map(pages));
  }).then(() => groups.start()),
  tabInFront().then((now) => { inFront = now; theme.look(now.tab); }),
]).catch((error) => console.warn('[panel]', error)).then(list);
