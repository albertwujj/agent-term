// While a Chrome panel has the terminal, the window says so where the terminal
// would be, with the ways to its tab and to have it back: at home, below a band over a part of
// the window, and beside a document or under it, where the terminal is moved into
// the view. Under a view that leaves the terminal no place, the session's bar says
// it. A web link pressed beside a document leaves the document as it was.
//
// Chrome and the panel are run as in chrome-panel.mjs, the panel's page as a tab.
// Run after npm run build: node test/e2e/chrome-panel-views.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { launchElectron, followMainLog, CHECKOUT_DIR } from './electron.mjs';
import { asClaude } from './fake-cli.mjs';

const require = createRequire(import.meta.url);
const CHROME = process.env.AGENT_TERM_CHROME || {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  linux: '/usr/bin/google-chrome',
}[process.platform];
if (!CHROME || !fs.existsSync(CHROME)) { console.log('SKIP chrome panel views: no Google Chrome here'); process.exit(0); }

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-views-')));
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

const LINK = 'https://example.com/c/1';
fs.mkdirSync(path.join(project, 'docs'), { recursive: true });
fs.writeFileSync(path.join(project, 'docs/plan.md'), `# The plan\n\n${'Some words of it, in a paragraph to read. '.repeat(20)}\n\n[The change](${LINK}).\n`);
const heardFile = path.join(tmp, 'heard');
fs.writeFileSync(heardFile, '');
const heard = () => fs.readFileSync(heardFile, 'utf8');
const cli = path.join(tmp, 'cli.js');
fs.writeFileSync(cli, `
for (let i = 1; i <= 90; i += 1) console.log('line ' + i + ' of the talk');
console.log('Wrote docs/plan.md');
console.log('See ${LINK}');
process.stdin.setRawMode(true);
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
  await page.evaluate(() => { document.hasFocus = () => false; });
  await app.evaluate(({ app: electron, BrowserWindow }) => { // a test takes no focus
    const win = BrowserWindow.getAllWindows()[0];
    win.show = () => {};
    win.focus = () => {};
    electron.focus = () => {};
  });
  const resize = (width, height) => app.evaluate(({ BrowserWindow }, to) => BrowserWindow.getAllWindows()[0].setContentSize(...to), [width, height]);
  await resize(1500, 860);
  await sleep(1200);
  await page.keyboard.press('Escape');
  await page.keyboard.type(asClaude(tmp, cli));

  context = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME, headless: !process.env.AGENT_TERM_E2E_WINDOW, viewport: { width: 380, height: 700 },
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'],
  });
  await context.route('https://example.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<title>One</title><p>one' }));
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: path.join(userData, 'chrome-panel', 'extension') });
  const panel = await context.newPage();
  panel.on('pageerror', (error) => errors.push(`panel: ${error.message}`));
  await panel.goto(`chrome-extension://${id}/panel.html`);
  const inPanel = () => panel.evaluate(() => !!window.agentTermPanel && !document.body.classList.contains('sheet'));
  const givenBack = () => until('the terminal in the window', async () => !(await inPanel()));

  // The middle of a text of the terminal's in the window, in its own rows or drawn ones.
  const find = (text) => page.evaluate((wanted) => {
    for (const row of document.querySelectorAll('.at-terminal-text > div, .xterm-rows > div')) {
      const words = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      const whole = row.textContent.replace(/\u00a0/g, ' ');
      const at = whole.indexOf(wanted);
      if (at < 0) continue;
      const range = document.createRange();
      let from = 0;
      for (let node = words.nextNode(); node; node = words.nextNode()) {
        const middle = at + Math.floor(wanted.length / 2) - from;
        if (middle < node.length) { range.setStart(node, middle); range.setEnd(node, middle + 1); break; }
        from += node.length;
      }
      const box = range.getBoundingClientRect();
      const spot = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const top = document.elementFromPoint(spot.x, spot.y);
      if (top && top.closest('.at-terminal-text, .xterm')) return spot;
    }
    return null;
  }, text);
  await until('the CLI known', () => panel.evaluate(() => !!document.querySelector('#sheet button.open'))); // a link in a plain shell leaves the terminal there
  const press = async (text) => {
    const at = await until(`${text} in the window`, () => find(text));
    await page.mouse.move(at.x + 20, at.y - 60);
    await page.mouse.move(at.x, at.y, { steps: 3 });
    await sleep(150);
    await page.mouse.down();
    await page.mouse.up();
  };
  // The way back that is in sight: nothing lies over it. And how much of the
  // terminal is in sight with it.
  const wayBack = () => page.evaluate(() => {
    const over = (el, whole = el) => {
      const box = el.getBoundingClientRect();
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      const top = document.elementFromPoint(x, y);
      return top && whole.contains(top) ? { x, y } : null;
    };
    const named = (name) => [...document.querySelectorAll('button')].filter((one) => one.textContent === name).map((one) => over(one)).filter(Boolean);
    const buttons = named('Take back');
    const toTab = [...named('Go to tab'), ...[...document.querySelectorAll('.at-panel-tabs button')].map((one) => over(one)).filter(Boolean)]; // in the session's bar, or by the tab's name
    const rows = [...document.querySelectorAll('.at-terminal-text > div, .xterm-rows > div')].filter((one) => one.textContent.trim() && over(one, one.closest('.at-terminal-text, .xterm'))).length;
    return { buttons: buttons.length, at: buttons[0], tabs: toTab.length, toTab: toTab[0], rows };
  });
  const saysSo = async (what) => {
    let last;
    await until(`${what}: one way back, and no terminal: ${JSON.stringify(last)}`, async () => { last = await wayBack(); return last.buttons === 1 && last.tabs === 1 && !last.rows; }, 6000)
      .catch((error) => { throw new Error(`${error.message} ${JSON.stringify(last)}`); });
  };
  const takeBack = async () => {
    const { at } = await wayBack();
    await page.mouse.click(at.x, at.y);
    await givenBack();
    await until('nothing in its place', async () => { const now = await wayBack(); return !now.buttons && now.rows; });
  };
  const count = (text) => log.text.split(text).length - 1;
  // Chrome comes forward, and the terminal stays where it is.
  const goToTab = async (what) => {
    const before = count('was asked for in its window');
    const { toTab } = await wayBack();
    await page.mouse.click(toTab.x, toTab.y);
    await until(`${what}: Chrome comes forward`, () => count('was asked for in its window') === before + 1);
    await sleep(300);
    assert.ok(await inPanel(), `${what}: the terminal stays in the panel`);
    await saysSo(what);
  };
  const picture = async (name) => { if (shots) { await sleep(700); await page.screenshot({ path: path.join(shots, `views-${name}.png`) }); } };
  const columns = () => page.evaluate(() => {
    const box = (one) => { const el = document.querySelector(one); if (!el) return null; const { x, width } = el.getBoundingClientRect(); return [Math.round(x), Math.round(width)]; };
    return { page: box('.md-viewer-body h1'), left: box('.at-terminal-side.left'), right: box('.at-terminal-side.right') };
  });
  const works = async (what) => {
    const before = heard().length;
    await page.keyboard.type('k');
    await until(`${what}: a key reaches the CLI`, () => heard().length === before + 1);
  };

  // ---- the terminal alone ----

  await press(LINK);
  await until('the terminal in the panel', inPanel);
  await saysSo('at home');
  await picture('home');
  await goToTab('at home');
  await takeBack();
  await works('at home');

  // ---- beside a document ----

  await press('docs/plan.md');
  await page.waitForSelector('.at-terminal-side.right.ready', { timeout: 15_000 });
  await sleep(800);
  const before = await columns();
  assert.ok(before.left && before.right, `three columns: ${JSON.stringify(before)}`);
  await picture('columns');
  await press(LINK);
  await until('the terminal in the panel', inPanel);
  await sleep(600);
  await picture('columns-away');
  await saysSo('beside a document');
  assert.deepEqual(await columns(), before, 'the document has not moved');
  await goToTab('beside a document');
  await takeBack();
  await sleep(600);
  assert.deepEqual(await columns(), before, 'nor when it is back');
  await works('beside a document');

  // ---- under one, where there is no room beside it ----

  await press(LINK);
  await until('the terminal in the panel', inPanel);
  await saysSo('again');
  await resize(900, 860);
  await page.waitForSelector('.at-terminal-side.right.under', { timeout: 8000 });
  await saysSo('under a document');
  await picture('under-away');
  await resize(1500, 860);
  await page.waitForSelector('.at-terminal-side.left', { timeout: 8000 });
  await saysSo('beside it once more');

  // ---- below a band over a part of the window ----

  const sizeChord = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('viewer-shortcut', 'size'));
  const inBar = () => page.locator('.at-chrome-away button').count();
  assert.equal(await inBar(), 0, 'the bar says nothing that is in sight below it');
  await sizeChord();
  await until('the view gone', async () => !(await page.locator('.at-terminal-side').count()));
  await sleep(700);
  await picture('split-away');
  await saysSo('below a band');
  assert.equal(await inBar(), 0);

  // ---- a view with no place for the terminal: the bar over it ----

  await sizeChord();
  await until('the pages over the whole window', () => page.locator('.vb-shell.open.vb-full').count());
  await sleep(700);
  await picture('pages-away');
  await saysSo('over the pages');
  assert.equal(await inBar(), 2);
  await goToTab('over the pages');
  // In a narrow window the session's own text gives way first, and the buttons never.
  for (const width of [640, 420]) {
    await resize(width, 700);
    await sleep(600);
    await picture(`bar-${width}`);
    const whole = await page.evaluate(() => {
      const bar = document.querySelector('.at-chrome').getBoundingClientRect();
      const isWhole = (one) => {
        const { left, right } = one.getBoundingClientRect();
        return left >= bar.left && right <= bar.right && one.scrollWidth <= one.clientWidth;
      };
      return { buttons: [...document.querySelectorAll('.at-chrome-away button')].every(isWhole), words: isWhole(document.querySelector('.at-chrome-away > span')) };
    });
    assert.deepEqual(whole, { buttons: true, words: width > 500 }, `at ${width}`);
  }
  await resize(1500, 860);
  await sleep(600);
  await saysSo('over the pages again');
  const { at } = await wayBack();
  await page.mouse.click(at.x, at.y);
  await givenBack();
  await until('the bar as it was', async () => !(await inBar()));
  assert.equal(await page.locator('.vb-shell.open.vb-full').count(), 1, 'the pages stay');
  assert.equal(await page.evaluate(() => !!document.activeElement.closest('#terminal')), false, 'and the terminal under them has no keyboard');
  // A link in the document itself.
  await page.click('.md-viewer-body a:visible', { modifiers: ['ControlOrMeta'] });
  await until('the terminal in the panel', inPanel);
  await saysSo('for a link in the document');
  await sizeChord();
  await until('a part of the window again', async () => !(await page.locator('.vb-shell.open.vb-full').count()));
  await saysSo('below the band again');
  await until('the bar as it was', async () => !(await inBar()));
  await takeBack();

  assert.deepEqual(errors, []);
  console.log('PASS chrome panel views: the way back wherever the terminal would be');
} finally {
  if (context) await context.close().catch(() => {});
  if (app) await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
