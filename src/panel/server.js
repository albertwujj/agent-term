// An AgentTerm window's end of the Chrome panel: a local socket the helper
// (host.js) connects to, and who has the terminal.
//
// The shell and the window's own terminal stay here and go on reading every
// byte. What moves is the screen and the keyboard: a panel takes the terminal,
// gets a copy of it as it stands, and from there the same output the window
// gets, in the same order, on a grid of the same size. So the two never differ,
// and giving the terminal back moves nothing.
//
// The copy is made by the window's page (page.js), which is behind this process
// by whatever is still on its way there. Output since the take is kept here
// until the copy arrives with how much of it the copy already holds (`after`).
//
// Comments that wait to be sent are where the terminal is, and so is what stands
// in front of it: the picker, the bands and the notices (session-front.js). The
// panel says what it has whenever that changes, so they are here when it closes
// or crashes.
//
// A panel that goes on to another window's terminal leaves this one's in Chrome
// (`parked`): the grid stays as it is, so there is nothing for the CLI to print
// again on the way back, and the panel gets a new copy then.
//
// A link clicked in the window goes to the panel that had its terminal last, or
// else to the one whose Chrome window was used last (`near`), of those in several
// Chrome profiles: it opens the page beside itself and takes the terminal. So
// every open panel stays connected.
//
// Whoever connects can type into the shell, so the socket's folder is the
// user's alone, and a connection says the token in the endpoint file before
// anything else is heard.

const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { createPages } = require('./pages');
const { line, lineReader, parts } = require('./wire');

const LEAST_COLS = 20;
const MOST_COLS = 400;
const LINKS_AT_ONCE = 100; // well under what Chrome takes in one message
const keysOf = ({ keys }) => Object.fromEntries(['ctrlKey', 'metaKey', 'altKey'].map((name) => [name, !!(keys && keys[name])]));
const ICON_RE = /^data:image\/png;base64,[A-Za-z0-9+/=]*$/; // the window shows it, and loads nothing for it
const tabsIn = (tabs) => tabs.filter((tab) => tab && Number.isInteger(tab.id))
  .map(({ id, title, url, icon, pale }) => ({ id, title: String(title || ''), url: String(url || ''), icon: ICON_RE.test(icon) ? icon : '', pale: pale === true }));
const OPEN_MS = 2000; // a panel that has not opened the page by then will not

function createPanelServer({
  dir, platform = process.platform, pid = process.pid, describe, onTake, onInput, onComment, onReturn,
  onFront = () => {}, onMissed = () => {}, onUse = () => {}, onOver = () => {}, onPress = () => {}, onHelp = () => {}, onImage = () => false,
  onPark = () => {}, onWaiting = () => {}, onElsewhere = () => {}, onTabs = () => {}, onSelector = () => {}, onStart = () => {}, onResume = () => {}, onReopen = () => {}, startsIn = () => null, sessionId = () => null, browser = () => '', log = () => {},
}) {
  const pages = createPages({ dir: path.join(dir, 'pages'), sessionId, log });
  const token = crypto.randomBytes(24).toString('hex');
  const windowsDir = path.join(dir, 'windows');
  const endpoint = path.join(windowsDir, `${pid}.json`);
  const address = platform === 'win32'
    ? `\\\\.\\pipe\\agent-term-panel-${pid}-${crypto.randomBytes(8).toString('hex')}`
    : path.join(dir, `${pid}.sock`);
  const sockets = new Set();
  let owner = null; // { socket, cols, id, held, parked }: held is the output since the take, until the copy
  let toFront = null; // for a panel new to the terminal: what happened in front of it before it had the copy
  let inFront = null; // what the panel with the terminal has there; null until it got the window's
  let takes = 0;
  let last = null; // the socket of the panel that had the terminal last
  let asked = null; // the socket of the panel that was last asked to come forward (ask)
  let answered = null; // called with whether it did
  let tabsTold = null; // the panel asked for the window's tabs, and what is called with them (tabsAsked)
  let tabs = []; // the session's in the panel's Chrome window, { id, title, url, icon, pale }, the one in front last first
  let linkAt = 0; // when a link was last opened from this window
  let linkInChrome = false; // and whether Chrome got it, where no panel did
  let named = ''; // what `last` was told this window is
  let waiting = null; // the comments the panel with the terminal has; null until it got the window's
  let elsewhere = { count: 0, can: 0, name: '' }; // what waits in the window's document or review

  const send = (socket, message) => { if (!socket.destroyed) socket.write(line(message)); };
  const panels = () => [...sockets].filter((one) => one.near); // others only ask what window this is
  const nearest = () => last || panels().sort((a, b) => b.near - a.near)[0]; // that had the terminal last, or else was used last

  function setWaiting(comments) {
    waiting = comments;
    onWaiting(comments || []);
  }

  function usePage(url, how) {
    pages.used(url, how);
    pages.titled(tabs); // it may have been open before it was the session's
  }
  function setTabs(now) {
    if (!now.length && !tabs.length) return;
    tabs = now;
    pages.titled(tabs);
    onTabs(tabs);
  }

  // A session is picked, gets its first prompt or ends while a panel has it.
  function tellName() {
    pages.sync();
    if (!last) return;
    const { title, tile, hue, cli, cwd, session, shell, left } = describe();
    const name = JSON.stringify([title, tile, hue, cli, cwd, session, shell, left]);
    if (name === named) return;
    named = name;
    send(last, { type: 'description', title, tile, hue, cli, cwd, session, shell, left });
  }

  function take(socket, { cols }) {
    if (!Number.isInteger(cols) || cols < LEAST_COLS || cols > MOST_COLS) return;
    if (!describe().inSight) { send(socket, { type: 'returned', reason: 'hidden' }); return; } // it was hidden meanwhile
    if (owner && owner.socket !== socket) send(owner.socket, { type: 'returned', reason: 'elsewhere' });
    if (!owner || owner.socket !== socket) {
      toFront = [];
      setTabs([]);
    }
    takes += 1;
    last = socket;
    owner = { socket, cols, id: takes, held: [], parked: false };
    named = '';
    tellName();
    onTake({ id: owner.id, cols });
  }

  // A panel is to bring its Chrome forward, on a page or a session's tab:
  // whether it did.
  function ask(socket, message) {
    if (answered) answered(false);
    asked = socket;
    return new Promise((resolve) => {
      const timer = setTimeout(() => answered(false), OPEN_MS);
      answered = (ok) => {
        clearTimeout(timer);
        answered = null;
        resolve(ok);
      };
      send(socket, message);
    });
  }

  function tabsAsked({ now }) {
    const socket = nearest();
    if (!socket) return Promise.resolve([]);
    return new Promise((resolve) => {
      const done = (tabs) => { clearTimeout(timer); socket.off('close', gone); tabsTold = null; resolve(tabs); };
      const gone = () => done([]);
      const timer = setTimeout(gone, OPEN_MS); // a Chrome that hangs does not keep the window
      socket.on('close', gone);
      tabsTold = { by: socket, done };
      send(socket, { type: 'close-tabs', session: describe().session, now });
    });
  }

  // reason 'ended': the CLI was left.
  function giveBack(reason) {
    if (reason === 'ended') pages.clear();
    if (!owner) return;
    const { socket } = owner;
    owner = null;
    send(socket, { type: 'returned', reason });
    handBack(reason);
  }

  function handBack(reason) {
    const [comments, front, missed] = [waiting, inFront, toFront];
    setWaiting(null);
    setTabs([]);
    inFront = null;
    toFront = null;
    onReturn(reason, comments, front);
    for (const [name, payload] of missed || []) onMissed(name, payload);
  }

  function heard(socket, message) {
    if (!socket.known) {
      if (message.type === 'hello' && message.token === token) socket.known = true;
      else socket.destroy();
      return;
    }
    const mine = owner && owner.socket === socket;
    if (message.type === 'describe') {
      send(socket, { type: 'description', ...describe(), linkAt, linkInChrome, page: message.url ? pages.of(message.url) : null, pages: pages.recent(), startsIn: startsIn() });
    }
    else if (message.type === 'take') take(socket, message);
    else if (message.type === 'yield') { if (mine) giveBack('yield'); }
    else if (message.type === 'let-go') { // nothing of it is on a tab
      if (!mine) return;
      owner = null;
      handBack('closed');
    }
    else if (message.type === 'park') {
      if (!mine) return;
      owner.parked = true;
      owner.held = null;
      if (!toFront) toFront = [];
      onPark();
    }
    else if (message.type === 'beside') { // a choice can be for a session not shown: its tab was put in that one's group
      if ((mine || message.chosen === true) && typeof message.url === 'string') usePage(message.url, { chosen: message.chosen === true });
    }
    else if (message.type === 'input') { if (mine && typeof message.data === 'string') onInput(message.data); }
    else if (message.type === 'over') { if (mine) onOver({ n: message.n, spot: message.spot, keys: keysOf(message) }); }
    else if (message.type === 'press') { if (mine) onPress({ spot: message.spot, ms: message.ms, keys: keysOf(message) }); }
    else if (message.type === 'press-off') { if (mine) onPress(null); }
    else if (message.type === 'help') { if (mine) onHelp(message.name); }
    else if (message.type === 'selector') { if (mine) onSelector(); }
    else if (message.type === 'tabs') { if (mine && Array.isArray(message.tabs)) setTabs(tabsIn(message.tabs)); }
    else if (message.type === 'image') {
      if (mine && typeof message.data === 'string' && !onImage(message.data)) send(socket, { type: 'said', text: 'This image could not be pasted' });
    }
    else if (message.type === 'comment') {
      if (!mine || typeof message.text !== 'string') return;
      Promise.resolve(onComment(message.text, { toPrompt: message.toPrompt === true }))
        .then(({ ok, error }) => send(socket, { type: 'commented', ok, error }));
    }
    else if (message.type === 'waiting') { if (mine && Array.isArray(message.comments)) setWaiting(message.comments); }
    else if (message.type === 'elsewhere') { if (mine) onElsewhere(message.act); }
    else if (message.type === 'front') { if (mine && message.state) inFront = message.state; }
    else if (message.type === 'act') { if (mine && Array.isArray(message.args)) onFront(message.name, message.args); }
    else if (message.type === 'used') { if (mine || message.page) onUse({ page: message.page === true }); } // page: at a page of its, and not in the terminal
    else if (message.type === 'start') onStart(message); // from a panel that may have another window's terminal
    else if (message.type === 'resume') onResume(message);
    else if (message.type === 'reopen') onReopen(/^window:\d+:\d+$/.test(message.over) ? message.over : 'none');
    else if (message.type === 'tabs-closing') { if (tabsTold && tabsTold.by === socket && Array.isArray(message.tabs)) tabsTold.done(message.tabs); }
    else if (message.type === 'opened') { if (socket === asked && answered) answered(message.ok === true); }
    else if (message.type === 'near') { if (Number.isFinite(message.at)) socket.near = message.at; }
  }

  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.setEncoding('utf8');
    socket.on('data', lineReader((message) => heard(socket, message)));
    socket.on('error', () => {});
    socket.on('close', () => {
      sockets.delete(socket);
      if (last === socket) last = null;
      if (asked === socket && answered) answered(false);
      if (!owner || owner.socket !== socket) return;
      owner = null;
      handBack('closed');
    });
  });
  server.on('error', (err) => log(`[panel] socket failed: ${err && err.message}`));

  // What windows that crashed left behind, which every panel would go on trying.
  function sweep() {
    for (const name of fs.readdirSync(windowsDir)) {
      const other = Number((name.match(/^(\d+)\.json$/) || [])[1]);
      if (!other) continue;
      try { process.kill(other, 0); } catch ({ code }) {
        if (code !== 'ESRCH') continue; // it runs, and is not ours to ask
        fs.rmSync(path.join(windowsDir, name), { force: true });
        fs.rmSync(path.join(dir, `${other}.sock`), { force: true });
      }
    }
  }

  function listen() {
    fs.mkdirSync(windowsDir, { recursive: true, mode: 0o700 });
    try { sweep(); } catch (err) { log(`[panel] files left behind: ${err.message}`); }
    if (platform !== 'win32') {
      fs.chmodSync(dir, 0o700);
      fs.rmSync(address, { force: true }); // left by a process that had this pid and crashed
    }
    return new Promise((resolve) => {
      server.listen(address, () => {
        fs.writeFileSync(endpoint, JSON.stringify({ pid, address, token }), { mode: 0o600 });
        resolve();
      });
    });
  }

  return {
    listen,
    taken: () => !!owner,
    shown: () => !!owner && !owner.parked,
    // The terminal has the panel's width, and the panel has it all.
    settled: () => !!owner && !owner.parked && !owner.held,
    mentioned: pages.mentioned,
    output(data) {
      if (!owner || owner.parked) return;
      if (owner.held) owner.held.push(data);
      else for (const part of parts(data)) send(owner.socket, { type: 'output', data: part });
    },
    // Whether a panel has it. If not, the page is the caller's to open, and
    // linkAt tells a panel opened soon after whose terminal to take, and
    // linkInChrome that the tab in front is where the link led.
    // tab: the one it is for, where that is known. folder: no CLI runs here, and the
    // page comes without the terminal, for a session to be started on it in this folder.
    // title: the page's, where a session is started on it.
    open(url, { tab = null, folder = null, title = '' } = {}) {
      linkAt = Date.now();
      if (url && !folder) usePage(url, { chosen: true, title });
      const panel = nearest();
      linkInChrome = !panel && /chrom/i.test(browser());
      return panel ? ask(panel, { type: 'open', url, tab, folder }) : Promise.resolve(false);
    },
    // The tabs the session has there, while a panel has its terminal.
    tabs: () => (owner ? tabs : []),
    // Whether the panel with the terminal came to the front with it. tab: on that one of its.
    comeForward({ tab = null } = {}) {
      return owner ? ask(owner.socket, { type: 'come-forward', pages: pages.recent(Infinity), tab }) : Promise.resolve(false);
    },
    // This window closes, or is hidden: the tabs that can close with it, { id, title,
    // unsent }, and have them close.
    tabsToClose: () => tabsAsked({ now: false }),
    closeTabs: () => tabsAsked({ now: true }),
    // The window was hidden, or is back in sight. Tabs are only with one that is, and a
    // hidden one has its terminal.
    sightChanged() {
      const { inSight } = describe();
      for (const panel of panels()) send(panel, { type: 'sight', inSight });
      if (!inSight) giveBack('hidden');
    },
    // The agent changed a page: the panel beside it, with the terminal or not,
    // has the tab loaded again.
    pageUpdated(url) { if (last) send(last, { type: 'updated', url }); },
    // Whether a panel has the terminal, and so what stands in front of it.
    front(name, payload) {
      if (!owner) return false;
      if (toFront) toFront.push([name, payload]);
      else send(owner.socket, { type: 'front', name, payload });
      return true;
    },
    // To the panel that shows the terminal: what is under its pointer, or what
    // the window has to say.
    say(message) { if (owner && !owner.parked) send(owner.socket, message); },
    // What waits in the window's document or review, which a Send there takes too.
    tellElsewhere(what) {
      elsewhere = what;
      if (owner && !owner.held && !owner.parked) send(owner.socket, { type: 'elsewhere', ...elsewhere });
    },
    // The panel's comments were sent from the window, or taken back there.
    dropComments() {
      if (!owner) return;
      setWaiting([]);
      if (!owner.parked) send(owner.socket, { type: 'drop' });
    },
    // The panel with the terminal goes to another window's.
    go(id) { if (owner) send(owner.socket, { type: 'go', id: String(id) }); },
    copy({ id, cols, rows, data, after, links = [], widths = [], comments, front = null, picker = null }) {
      if (!owner || owner.id !== id || !owner.held) return; // taken again, or given back, meanwhile
      const later = owner.held.slice(after);
      owner.held = null;
      if (!waiting) setWaiting(comments || []);
      send(owner.socket, { type: 'copy', cols, rows });
      for (const part of parts(data)) send(owner.socket, { type: 'output', data: part });
      for (let i = 0; i < links.length; i += LINKS_AT_ONCE) send(owner.socket, { type: 'links', links: links.slice(i, i + LINKS_AT_ONCE) });
      if (widths.length) send(owner.socket, { type: 'widths', widths });
      for (const comment of waiting) send(owner.socket, { type: 'waiting', comment }); // one at a time, for Chrome's limit
      send(owner.socket, { type: 'elsewhere', ...elsewhere });
      send(owner.socket, { type: 'copied' });
      if (toFront) {
        if (!inFront) inFront = front;
        send(owner.socket, { type: 'in-front', state: inFront, picker });
        for (const [name, payload] of toFront) send(owner.socket, { type: 'front', name, payload });
        toFront = null;
      }
      for (const chunk of later) this.output(chunk);
    },
    // The terminal changed by more than its output (cleared): copied again.
    refresh() { if (owner && !owner.parked) take(owner.socket, { cols: owner.cols }); },
    giveBack,
    tellName,
    close() {
      for (const socket of sockets) socket.destroy();
      try { server.close(); } catch {}
      fs.rmSync(endpoint, { force: true });
      if (platform !== 'win32') fs.rmSync(address, { force: true });
    },
  };
}

module.exports = { createPanelServer };
