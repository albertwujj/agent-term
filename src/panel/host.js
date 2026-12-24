// The helper Chrome starts for the panel (native messaging): it finds the
// AgentTerm windows that are open, stays connected to each, and carries messages
// between them and the panel: `to` and `from` say which. One runs for each open panel,
// and ends with it, which is what tells the windows that their terminals are
// back (server.js, 'closed').
//
// It runs from the folder setup.js put it in, beside the windows' endpoints.

const { execFile } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { SEEN_FILE, line, lineReader, nativeFrames, nativeReader } = require('./wire');

const WINDOWS_DIR = path.join(__dirname, 'windows');
const DESCRIBE_MS = 1500;

const out = (message) => { for (const frame of nativeFrames(message)) process.stdout.write(frame); };

function endpointOf(id) {
  if (!/^\d+$/.test(String(id))) return null;
  try { return JSON.parse(fs.readFileSync(path.join(WINDOWS_DIR, `${id}.json`), 'utf8')); } catch { return null; }
}

function open(endpoint, onMessage, onClose) {
  const socket = net.connect(endpoint.address);
  socket.setEncoding('utf8');
  socket.on('data', lineReader(onMessage));
  socket.on('error', () => {});
  socket.on('close', onClose);
  // Kept by the socket until it has connected, and sent in order.
  socket.write(line({ type: 'hello', token: endpoint.token }));
  return socket;
}

// Asked of each window, so a title is the one it has now, and a file left by
// a window that crashed is no window.
function describe(id, url) {
  const endpoint = endpointOf(id);
  if (!endpoint) return Promise.resolve(null);
  return new Promise((resolve) => {
    const done = (answer) => { clearTimeout(timer); resolve(answer); socket.destroy(); };
    const socket = open(endpoint, (message) => done({ ...message, id }), () => done(null));
    const timer = setTimeout(() => done(null), DESCRIBE_MS);
    socket.write(line({ type: 'describe', url }));
  });
}

function windowIds() {
  let names = [];
  try { names = fs.readdirSync(WINDOWS_DIR); } catch {}
  return names.filter((name) => /^\d+\.json$/.test(name)).map((name) => name.slice(0, -5));
}

// `url`: the page to ask them about. `why` goes back with the answer.
async function list({ url = '', why = '' }) {
  const ids = windowIds();
  reachAll(ids);
  const windows = (await Promise.all(ids.map((id) => describe(id, url)))).filter(Boolean);
  windows.sort((a, b) => (b.usedAt || 0) - (a.usedAt || 0));
  out({ type: 'windows', windows, url, why });
}

const links = new Map(); // a window's id to its socket
function connect(id) {
  if (links.has(id)) return;
  const endpoint = endpointOf(id);
  if (!endpoint) { out({ type: 'gone', from: id }); return; }
  const socket = open(endpoint, (message) => out({ ...message, from: id }), () => {
    if (links.get(id) !== socket) return;
    links.delete(id);
    out({ type: 'gone', from: id });
  });
  links.set(id, socket);
  if (nearAt) socket.write(line({ type: 'near', at: nearAt }));
}
// A window can have a page for the panel before its terminal was ever here.
let nearAt = 0; // when the panel's Chrome window was used last
function reachAll(ids = windowIds()) {
  for (const id of ids) if (!links.has(id) && endpointOf(id)) connect(id);
}
let reaching = 0;
try {
  fs.watch(WINDOWS_DIR, () => { // a window opened
    clearTimeout(reaching);
    reaching = setTimeout(() => reachAll(), 200);
  }).on('error', () => {});
} catch {}
function leave(id) {
  const socket = links.get(id);
  links.delete(id);
  if (socket) socket.destroy();
}

// A page opened for a click in AgentTerm is in front in its Chrome, and Chrome
// is still behind AgentTerm: macOS lets no app put itself in front. The Chrome
// meant is the one that started this helper.
function bringChromeForward() {
  if (process.platform !== 'darwin') return;
  execFile('/bin/ps', ['-o', 'args=', '-p', String(process.ppid)], (error, args) => {
    const app = !error && args.match(/^(\/.*?\.app)\/Contents\/MacOS\//);
    if (app && !/ --headless\b/.test(args)) execFile('/usr/bin/open', ['-a', app[1]], () => {});
  });
}

// What offer.js goes by. Asked for the list alone is not enough: that is how
// the helper is tried without Chrome.
function noteExtension() {
  try { fs.writeFileSync(path.join(__dirname, SEEN_FILE), ''); } catch {}
}

process.stdin.on('data', nativeReader((message) => {
  if (message.type === 'installed') { noteExtension(); out({ type: 'noted' }); return; }
  if (message.type === 'connect') noteExtension();
  if (message.type === 'opened' && message.ok) bringChromeForward();
  if (message.type === 'list') list(message);
  else if (message.type === 'near') {
    nearAt = message.at;
    for (const socket of links.values()) socket.write(line(message));
  }
  else if (message.type === 'connect') connect(message.id);
  else if (message.type === 'leave') leave(message.id);
  else if (links.has(message.to)) links.get(message.to).write(line(message));
}));
process.stdin.on('end', () => process.exit(0));
process.stdout.on('error', () => process.exit(0));
