// The Chrome side panel: an AgentTerm window's terminal beside the page.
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
import { tabFor } from '../panel/page-match';
import { altArrowInput, handleTerminalKeydown } from '../terminal-keyboard';
import { emptyRowsBelow } from '../terminal-dock';
import { paletteOf, rowsHtml } from '../terminal-rows';
import { TERMINAL_FONT, TERMINAL_THEME } from '../terminal-theme';
import { createPausePill } from '../terminal-comments';
import { toast } from '../comment-ui';
import { piecer } from '../panel/wire';
import { createSessionFront } from '../session-front';
import { createRefresh } from './refresh';
import { createSurface } from './surface';

const HOST = 'com.agentterm.panel';
const FONT_SIZE = 13; // some forty columns in the narrowest panel Chrome allows
const LOOK_MS = 1500;
const LINK_MS = 120000; // a panel opened this soon after a link was is for that link
const USED_MS = 5000; // the window hears this often, at most, that it is in use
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
  allowProposedApi: true,
  // surface.js opens links. This is for a program that has the mouse.
  linkHandler: { activate: (event, url) => { if (event.button === 0) pressLink(url); } },
  theme: TERMINAL_THEME,
});
const fit = new FitAddon();
terminal.loadAddon(fit);
terminal.open(grid);

window.agentTermPanel = { terminal }; // for tests

let port = null;
let shown = null; // the window whose terminal this is, or was last
let live = false; // the terminal is here
let taking = false; // or has been asked for
let looking = 0; // asks again while the list of windows is shown
let listed = ''; // what that list shows

const post = (message) => { if (port) port.postMessage(message); };

// ---- what is on the panel ----

function sheet(build) {
  const el = byId('sheet');
  el.replaceChildren();
  if (build) build(el);
  document.body.classList.toggle('sheet', !!build);
  byId('yield').disabled = !!build; // nothing here to give back
  listed = '';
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
const nameOf = (win) => win.title || win.cli || (win.cwd ? win.cwd.split(/[\\/]/).filter(Boolean).pop() : '') || 'Terminal';

// A panel just opened goes to the window a link was just opened from, or the one
// window there is, or the first to come. Kept for as long as the panel is open,
// through a page loaded again (isUpdated).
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
  const first = !kept.get('opened');
  if (windows.length) kept.set('opened', 'yes');
  kept.set('next', '');
  if (next) { take(next); return; }
  if (first && windows.length) {
    const from = windows.reduce((a, b) => ((b.linkAt || 0) > (a.linkAt || 0) ? b : a));
    if (windows.length === 1 || Date.now() - (from.linkAt || 0) < LINK_MS) { take(from); return; }
  }
  looking = setTimeout(list, LOOK_MS);
  const now = JSON.stringify(windows.map((win) => [win.id, nameOf(win), win.cwd]));
  if (now === listed) return;
  byId('title').textContent = 'AgentTerm';
  byId('title').title = '';
  sheet((el) => {
    if (!windows.length) words(el, 'No AgentTerm window is open.');
    for (const win of windows) press(el, nameOf(win), win.cwd || '', () => take(win));
  });
  listed = now;
}

// ---- links ----

// The page beside the panel: the tab of this window that has it, or a new one
// next to the one in front.
async function openLink(url) {
  const tabs = await chrome.tabs.query({ currentWindow: true });
  const tab = tabFor(url, tabs);
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true, ...(tab.url ? { url: tab.url } : {}) });
    return;
  }
  const front = tabs.find((one) => one.active);
  await chrome.tabs.create({ url, active: true, ...(front ? { index: front.index + 1, openerTabId: front.id } : {}) });
}
function pressLink(url) {
  openLink(url).catch((error) => console.warn('[links]', url, error));
}
// A link clicked in AgentTerm: the terminal comes with it.
async function openFor(url) {
  try {
    await openLink(url);
    const { id, state } = await chrome.windows.getCurrent();
    await chrome.windows.update(id, { focused: true, ...(state === 'minimized' ? { state: 'normal' } : {}) });
  } catch {
    post({ type: 'opened', ok: false });
    return;
  }
  post({ type: 'opened', ok: true });
  if (!live) post({ type: 'take', cols: columns() });
}

const pageUpdated = createRefresh({ row: byId('updated') });

// ---- the helper ----

function list() {
  if (!port) connect();
  post({ type: 'list' });
}
function connect() {
  port = chrome.runtime.connectNative(HOST);
  port.onMessage.addListener(piecer(heard));
  port.onDisconnect.addListener(() => {
    const why = chrome.runtime.lastError && chrome.runtime.lastError.message;
    port = null;
    live = false;
    taking = false;
    surface.drop();
    front.clear();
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
function take(win) {
  clearTimeout(looking);
  kept.set('left', '');
  if (live && shown.id !== win.id) { // the other window has what waited
    live = false;
    surface.drop();
    front.clear();
  }
  taking = true;
  shown = win;
  showName();
  post({ type: 'connect', id: win.id });
  post({ type: 'take', cols: columns() });
}

// Output held back while a passage is being read for a comment (surface.js).
let held = null;
const pausePill = createPausePill(() => surface.letGo(), 'Esc');
const hold = () => { if (!held) held = []; };
function release() {
  if (!held) return;
  const pieces = held;
  held = null;
  pausePill.hide();
  for (const data of pieces) terminal.write(data);
}

// The comments not sent, told to the window whenever they change: it has them
// again when the terminal goes back, whatever ends this panel.
let toldWaiting = '';
function waitingChanged(say) {
  if (!live) return;
  const comments = say();
  const now = JSON.stringify(comments);
  if (now === toldWaiting) return;
  toldWaiting = now;
  post({ type: 'waiting', comments });
}
let arriving = []; // the window's, on their way here with the terminal

let commented = null; // called with the answer to the comment sent
function sendComment(text, { toPrompt }) {
  if (!live) return Promise.resolve({ success: false, error: 'The terminal is in AgentTerm' });
  return new Promise((resolve) => {
    commented = ({ ok, error }) => { commented = null; resolve({ success: ok, error }); };
    post({ type: 'comment', text, toPrompt });
  });
}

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
  toast: (text) => toast(text, { dwell: 4000 }),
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
for (const name of ['keydown', 'pointerdown', 'wheel']) {
  document.addEventListener(name, () => {
    if (!live || Date.now() - usedAt < USED_MS) return;
    usedAt = Date.now();
    post({ type: 'used' });
  }, { capture: true, passive: true });
}

function heard(message) {
  if (message.type === 'output' && held) { held.push(message.data); pausePill.show(); return; }
  if (message.type === 'copy' || message.type === 'returned' || message.type === 'gone') {
    if (message.type !== 'copy') {
      if (message.type === 'gone' && live) kept.set('left', shown.id);
      live = false;
      front.clear();
      if (commented) commented({ ok: false, error: 'The terminal was given back' });
      surface.drop();
    } else if (live) surface.renewed(false);
    release();
    arriving = [];
    toldWaiting = '';
  }
  if (message.type === 'returned' || message.type === 'gone') taking = false;
  if (message.type === 'windows') showList(message.windows || []);
  else if (message.type === 'description') {
    const { title, cli, cwd } = message;
    shown = { ...shown, title, cli, cwd };
    showName();
    if (cli) front.cliRuns();
  }
  // Each after the output it came after, and the terminal's own arrival.
  else if (message.type === 'in-front') terminal.write('', () => { toldFront = ''; front.accept(message.state, message.picker); });
  else if (message.type === 'front') terminal.write('', () => front.heard(message.name, message.payload));
  else if (message.type === 'go') take({ id: message.id });
  else if (message.type === 'waiting') arriving.push(message.comment);
  else if (message.type === 'commented') { if (commented) commented(message); }
  else if (message.type === 'copy') {
    // In the output's order: what came before the copy is read before it.
    terminal.write('\x1bc', () => terminal.resize(message.cols, message.rows));
  } else if (message.type === 'output') terminal.write(message.data);
  else if (message.type === 'links') {
    terminal.write('', () => { try { putLinks(terminal, message.links); } catch {} });
  } else if (message.type === 'open') openFor(message.url);
  else if (message.type === 'updated') pageUpdated(message.url);
  else if (message.type === 'copied') {
    terminal.write('', () => {
      const here = live; // copied anew: what waits is here, and newer than what came
      live = true;
      taking = false;
      sheet(null);
      lay();
      if (here) { surface.renewed(true); return; } // the keyboard is where it was
      terminal.focus();
      surface.accept(arriving);
    });
  } else if (message.type === 'returned') {
    sheet((el) => {
      words(el, message.reason === 'elsewhere' ? 'This terminal is in another panel.' : 'This terminal is in AgentTerm.');
      press(el, 'Bring it here', '', () => {
        kept.set('next', shown.id); // for the page that is loaded in this one's place, if it is
        list();
      });
      press(el, 'Another terminal', '', list);
    });
  } else if (message.type === 'gone') {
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

terminal.onData((data) => { if (live) post({ type: 'input', data }); });
terminal.attachCustomKeyEventHandler((event) => {
  // Left to the browser, whose paste xterm takes from its own field.
  const chord = platform === 'darwin' ? event.metaKey : event.ctrlKey;
  if (chord && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'v') return false;
  const proceed = handleTerminalKeydown({
    event, terminal, platform,
    searchState: null,
    openSearchBar: () => {},
    closeSearchBar: () => {},
    writeClipboardText: (text) => navigator.clipboard.writeText(text),
  });
  const altArrow = proceed && altArrowInput(event, platform);
  if (!altArrow) return proceed;
  event.preventDefault();
  terminal.input(altArrow, true);
  return false;
});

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

let resized = 0;
new ResizeObserver(() => {
  layNext();
  clearTimeout(resized);
  resized = setTimeout(() => {
    if (live && columns() !== terminal.cols) post({ type: 'take', cols: columns() });
  }, RESIZED_MS);
}).observe(room);

const surface = createSurface({
  terminal, room, cellSize, hold, release, waitingChanged,
  isHeld: () => !!held,
  redraw: layNext,
  isLive: () => live,
  darwin: platform === 'darwin',
  openLink: pressLink,
  send: sendComment,
});
list();
