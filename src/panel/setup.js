// What Chrome needs on disk for the panel: the extension's folder, to load
// unpacked, and the helper with the registration that lets that extension, and
// no other, start it. All of it goes in one folder that stays put, since the
// app itself may run from a snapshot made for one launch (Windows).
//
// Written at each start, so the copy is the running code's, and only where it
// differs, since several windows start at once.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const HOST_NAME = 'com.agentterm.panel';
const WRITTEN_FILES = ['manifest.json', 'panel.html', 'background.js'];
const BUILT_FILES = ['panel.js', 'panel.css'];

// Chrome's own rule: the first half of the key's SHA-256, its hex digits
// written as the letters a to p.
function extensionId(manifestKey) {
  const hex = crypto.createHash('sha256').update(Buffer.from(manifestKey, 'base64')).digest('hex').slice(0, 32);
  return [...hex].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join('');
}

function put(file, content, mode) {
  const body = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
  let same = false;
  try { same = fs.readFileSync(file).equals(body); } catch {}
  if (!same) {
    const next = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(next, body);
    fs.renameSync(next, file);
  }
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

function setUpPanel({
  dir, srcDir, distDir, electron = process.execPath, platform = process.platform, home = os.homedir(),
  registerIn = null, log = () => {},
}) {
  const written = path.join(srcDir, 'chrome-panel');
  const built = path.join(distDir, 'chrome-panel');
  const extension = path.join(dir, 'extension');
  fs.mkdirSync(extension, { recursive: true, mode: 0o700 });
  for (const name of WRITTEN_FILES) put(path.join(extension, name), fs.readFileSync(path.join(written, name)));
  for (const name of BUILT_FILES) put(path.join(extension, name), fs.readFileSync(path.join(built, name)));

  const script = path.join(dir, 'host.js');
  put(script, fs.readFileSync(path.join(built, 'host.js')));
  const command = path.join(dir, platform === 'win32' ? 'host.bat' : 'host.sh');
  put(command, launcher({ platform, electron, script }), 0o755);

  const { key } = JSON.parse(fs.readFileSync(path.join(written, 'manifest.json'), 'utf8'));
  const registration = JSON.stringify({
    name: HOST_NAME,
    description: 'Connects the AgentTerm panel to an AgentTerm window.',
    path: command,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${extensionId(key)}/`],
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

module.exports = { setUpPanel, extensionId, launcher, HOST_NAME };
