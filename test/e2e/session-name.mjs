// End-to-end: what a session is named by, from its first prompt to its first words.
//
// A paste is a prompt, so the session is on record from then on, for the picker, a
// resume and the phone. It is no name: the bar has it dim, and the phone has the CLI's
// name. The user's first words name it, here ones said on the phone, and every place that has the name follows. The
// Dock tile tells the steps apart: the picker, a shell, a CLI, a session with no name,
// and one with its letters, and a new one keeps the blue bar of an agent at work. A
// prompt of several lines is one prompt.
//
// Run after npm run build: node test/e2e/session-name.mjs
// AGENT_TERM_SHOTS=<folder> keeps the tiles, and the Windows icons for the same steps.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { launchElectron, CHECKOUT_DIR } from './electron.mjs';

const require = createRequire(import.meta.url);
const sessionsLog = require(path.join(CHECKOUT_DIR, 'src', 'sessions-log.js'));
const { brandIconScript } = require(path.join(CHECKOUT_DIR, 'src', 'cli-icons.js'));
const { pickerIconScript, shellIconScript } = require(path.join(CHECKOUT_DIR, 'src', 'icon-render.js'));
const shots = process.env.AGENT_TERM_SHOTS;
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-name-')));
const userData = path.join(scratch, 'app');

const names = []; // the session's, as the hub was told
const voice = [];
const typed = [];
const hub = http.createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  if (request.url === '/runs' && request.method === 'POST') names.push(JSON.parse(body).title);
  const beat = request.url.endsWith('/heartbeat') ? { inputs: typed.splice(0), voiceInputs: voice.splice(0) } : {};
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({ ok: true, viewerAgeMs: null, ...beat }));
});
await new Promise((resolve) => hub.listen(0, '127.0.0.1', resolve));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, check, ms = 15_000) {
  for (const end = Date.now() + ms; ;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(60);
  }
}

const app = await launchElectron({
  executablePath: require('electron'),
  args: ['--no-sandbox', `--user-data-dir=${userData}`, CHECKOUT_DIR],
  env: {
    ...process.env, AGENT_TERM_START_CWD: scratch, AGENT_STREAM_HUB_URL: `http://127.0.0.1:${hub.address().port}`,
    TMUX: '', STY: '', ZELLIJ: '',
  },
  timeout: 45_000,
});
const prompts = () => sessionsLog.readLog(userData).filter((event) => event.e === 'prompt');
const session = () => sessionsLog.listSessions(userData)[0];
const LOG = "TypeError: Cannot read properties of undefined\n    at retry (queue.js:12)";
let failed = false;
try {
  const page = await app.firstWindow();
  await page.waitForSelector('.at-picker-input');
  // Which tile is up, as the letters and marks in it are pixels: each new one is kept.
  const onMac = process.platform === 'darwin';
  if (process.platform === 'win32') {
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const set = win.setIcon.bind(win);
      globalThis.__tiles = [];
      win.setIcon = (image) => { globalThis.__tiles.push(image.toDataURL()); set(image); };
    });
  }
  if (onMac) {
    await app.evaluate(({ app: electron, BrowserWindow }) => {
      const set = electron.dock.setIcon.bind(electron.dock);
      globalThis.__tiles = [];
      globalThis.__dock = []; // each tile and each turn of the blue bar, in order
      electron.dock.setIcon = (image) => { globalThis.__tiles.push(image.toDataURL()); globalThis.__dock.push('tile'); set(image); };
      const win = BrowserWindow.getAllWindows()[0];
      const bar = win.setProgressBar.bind(win);
      win.setProgressBar = (value, options) => { globalThis.__dock.push(value > 0 ? 'bar' : 'no bar'); bar(value, options); };
    });
  }
  const seen = new Map();
  const tile = async (step) => {
    if (process.platform === 'linux') return;
    const image = await until(`a tile: ${step}`, async () => {
      const last = await app.evaluate(() => globalThis.__tiles.at(-1));
      return last && ![...seen.values()].includes(last) && last;
    });
    seen.set(step, image);
    if (shots) fs.writeFileSync(path.join(shots, `tile-${seen.size}-${step}.png`), Buffer.from(image.split(',')[1], 'base64'));
  };

  await page.keyboard.press('Escape');
  await tile('shell');
  await page.evaluate(() => window.pty.reopenPicker());
  await page.waitForSelector('.at-picker-input');
  await tile('picker');
  await page.keyboard.press('Escape');
  await page.locator('.xterm-helper-textarea').focus();
  const title = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle());
  await page.keyboard.type(`printf '\\033]0;%s\\007' 'me@box: ~/projects/app'; sleep 1\n`);
  await until('the title of a shell', async () => (await title()) === (onMac ? 'me@box: ~/projects/app' : 'app'));
  await sleep(1000);
  // Asks something before it sets its title, as Claude Code does in a new folder.
  await page.keyboard.type(`claude() { read -r answer; printf '\\033]0;%s\\007' 'Claude Code'; (for i in {1..12}; do echo at work; sleep 0.3; done &); while read -r line; do :; done; }\n`);
  await sleep(400);
  await page.keyboard.type('claude\n');
  await tile('cli');
  await until('the title of a CLI without a prompt', async () => (await title()) === (onMac ? 'claude' : 'waiting for prompt'));
  await page.keyboard.press('Enter');

  // A paste, as xterm sends one.
  const send = (keys) => page.evaluate((data) => window.pty.write(data), keys);
  const dock = () => app.evaluate(() => globalThis.__dock);
  if (onMac) await until('the CLI is at work', async () => (await dock()).at(-1) === 'bar');
  else await sleep(500);
  await Promise.all([send(`\x1b[200~${LOG.replace(/\n/g, '\r')}\x1b[201~`), send('\r')]);
  await until('the paste is a prompt', () => prompts().length === 1);
  assert.deepEqual([prompts()[0].prompt, prompts()[0].start], [LOG, -1], 'with none of the user\'s words');
  assert.deepEqual([session().prompt, session().named], [LOG, false], 'and the session is on record by it');
  await until('and on the phone', () => names.length === 1);
  assert.equal(names[0], 'claude', 'by the name of its CLI');
  const bar = () => page.evaluate(() => { const el = document.querySelector('.at-chrome-text'); return [el.textContent, el.classList.contains('dim')]; });
  await until('the bar has the paste, dim', async () => JSON.stringify(await bar()) === JSON.stringify([LOG, true]));
  if (!onMac) await until('and the window the CLI\'s name', async () => (await title()) === 'claude');
  await tile('no-name');
  if (onMac) assert.deepEqual((await dock()).slice(-3), ['bar', 'tile', 'bar'], 'with the blue bar, which a new tile comes without');

  voice.push('why does the retry loop spin');
  await until('what was said on the phone is a prompt', () => prompts().length === 2);
  assert.equal(prompts()[1].prompt, 'why does the retry loop spin', 'without what AgentTerm puts in front of it');
  assert.deepEqual([session().prompt, session().named], ['why does the retry loop spin', true]);
  await until('the phone has the name', () => names.length === 2);
  assert.equal(names[1], 'why does the retry loop spin');
  await until('the window has it', async () => JSON.stringify(await bar()) === JSON.stringify(['why does the retry loop spin', false]));
  await tile('named');

  typed.push('yes');
  typed.push('only on Windows I think');
  await until('what was typed on the phone is a prompt', () => prompts().length === 3);
  assert.equal(prompts()[2].prompt, 'only on Windows I think', 'and an answer is none');

  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('fix it in three steps:\\\nfirst the test\\\nthen the queue\n');
  await until('several lines are a prompt', () => prompts().length === 4);
  await sleep(500);
  assert.deepEqual(prompts().slice(3).map(({ prompt }) => prompt), ['fix it in three steps:\nfirst the test\nthen the queue'], 'one of them');
  assert.equal(names.length, 2, 'and the name stays');

  // A taskbar button that asked for attention is drawn anew as the window comes to the front.
  if (process.platform === 'win32') {
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const set = win.setIcon.bind(win);
      globalThis.__icons = 0;
      win.setIcon = (icon) => { globalThis.__icons += 1; set(icon); };
      win.blur();
      win.focus();
    });
    await until('the button has its icon again', () => app.evaluate(() => globalThis.__icons > 0));
  }

  if (shots) {
    const icons = { picker: pickerIconScript(), shell: shellIconScript(), cli: brandIconScript('claude'), 'no-name': brandIconScript('claude', 'oklch(65% 0.27 200)') };
    for (const [step, script] of Object.entries(icons)) {
      const { url } = JSON.parse(await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(code), script));
      fs.writeFileSync(path.join(shots, `windows-${step}.png`), Buffer.from(url.split(',')[1], 'base64'));
    }
  }
  console.log('PASS a session is on record from its first prompt, and named by the user\'s first words');
} catch (error) {
  failed = true;
  console.log(`FAIL ${error && error.stack}`);
} finally {
  await app.close().catch(() => {});
  hub.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
