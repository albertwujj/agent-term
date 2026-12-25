// What the text in the Chrome panel does beyond web links, which the window
// knows: a file's path opens in the window, which comes forward; a line of code
// goes to the IDE after the wait for a second click; what could not be opened is
// said in the panel, and a page of AgentTerm's own that this links to opens in the
// window too. An image pasted in the panel gives the CLI the path of a
// file with it. Find looks in the panel's text.
//
// Chrome and the panel are run as in chrome-panel.mjs, the panel's page as a tab.
// Run after npm run build: node test/e2e/chrome-panel-text.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { launchElectron, followMainLog, CHECKOUT_DIR } from './electron.mjs';

const require = createRequire(import.meta.url);
const CHROME = process.env.AGENT_TERM_CHROME || {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  linux: '/usr/bin/google-chrome',
}[process.platform];
if (!CHROME || !fs.existsSync(CHROME)) { console.log('SKIP chrome panel text: no Google Chrome here'); process.exit(0); }

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-text-')));
const userData = path.join(tmp, 'app');
const profile = path.join(tmp, 'chrome');
const project = path.join(tmp, 'project');
const shots = process.env.AGENT_TERM_SHOTS;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, check, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(50);
  }
}

fs.mkdirSync(path.join(project, 'docs/a/folder/deep/enough/to/wrap'), { recursive: true });
const doc = 'docs/a/folder/deep/enough/to/wrap/in-a-panel.md';
fs.writeFileSync(path.join(project, doc), '# The document\n\nIts text.\n');
fs.writeFileSync(path.join(project, 'docs/setup.md'), '# Set up\n');
fs.mkdirSync(path.join(project, 'src'));
fs.writeFileSync(path.join(project, 'src/engine.js'), 'one();\ntwo();\nthree();\n');
const heardFile = path.join(tmp, 'heard');
fs.writeFileSync(heardFile, '');
const heard = () => fs.readFileSync(heardFile, 'utf8');
const cli = path.join(tmp, 'cli.js');
fs.writeFileSync(cli, `
for (let i = 1; i <= 60; i += 1) console.log('line ' + i + (i % 20 ? ' of the talk' : ' has the needle'));
console.log('Wrote ${doc} today');
console.log('See src/engine.js:2 there');
console.log('Lost no-such-note.md there');
console.log('nothing to press');
process.stdin.setRawMode(true);
process.stdin.on('data', (data) => { if (/^z+$/.test(data)) process.stdout.write(data); });
process.stdin.on('data', (data) => { // an address marked as Claude Code does, to the end of its row, and a file's name
  if (String(data) !== 'm') return;
  const address = 'https://example.com/c/'.padEnd(process.stdout.columns - 2, '1');
  process.stdout.write('\\r\\n  \\x1b]8;id=a;' + address + '\\x07' + address + '\\x1b]8;;\\x07\\r\\n  docs/setup.md\\r\\n');
});
process.stdin.on('data', (data) => require('fs').appendFileSync(${JSON.stringify(heardFile)}, data));
`);

let app;
let context;
try {
  app = await launchElectron({
    executablePath: require('electron'),
    args: ['--no-sandbox', `--user-data-dir=${userData}`, CHECKOUT_DIR],
    env: {
      ...process.env, AGENT_TERM_CHROME_PANEL: '1', AGENT_TERM_CHROME_HOSTS_DIR: path.join(profile, 'NativeMessagingHosts'),
      AGENT_TERM_START_CWD: project,
    },
    timeout: 45_000,
  });
  const log = await followMainLog(app);
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(`window: ${error.message}`));
  await page.waitForSelector('.xterm-helper-textarea', { timeout: 30_000 });
  await until('panel server', () => /\[panel\] ready/.test(log.text));
  // The driver tells every page that it has the focus. This window is behind Chrome.
  await page.evaluate(() => { document.hasFocus = () => false; });
  // Counted, not done: a test takes no focus, and opens nobody's IDE.
  await app.evaluate(({ app: electron, BrowserWindow, ipcMain }) => {
    globalThis.forward = 0;
    globalThis.went = [];
    const win = BrowserWindow.getAllWindows()[0];
    win.show = () => { globalThis.forward += 1; };
    win.focus = () => {};
    electron.focus = () => {};
    ipcMain.removeHandler('navigate-to-file');
    ipcMain.handle('navigate-to-file', (_event, { filePath, line }) => {
      globalThis.went.push(`${filePath}:${line}`);
      return { success: false, error: 'The IDE said no' };
    });
    ipcMain.removeHandler('get-double-click-interval');
    ipcMain.handle('get-double-click-interval', () => 400);
  });
  const forward = () => app.evaluate(() => globalThis.forward);
  const went = () => app.evaluate(() => globalThis.went);
  await sleep(1200);
  await page.keyboard.press('Escape');
  await page.keyboard.type(`node ${cli}\n`);

  context = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME, headless: !process.env.AGENT_TERM_E2E_WINDOW, viewport: { width: 380, height: 700 },
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: path.join(userData, 'chrome-panel', 'extension') });
  const panel = await context.newPage();
  panel.on('pageerror', (error) => errors.push(`panel: ${error.message}`));
  await panel.goto(`chrome-extension://${id}/panel.html`);
  await until('the panel\'s page', () => panel.evaluate(() => !!window.agentTermPanel));
  await until('the terminal in the panel', async () => {
    if (await panel.evaluate(() => !document.body.classList.contains('sheet'))) return true;
    const choice = panel.locator('#sheet button').first();
    if (await choice.count()) await choice.click({ timeout: 500 }).catch(() => {});
    return false;
  });

  // The middle of a text on the panel, in its drawn rows or the terminal's own.
  const find = (text) => panel.evaluate((wanted) => {
    const cell = document.querySelector('.xterm-screen').getBoundingClientRect().width / window.agentTermPanel.terminal.cols;
    for (const row of document.querySelectorAll('#above > div, .xterm-rows > div')) {
      const at = row.textContent.replace(/\u00a0/g, ' ').indexOf(wanted);
      if (at < 0) continue;
      const box = row.getBoundingClientRect();
      return { x: box.x + (at + wanted.length / 2) * cell, y: box.y + box.height / 2 };
    }
    return null;
  }, text);
  const picked = () => panel.evaluate(() => document.querySelectorAll('#pick > div').length);
  const over = async (text) => {
    const at = await until(`${text} on the panel`, () => find(text));
    await panel.mouse.move(at.x + 20, at.y - 60);
    await panel.mouse.move(at.x, at.y, { steps: 3 });
    return at;
  };
  const press = async (text) => {
    await over(text);
    await panel.mouse.down();
    await panel.mouse.up();
  };

  // ---- a path, wrapped by the terminal: either row of it ----

  await over('nothing to press');
  await sleep(300);
  assert.equal(await picked(), 0, 'plain text is not underlined');
  await over('Wrote docs/a/f'.slice(6));
  await until('both rows of the path underlined', async () => (await picked()) === 2);
  if (shots) await panel.screenshot({ path: path.join(shots, 'text-path.png') });
  assert.equal(await forward(), 0);
  await press('el.md today'.slice(0, 5));
  await page.waitForSelector('.vb-shell.vb-md.open', { timeout: 15_000 });
  await page.waitForSelector('.md-viewer-body h1');
  assert.equal(await forward(), 1, 'the window comes forward for it');
  assert.equal(await panel.evaluate(() => document.body.classList.contains('sheet')), false, 'the terminal stays in the panel');
  assert.equal(await page.locator('.at-panel-cover').count(), 1);
  // Beside the document the terminal has the panel's columns, and shows them all.
  const beside = () => page.evaluate(() => {
    const [screen, side] = ['#terminal .xterm-screen', '.at-terminal-dock-rows'].map((one) => document.querySelector(one).getBoundingClientRect());
    return screen.right <= side.right + 1 && screen.right <= innerWidth;
  });
  const WHOLE_FROM = 1180; // a window this wide has room for it all
  const roomy = await page.evaluate((least) => innerWidth >= least, WHOLE_FROM);
  if (roomy) await until('the whole width of the terminal beside it', beside);
  if (shots) {
    await sleep(600);
    await page.screenshot({ path: path.join(shots, 'text-window.png') });
  }

  // On a small screen too, for as long as a terminal of the window's own width
  // would be: first without the scrollbar, then without the ends of the rows.
  const full = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentSize());
  const resize = (width, height) => app.evaluate(({ BrowserWindow }, to) => BrowserWindow.getAllWindows()[0].setContentSize(...to), [width, height]);
  const widths = [];
  for (let width = WHOLE_FROM; width >= 940; width -= 15) {
    await resize(width, 638);
    await sleep(420);
    widths.push(await page.evaluate(() => {
      const box = (one) => { const el = document.querySelector(one); return el && el.getBoundingClientRect(); };
      const [side, screen] = [box('.at-terminal-side.right:not(.under) .at-terminal-body'), box('#terminal.at-docked .xterm-screen')];
      if (!side || !screen) return { width: innerWidth, shown: 0 };
      const cell = parseFloat(document.querySelector('.at-terminal-side.right .at-terminal-text').style.getPropertyValue('--at-cell-w'));
      const has = Math.round(screen.width / cell);
      return { width: innerWidth, shown: Math.min(has, Math.floor((side.right - screen.left) / cell + 0.01)), cols: has };
    }));
  }
  const cols = await panel.evaluate(() => window.agentTermPanel.terminal.cols);
  const places = widths.map(({ width, shown }) => `${width}:${shown}`).join(' ');
  const without = widths.findIndex(({ shown }) => !shown);
  const beforeThat = widths.slice(0, without < 0 ? widths.length : without);
  assert.ok(beforeThat.length && beforeThat.every((one) => one.cols === cols), `the panel's columns throughout: ${places}`);
  if (beforeThat[0].width >= WHOLE_FROM) assert.equal(beforeThat[0].shown, cols, places); // a small screen gives less
  assert.ok(beforeThat.some(({ shown }) => shown < cols && shown >= 36), `the part that fits: ${places}`);
  assert.ok(widths.slice(beforeThat.length).every(({ shown }) => !shown), places);
  // Typed at in an end that is cut off, the cursor is kept in sight.
  await resize(widths[beforeThat.length - 1].width, 638);
  await sleep(420);
  const cursor = () => page.evaluate(() => {
    const body = document.querySelector('.at-terminal-side.right .at-terminal-body');
    const right = document.querySelector('.xterm-helper-textarea').getBoundingClientRect().right;
    return { moved: body.scrollLeft, out: Math.max(0, Math.round(right - body.getBoundingClientRect().right)) };
  });
  await page.evaluate(() => document.querySelector('.xterm-helper-textarea').focus());
  await page.keyboard.type('z'.repeat(cols - 2));
  await until('the text moved for the cursor', async () => { const now = await cursor(); return now.moved && !now.out; });
  await page.evaluate(() => document.activeElement.blur());
  assert.equal((await cursor()).moved, 0, 'and back');
  fs.writeFileSync(heardFile, '');
  if (shots) {
    await resize(1050, 638);
    await sleep(700);
    await page.screenshot({ path: path.join(shots, 'text-small.png') });
  }
  await resize(...full);
  if (roomy) await until('the whole width again', beside);

  // ---- a line of code: after the wait, and not for the first of two ----

  await press('engine.js:2');
  await until('the IDE asked', async () => (await went()).length === 1);
  assert.match((await went())[0], /src\/engine\.js:2$/);
  await until('its answer in the panel', () => panel.evaluate(() => [...document.querySelectorAll('.cu-toast')].some((one) => /The IDE said no/.test(one.textContent))));
  if (shots) await panel.screenshot({ path: path.join(shots, 'text-said.png') });
  const at = await over('engine.js:2');
  await panel.mouse.click(at.x, at.y, { clickCount: 2 });
  await sleep(900);
  assert.equal((await went()).length, 1, 'a double click picks out the word');
  assert.ok(await panel.evaluate(() => window.agentTermPanel.terminal.hasSelection()));
  await panel.keyboard.press('Escape');
  await press('engine.js:2');
  await panel.keyboard.press('x');
  await sleep(900);
  assert.equal((await went()).length, 1, 'a key calls the click off');
  await until('the key for the CLI', () => heard() === 'x');
  assert.equal(await forward(), 1, 'none of it is the window\'s to show');

  // ---- no IDE: the page that sets it up is the window's to show ----

  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('navigate-to-file');
    ipcMain.handle('navigate-to-file', () => ({ success: false, unreachable: true, port: 8765, error: 'no IDE' }));
  });
  const pages = context.pages().length;
  await press('engine.js:2');
  await panel.waitForSelector('#said button:text-is("docs/ide.md")', { timeout: 8000 });
  if (shots) await panel.screenshot({ path: path.join(shots, 'text-no-ide.png') });
  await panel.click('#said button:text-is("docs/ide.md")');
  await until('the page in the window', () => page.evaluate(() => [...document.querySelectorAll('.md-viewer-body h1')].some((one) => one.textContent.trim() === 'Confirm with your IDE')));
  assert.equal(await forward(), 2, 'which comes forward');
  assert.equal(context.pages().length, pages, 'and no tab opens');
  assert.equal(await panel.evaluate(() => document.getElementById('said').hidden), true);
  assert.equal(await page.locator('.nav-feedback-setup').count(), 0, 'said and followed, it is gone from the window');

  // ---- an image ----

  const paste = (kinds) => panel.evaluate(async (wanted) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 24, height: 12 });
    canvas.getContext('2d').fillRect(0, 0, 24, 12);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve));
    const data = new DataTransfer();
    if (wanted.includes('image')) data.items.add(new File([blob], 'image.png', { type: 'image/png' }));
    if (wanted.includes('broken')) data.items.add(new File(['no image'], 'image.png', { type: 'image/png' }));
    if (wanted.includes('text')) data.setData('text/plain', 'words');
    window.agentTermPanel.terminal.textarea.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, kinds);
  await paste(['image']);
  const typed = await until('the path of the image', () => /clipboard-\d+\.png/.test(heard()) && heard());
  const saved = typed.slice(1).replace(/\x1b\[20[01]~/g, '').trim();
  const size = await app.evaluate(({ nativeImage }, file) => nativeImage.createFromPath(file).getSize(), saved);
  assert.deepEqual(size, { width: 24, height: 12 });
  fs.rmSync(saved, { force: true });
  await paste(['image', 'text']);
  await until('the text that came with an image', () => heard().replace(/\x1b\[20[01]~/g, '').endsWith('words'));
  await paste(['broken']);
  await until('that it could not be pasted', () => panel.evaluate(() => [...document.querySelectorAll('.cu-toast')].some((one) => /could not be pasted/.test(one.textContent))));

  // ---- a file's name below an address that fills its row ----

  const tabs = context.pages().length;
  await panel.evaluate(() => window.agentTermPanel.terminal.focus());
  await panel.keyboard.press('m');
  await press('setup.md');
  await until('the file opened, and not the address with its name', () => page.evaluate(() => [...document.querySelectorAll('.md-viewer-body h1')].some((one) => one.textContent.trim() === 'Set up')));
  assert.equal(context.pages().length, tabs);

  // ---- find ----

  const bar = () => panel.evaluate(() => {
    const el = document.getElementById('search-bar');
    if (getComputedStyle(el).display === 'none') return null;
    const box = el.getBoundingClientRect();
    return { count: document.getElementById('search-count').textContent, focused: document.activeElement.id === 'search-input', whole: box.left >= 0 && box.right <= innerWidth && box.top >= document.getElementById('bar').getBoundingClientRect().bottom };
  });
  const chord = process.platform === 'darwin' ? 'Meta+f' : 'Control+f';
  const length = heard().length;
  await panel.keyboard.press(chord);
  assert.deepEqual(await until('the bar', bar), { count: '', focused: true, whole: true });
  await panel.keyboard.type('needle');
  await until('what it found', async () => /of 3$|\/ ?3$/.test((await bar()).count));
  const first = (await bar()).count;
  const highest = () => panel.evaluate(() => window.agentTermPanel.terminal.buffer.active.viewportY);
  await panel.keyboard.press('Enter');
  await panel.keyboard.press('Enter');
  assert.notEqual((await bar()).count, first);
  const seen = new Set();
  for (let i = 0; i < 3; i += 1) { await panel.keyboard.press('Enter'); await sleep(80); seen.add(await highest()); }
  assert.ok(seen.size > 1, 'it goes to what it found');
  if (shots) await panel.screenshot({ path: path.join(shots, 'text-find.png') });
  await panel.setViewportSize({ width: 460, height: 700 }); // another width, so another copy
  await sleep(1500);
  assert.match((await bar()).count, /3$/, 'found again in the new copy');
  await panel.keyboard.press('Escape');
  assert.equal(await bar(), null);
  assert.equal(heard().length, length, 'none of it goes to the CLI');
  await panel.keyboard.type('y');
  await until('the keyboard back in the terminal', () => heard().endsWith('y'));

  assert.deepEqual(errors, []);
  console.log('PASS chrome panel text: files, code, an image and find');
} finally {
  if (context) await context.close().catch(() => {});
  if (app) await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
