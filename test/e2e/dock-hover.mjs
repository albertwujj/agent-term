// End-to-end, on macOS: a session's Dock tile has the user's words while the pointer is
// on it, fades there and back, and keeps the blue bar of an agent at work on the way.
//
// The pointer is made up, and so is a display with a Dock: the user's are left alone. That
// a tile of another app does not count is asked of the real Dock, so it is not in here
// (test/dock-hover.test.js has the rest of it).
//
// Run after npm run build: node test/e2e/dock-hover.mjs
// AGENT_TERM_SHOTS=<folder> keeps the tiles.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { launchElectron, CHECKOUT_DIR } from './electron.mjs';

if (process.platform !== 'darwin') {
  console.log('PASS the Dock is on macOS alone');
  process.exit(0);
}
const require = createRequire(import.meta.url);
const shots = process.env.AGENT_TERM_SHOTS;
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-dock-')));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, check, ms = 15_000) {
  for (const end = Date.now() + ms; ;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(40);
  }
}

const app = await launchElectron({
  executablePath: require('electron'),
  args: ['--no-sandbox', `--user-data-dir=${path.join(scratch, 'app')}`, CHECKOUT_DIR],
  env: { ...process.env, AGENT_TERM_START_CWD: scratch, AGENT_STREAM_HUB_URL: '', TMUX: '', STY: '', ZELLIJ: '' },
  timeout: 45_000,
});
let failed = false;
try {
  const page = await app.firstWindow();
  await page.waitForSelector('.at-picker-input');
  await app.evaluate(({ app: electron, BrowserWindow, screen }) => {
    globalThis.__dock = []; // each tile and each turn of the blue bar, in order
    const set = electron.dock.setIcon.bind(electron.dock);
    electron.dock.setIcon = (image) => { globalThis.__dock.push(image.toDataURL()); set(image); };
    const win = BrowserWindow.getAllWindows()[0];
    const bar = win.setProgressBar.bind(win);
    win.setProgressBar = (value, options) => { globalThis.__dock.push(value > 0 ? 'bar' : 'no bar'); bar(value, options); };
    globalThis.__pointer = { x: 800, y: 400 };
    screen.getCursorScreenPoint = () => globalThis.__pointer;
    screen.getAllDisplays = () => [{ bounds: { x: 0, y: 0, width: 1600, height: 900 }, workArea: { x: 0, y: 30, width: 1600, height: 780 } }];
  });
  const events = () => app.evaluate(() => globalThis.__dock);
  const tiles = async () => (await events()).filter((one) => one.startsWith('data:'));
  const point = (x, y) => app.evaluate((_electron, at) => { globalThis.__pointer = at; }, { x, y });
  const keep = (name, url) => { if (shots) fs.writeFileSync(path.join(shots, `hover-${name}.png`), Buffer.from(url.split(',')[1], 'base64')); };
  const settled = async (what, from) => { // the tiles since `from`, once there are no more
    await until(what, async () => (await tiles()).length > from);
    for (let n = 0; ;) { await sleep(300); const now = (await tiles()).length; if (now === n) return (await tiles()).slice(from); n = now; }
  };

  await page.keyboard.press('Escape');
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type(`claude() { printf '\\033]0;%s\\007' 'Claude Code'; while read -r line; do (for i in {1..30}; do echo at work; sleep 0.3; done &); done; }\n`);
  await sleep(400);
  await point(800, 850);
  await page.keyboard.type('claude\n');
  await sleep(1500);
  let count = (await tiles()).length;
  await sleep(500);
  assert.equal((await tiles()).length, count, 'a session with nothing asked yet has no words');
  await point(800, 400);

  await page.keyboard.type('rationalize the viewer and shrink it\n');
  const clean = (await settled('the session has its tile', count)).at(-1);
  keep('clean', clean);
  await until('the agent is at work', async () => (await events()).findLast((one) => !one.startsWith('data:')) === 'bar');

  count = (await tiles()).length;
  await point(800, 850);
  const there = await settled('the words come', count);
  keep('halfway', there[2]);
  keep('words', there.at(-1));
  assert.equal(there.length, 5);
  assert.equal(new Set([clean, ...there]).size, 6, 'by way of others');

  count = (await tiles()).length;
  await point(800, 400);
  const back = await settled('the words go', count);
  assert.equal(back.length, 5);
  assert.equal(back.at(-1), clean, 'and the tile is as it was');

  let up = false;
  const all = await events();
  all.forEach((one, i) => {
    if (!one.startsWith('data:')) up = one === 'bar';
    else if (up) assert.equal(all[i + 1], 'bar', 'the blue bar is on every tile');
  });
  console.log('PASS the Dock tile has the user\'s words while the pointer is on it');
} catch (error) {
  failed = true;
  console.log(`FAIL ${error && error.stack}`);
} finally {
  await app.close().catch(() => {});
  fs.rmSync(scratch, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
