// The helper Chrome starts for the panel (native messaging): it finds the
// AgentTerm windows that are open and carries messages between the panel and
// the one it connects to. One runs for each open panel, and ends with it, which
// is what tells the window that its terminal is back (server.js, 'closed').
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
function describe(id) {
  const endpoint = endpointOf(id);
  if (!endpoint) return Promise.resolve(null);
  return new Promise((resolve) => {
    const done = (answer) => { clearTimeout(timer); resolve(answer); socket.destroy(); };
    const socket = open(endpoint, (message) => done({ ...message, id }), () => done(null));
    const timer = setTimeout(() => done(null), DESCRIBE_MS);
    socket.write(line({ type: 'describe' }));
  });
}

async function list() {
  let names = [];
  try { names = fs.readdirSync(WINDOWS_DIR); } catch {}
  const ids = names.filter((name) => /^\d+\.json$/.test(name)).map((name) => name.slice(0, -5));
  const windows = (await Promise.all(ids.map(describe))).filter(Boolean);
  windows.sort((a, b) => (b.usedAt || 0) - (a.usedAt || 0));
  out({ type: 'windows', windows });
}

let link = null;
function connect(id) {
  if (link) { const old = link; link = null; old.destroy(); }
  const endpoint = endpointOf(id);
  if (!endpoint) { out({ type: 'gone' }); return; }
  const socket = open(endpoint, out, () => {
    if (link !== socket) return;
    link = null;
    out({ type: 'gone' });
  });
  link = socket;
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
  if (message.type === 'list') list();
  else if (message.type === 'connect') connect(message.id);
  else if (link) link.write(line(message));
}));
process.stdin.on('end', () => process.exit(0));
process.stdout.on('error', () => process.exit(0));
