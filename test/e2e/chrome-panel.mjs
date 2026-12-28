// The terminal in the Chrome side panel, end to end: the app, Chrome's native
// messaging, the helper and the extension, with a CLI printing all the while.
// Ten times over it is taken and given back, and nothing is lost: every line
// printed is in the panel once, though the CLI prints its screen again at each
// change of width, every key typed there reaches the CLI once, and the panel
// is what the window's own terminal is. Given back, the window scrolls at once.
//
// Chrome runs on a profile of its own, and its helper is registered in that
// profile. The panel's page is opened as a tab, as wide as a side panel: Chrome
// opens the panel itself on a press in its toolbar only.
// Run after npm run build: node test/e2e/chrome-panel.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { launchElectron, followMainLog, CHECKOUT_DIR } from './electron.mjs';
import { asClaude } from './fake-cli.mjs';
import { haveSession } from './panel-session.mjs';

const require = createRequire(import.meta.url);
const CHROME = process.env.AGENT_TERM_CHROME || {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  linux: '/usr/bin/google-chrome',
}[process.platform];
if (!CHROME || !fs.existsSync(CHROME)) { console.log('SKIP chrome panel: no Google Chrome here'); process.exit(0); }

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-panel-')));
const userData = path.join(tmp, 'app');
const profile = path.join(tmp, 'chrome');
const typedFile = path.join(tmp, 'typed');
const shots = process.env.AGENT_TERM_SHOTS;
fs.writeFileSync(typedFile, '');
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

let app;
let browser;
try {
  app = await launchElectron({
    executablePath: require('electron'),
    args: ['--no-sandbox', `--user-data-dir=${userData}`, CHECKOUT_DIR],
    env: { ...process.env, AGENT_TERM_CHROME_PANEL: '1', AGENT_TERM_CHROME_HOSTS_DIR: path.join(profile, 'NativeMessagingHosts') },
    timeout: 45_000,
  });
  const log = await followMainLog(app);
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(`window: ${error.message}`));
  await page.waitForSelector('.xterm-helper-textarea', { timeout: 30_000 });
  await until('panel server', () => /\[panel\] ready/.test(log.text));
  // Given back, the window comes forward; a test takes no focus to do it.
  await app.evaluate(({ app: electron, BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.show = () => {};
    win.focus = () => {};
    electron.focus = () => {};
  });
  await sleep(1200);
  await page.keyboard.press('Escape');
  await page.keyboard.type(asClaude(tmp, path.join(CHECKOUT_DIR, 'test/fixtures/inline-cli.js'), typedFile));
  const rowsOf = (target) => target.evaluate(() => [...document.querySelectorAll('.xterm-rows > div')].map((row) => row.textContent.replace(/\u00a0/g, ' ').trimEnd()));
  await until('the CLI', async () => (await rowsOf(page)).some((row) => /^L000/.test(row)));
  const homeCols = async () => Number(((await rowsOf(page)).join('\n').match(/(\d+) columns/) || [])[1]);
  const wide = await until('its width', homeCols);

  browser = await chromium.launch({
    executablePath: CHROME, headless: !process.env.AGENT_TERM_E2E_WINDOW,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging', `--user-data-dir=${profile}`],
  }).catch(async () => null);
  let context;
  if (browser) context = await browser.newContext();
  else {
    context = await chromium.launchPersistentContext(profile, {
      executablePath: CHROME, headless: !process.env.AGENT_TERM_E2E_WINDOW, viewport: { width: 380, height: 900 },
      ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'],
    });
    browser = context.browser() || { close: () => context.close(), newBrowserCDPSession: null };
  }
  const cdp = await browser.newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: path.join(userData, 'chrome-panel', 'extension') });
  const panel = await context.newPage();
  panel.on('pageerror', (error) => errors.push(`panel: ${error.message}`));
  await panel.setViewportSize({ width: 380, height: 900 });
  await panel.goto(`chrome-extension://${id}/panel.html`);
  const inPanel = () => panel.evaluate(() => !document.body.classList.contains('sheet'));
  await panel.evaluate(haveSession());
  await until('the panel has the terminal', inPanel);

  const linesOf = () => panel.evaluate(() => {
    const { terminal } = window.agentTermPanel;
    const buffer = terminal.buffer.active;
    const out = [];
    for (let i = 0; i < buffer.length; i += 1) out.push(buffer.getLine(i).translateToString(true));
    return { rows: out, cols: terminal.cols, height: terminal.rows, x: buffer.cursorX, y: buffer.cursorY };
  });
  const narrow = (await linesOf()).cols;
  assert.ok(narrow >= 36 && narrow < 60, `a side panel's width: ${narrow} columns`);

  let keys = '';
  const type = async (text) => { keys += text; await panel.keyboard.type(text); };
  const TIMES = 10;
  for (let i = 0; i < TIMES; i += 1) {
    await until('the CLI has the panel\'s width', async () => (await linesOf()).rows.some((row) => row.includes(`${narrow} columns`)));
    assert.equal(await page.locator('.at-panel-cover').count(), 1, 'the window says where its terminal is');
    await type(`k${i}`);
    await sleep(150 + 37 * i); // at another point of the output each time
    if (i % 2) await panel.click('#yield'); else await page.click('.at-panel-cover button:text-is("Take back")');
    await until('given back', async () => !(await inPanel()));
    await until('the window\'s width again', async () => (await homeCols()) === wide);
    await sleep(60 + 23 * i);
    await panel.click('text=Take back');
    await until('taken again', inPanel);
  }

  // Still, so that the two can be compared: what the panel has read, and what
  // it is given anew by the window's own terminal.
  await type('!');
  await sleep(500);
  const read = await linesOf();
  await panel.click('#yield');
  await until('given back', async () => !(await inPanel()));
  await until('the window\'s width again', async () => (await homeCols()) === wide);
  await sleep(300);
  if (shots) await page.screenshot({ path: path.join(shots, 'window-after.png') });
  // The scrollbar knows of the rows that were taken out: the wheel's first notch
  // moves the text.
  const atEnd = await rowsOf(page);
  const { width, height } = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  await page.mouse.move(width / 2, height / 2);
  await page.mouse.wheel(0, -100);
  await sleep(400);
  assert.notDeepEqual(await rowsOf(page), atEnd, 'the window scrolls at once');
  await panel.click('text=Take back');
  await until('taken again', inPanel);
  await sleep(400);
  const given = await linesOf();
  if (shots) await panel.screenshot({ path: path.join(shots, 'panel.png') });
  const numbers = (rows) => rows.map((row) => (row.match(/^L(\d{5})/) || [])[1]).filter(Boolean).map(Number);
  for (const [name, state] of [['read', read], ['given', given]]) {
    const seen = numbers(state.rows);
    const last = seen[seen.length - 1];
    const missing = [];
    for (let n = 1; n <= last; n += 1) if (!seen.includes(n)) missing.push(n);
    assert.deepEqual(missing, [], `${name}: no line is lost of ${last}`);
    const repeated = seen.length - new Set(seen).size;
    const boxes = state.rows.filter((row) => row.startsWith('> ')).length - 1;
    console.log(`  ${name}: ${last} lines, none lost, ${repeated} repeated, ${boxes} stale prompt boxes, ${state.cols}x${state.height}`);
    assert.equal(repeated, 0, `${name}: lines are there twice`);
    assert.equal(boxes, 0, `${name}: prompt boxes are left`);
  }
  const answers = fs.readFileSync(typedFile, 'utf8').match(/\x1b\[[?>]?[\d;]*[cR]/g) || [];
  const typed = fs.readFileSync(typedFile, 'utf8').replace(/\x1b\[[?>]?[\d;]*[cRIO]/g, '');
  assert.equal(typed, keys, 'each key reaches the CLI once, in order');
  assert.equal(answers.length, 2, 'its questions about the terminal are answered once each');

  // Chrome gone is the terminal back.
  await browser.close();
  browser = null;
  await until('the terminal back when Chrome quits', async () => (await page.locator('.at-panel-cover').count()) === 0);
  await until('at its own width', async () => (await homeCols()) === wide);
  assert.deepEqual(errors, [], 'no exceptions');
  console.log(`PASS chrome panel: ${TIMES} times to ${narrow} columns and back to ${wide}`);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (app) await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
