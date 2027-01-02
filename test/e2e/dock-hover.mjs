// End-to-end, on macOS: a session's Dock tile has the user's words while the pointer is
// on it, fades there and back, and keeps the blue bar of an agent at work on the way:
// while the bar shows, the images go under it, and the tile is not set anew. Before any
// CLI it is the name of the shell's folder, at the picker, in the shell and after a cd.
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
const NEAR = 2; // of 255: two of the same tile, by way of other sizes and colors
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
  // What is on the tile now, off the view that AppKit draws it from: { png, bar }.
  await app.evaluate((_electron, koffi) => {
    const objc = process.mainModule.require(koffi).load('/usr/lib/libobjc.A.dylib');
    const classNamed = objc.func('void *objc_getClass(const char *)');
    const selector = objc.func('void *sel_registerName(const char *)');
    const nameOf = objc.func('const char *object_getClassName(void *)');
    const send = objc.func('objc_msgSend', 'void *', ['void *', 'void *']);
    const sendWith = objc.func('objc_msgSend', 'void *', ['void *', 'void *', 'void *']);
    const asPng = objc.func('objc_msgSend', 'void *', ['void *', 'void *', 'size_t', 'void *']);
    const converted = objc.func('objc_msgSend', 'void *', ['void *', 'void *', 'void *', 'long']);
    const number = objc.func('objc_msgSend', 'size_t', ['void *', 'void *']);
    const copy = objc.func('objc_msgSend', 'void', ['void *', 'void *', '_Out_ uint8_t *', 'size_t']);
    const tell = (object, name) => send(object, selector(name));
    globalThis.__tile = () => {
      const view = tell(tell(tell(classNamed('NSApplication'), 'sharedApplication'), 'dockTile'), 'contentView');
      const last = tell(tell(view, 'subviews'), 'lastObject');
      const bitmap = sendWith(classNamed('NSBitmapImageRep'), selector('imageRepWithData:'), tell(tell(view, 'image'), 'TIFFRepresentation'));
      // setIcon's are in the display's colors: all are compared in the same.
      const plain = converted(bitmap, selector('bitmapImageRepByConvertingToColorSpace:renderingIntent:'), tell(classNamed('NSColorSpace'), 'sRGBColorSpace'), 0);
      const data = asPng(plain, selector('representationUsingType:properties:'), 4, tell(classNamed('NSDictionary'), 'dictionary'));
      const png = new Uint8Array(Number(number(data, selector('length'))));
      copy(data, selector('getBytes:length:'), png, png.length);
      return { png: Buffer.from(png).toString('base64'), bar: !!last && nameOf(last) === 'ElectronProgressBar' };
    };
  }, require.resolve('koffi'));
  const tile = () => app.evaluate(() => globalThis.__tile());
  // How far two tiles are apart: the mean difference of a color, of 255.
  const apart = (a, b) => app.evaluate(({ nativeImage }, [one, other]) => {
    const [p, q] = [one, other].map((png) => nativeImage.createFromBuffer(Buffer.from(png, 'base64')).resize({ width: 64, height: 64 }).toBitmap());
    let sum = 0;
    for (let i = 0; i < p.length; i++) sum += Math.abs(p[i] - q[i]);
    return sum / p.length;
  }, [a, b]);
  const events = () => app.evaluate(() => globalThis.__dock);
  const tiles = async () => (await events()).filter((one) => one.startsWith('data:'));
  const point = (x, y) => app.evaluate((_electron, at) => { globalThis.__pointer = at; }, { x, y });
  const keep = (name, url) => { if (shots) fs.writeFileSync(path.join(shots, `hover-${name}.png`), Buffer.from(url.split(',')[1], 'base64')); };
  const settled = async (what, from) => { // the tiles since `from`, once there are no more
    await until(what, async () => (await tiles()).length > from);
    for (let n = 0; ;) { await sleep(300); const now = (await tiles()).length; if (now === n) return (await tiles()).slice(from); n = now; }
  };

  await point(800, 850);
  const atPicker = await settled('the folder comes at the picker', 0);
  await point(800, 400);
  await settled('and goes', atPicker.length);
  let before = (await tiles()).length;
  await page.keyboard.press('Escape');
  const [shell] = await settled('the shell has its tile', before);
  before = (await tiles()).length;
  await point(800, 850);
  const atShell = await settled('the folder comes in the shell', before);
  assert.deepEqual([atPicker.length, atShell.length], [5, 5], 'by way of others');
  assert.equal(atShell.at(-1), atPicker.at(-1), 'the same folder');
  assert.notEqual(atShell.at(-1), shell);
  keep('folder', atShell.at(-1));
  fs.mkdirSync(path.join(scratch, 'agent-stream-hub'));
  before = (await tiles()).length;
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('cd agent-stream-hub\n');
  const [other] = await settled('the folder it went to', before);
  keep('other-folder', other);
  assert.notEqual(other, atShell.at(-1));
  await page.keyboard.type('cd .\n');
  await sleep(2200);
  assert.equal((await tiles()).length, before + 1, 'and none for the same one');
  await point(800, 400);
  assert.equal((await settled('it goes', before + 1)).at(-1), shell);
  await page.keyboard.type(`claude() { printf '\\033]0;%s\\007' 'Claude Code'; while read -r line; do (for i in {1..30}; do echo at work; sleep 0.3; done &); done; }\n`);
  await sleep(400);
  await page.keyboard.type('claude\n');
  await sleep(1500);
  await point(800, 850);
  let count = (await tiles()).length;
  await sleep(500);
  assert.equal((await tiles()).length, count, 'a session with nothing asked yet has no words');
  await point(800, 400);

  await page.keyboard.type('rationalize the viewer and shrink it\n');
  const clean = (await settled('the session has its tile', count)).at(-1);
  keep('clean', clean);
  await until('the agent is at work', async () => (await events()).findLast((one) => !one.startsWith('data:')) === 'bar');

  const quiet = await events();
  const atWork = await tile();
  assert.ok(atWork.bar);
  await point(800, 850);
  let seen; // a fade still on its way differs from the one before
  const wordy = await until('the words come under the bar', async () => {
    await sleep(400);
    const now = await tile();
    const still = now.png === seen;
    seen = now.png;
    return still && now.png !== atWork.png && now;
  });
  if (shots) fs.writeFileSync(path.join(shots, 'hover-under-bar.png'), Buffer.from(wordy.png, 'base64'));
  assert.ok(wordy.bar);
  assert.ok(await apart(wordy.png, atWork.png) > 2 * NEAR);
  await point(800, 400);
  await until('they go again', async () => await apart((await tile()).png, atWork.png) < NEAR);
  assert.deepEqual(await events(), quiet, 'neither the tile nor the bar was set anew');

  await until('the agent is done', async () => (await events()).at(-1) === 'no bar', 30_000);
  count = (await tiles()).length;
  await point(800, 850);
  const there = await settled('the words come', count);
  assert.ok(await apart(there.at(-1).split(',')[1], wordy.png) < NEAR, 'the same words as under the bar');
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
