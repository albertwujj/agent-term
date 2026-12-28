// What Chrome needs on disk for the panel: the extension's folder, to load
// unpacked, and the helper with the registration that lets that extension, and
// no other, start it. All of it goes in one folder that stays put, since the
// app itself may run from a snapshot made for one launch (Windows).
//
// Written at each start, so the copy is the running code's, and only where it
// differs, since several windows start at once. Each copy says which build it
// is, so a panel can tell that the folder has moved on (chrome-panel/newer.js):
// the page, the helper and what Chrome reads from the folder each time (the
// page's comments) in the page itself, and what it reads only when it loads the
// extension in the manifest, which the page names too.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { writeFileAtomicSync } = require('../atomic-file');

const HOST_NAME = 'com.agentterm.panel';
const WRITTEN_FILES = ['manifest.json', 'panel.html', 'background.js', 'typing.js', 'box.html'];
const BUILT_FILES = ['panel.js', 'panel.css', 'page.js', 'box.js', 'ground.js'];
const ICONS = ['16.png', '32.png', '48.png', '128.png'];

// Chrome's own rule: the first half of the key's SHA-256, its hex digits
// written as the letters a to p.
function extensionId(manifestKey) {
  const hex = crypto.createHash('sha256').update(Buffer.from(manifestKey, 'base64')).digest('hex').slice(0, 32);
  return [...hex].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join('');
}

const buildOf = (texts) => crypto.createHash('sha256').update(texts.join('\0')).digest('hex').slice(0, 10);

function put(file, content, mode) {
  const body = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
  let same = false;
  try { same = fs.readFileSync(file).equals(body); } catch {}
  if (!same) writeFileAtomicSync(file, body);
  if (mode && process.platform !== 'win32') fs.chmodSync(file, mode);
}

// The helper runs on Electron's own Node, which every AgentTerm has. Chrome
// starts it with a bare environment, where `node` is often not to be found.
function launcher({ platform, electron, script }) {
  if (platform === 'win32') {
    return `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${electron}" "${script}"\r\n`;
  }
  const quote = (value) => `'${value.replace(/'/g, `'\\''`)}'`;
  return `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${quote(electron)} ${quote(script)}\n`;
}

function hostsDir({ platform, home }) {
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts');
  return path.join(home, '.config', 'google-chrome', 'NativeMessagingHosts');
}

// Whether this person has Chrome: the folder it makes when it first runs.
function hasChrome({ platform = process.platform, home = os.homedir(), env = process.env } = {}) {
  if (platform === 'win32') {
    return !!env.LOCALAPPDATA && fs.existsSync(path.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data'));
  }
  return fs.existsSync(path.dirname(hostsDir({ platform, home })));
}

function setUpPanel({
  dir, srcDir, distDir, electron = process.execPath, platform = process.platform, home = os.homedir(),
  registerIn = null, log = () => {},
}) {
  const written = path.join(srcDir, 'chrome-panel');
  const built = path.join(distDir, 'chrome-panel');
  const extension = path.join(dir, 'extension');
  fs.mkdirSync(extension, { recursive: true, mode: 0o700 });
  const read = (from, names) => Object.fromEntries(names.map((name) => [name, fs.readFileSync(path.join(from, name), 'utf8')]));
  const files = { ...read(written, WRITTEN_FILES), ...read(built, BUILT_FILES) };
  const helper = fs.readFileSync(path.join(built, 'host.js'), 'utf8');
  const manifest = JSON.parse(files['manifest.json']);
  const icons = ICONS.map((name) => [name, fs.readFileSync(path.join(written, 'icons', name))]);
  const page = buildOf([files['panel.html'], files['panel.js'], files['panel.css'], files['page.js'], files['box.html'], files['box.js'], files['ground.js'], helper]);
  manifest.version_name = `${manifest.version} (${buildOf([files['manifest.json'], files['background.js'], files['typing.js'], ...icons.map(([, image]) => image)])})`;
  files['manifest.json'] = JSON.stringify(manifest, null, 2) + '\n';
  files['panel.html'] = files['panel.html']
    .replace('<meta name="build" content="">', `<meta name="build" content="${page}">`)
    .replace('<meta name="extension" content="">', `<meta name="extension" content="${manifest.version_name}">`);

  const script = path.join(dir, 'host.js');
  put(script, helper);
  fs.mkdirSync(path.join(extension, 'icons'), { recursive: true });
  for (const [name, image] of icons) put(path.join(extension, 'icons', name), image);
  // The page last: a panel that finds it changed loads the rest again with it.
  for (const name of ['background.js', 'typing.js', 'page.js', 'box.js', 'ground.js', 'box.html', 'manifest.json', 'panel.css', 'panel.js', 'panel.html']) put(path.join(extension, name), files[name]);
  const command = path.join(dir, platform === 'win32' ? 'host.bat' : 'host.sh');
  put(command, launcher({ platform, electron, script }), 0o755);

  const registration = JSON.stringify({
    name: HOST_NAME,
    description: 'Connects the AgentTerm panel to an AgentTerm window.',
    path: command,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${extensionId(manifest.key)}/`],
  }, null, 2) + '\n';

  if (platform === 'win32') {
    const file = path.join(dir, `${HOST_NAME}.json`);
    put(file, registration);
    execFile('reg.exe', ['add', `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`,
      '/ve', '/t', 'REG_SZ', '/d', file, '/f'], { windowsHide: true },
    (err) => { if (err) log(`[panel] could not register the helper with Chrome: ${err.message}`); });
  } else {
    const hosts = registerIn || hostsDir({ platform, home });
    fs.mkdirSync(hosts, { recursive: true });
    put(path.join(hosts, `${HOST_NAME}.json`), registration);
  }
  return { extension };
}

module.exports = { setUpPanel, hasChrome, extensionId, launcher, HOST_NAME };
