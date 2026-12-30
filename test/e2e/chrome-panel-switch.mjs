// The user switches to a window whose terminal is in Chrome. With one tab there, Chrome
// comes forward on it after a moment, which the window says; not where AgentTerm brought
// the window forward, a key is pressed, or the focus goes on. With several, the window lists
// them, and one that is pressed comes to the front. And the chord for the list of what
// can be opened, pressed in the panel: the window comes for it and stays, with nothing
// picked Chrome is back, and with a file picked the terminal is beside it.
//
// Chrome and the panel are run as in chrome-panel.mjs, the panel's page as a tab.
// Run after npm run build: node test/e2e/chrome-panel-switch.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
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
if (!CHROME || !fs.existsSync(CHROME)) { console.log('SKIP chrome panel switch: no Google Chrome here'); process.exit(0); }

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-switch-')));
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

const site = http.createServer((request, response) => {
  response.setHeader('content-type', 'text/html; charset=utf-8');
  response.end(`<title>${/[12]$/.test(request.url) ? 'The change' : 'Another'}</title><p>one`);
});
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
const [ONE, TWO, THREE] = [1, 2, 3].map((n) => `http://127.0.0.1:${site.address().port}/c/${n}`);
fs.mkdirSync(path.join(project, 'docs'), { recursive: true });
fs.writeFileSync(path.join(project, 'docs/plan.md'), `# The plan\n\n${'Some words of it, in a paragraph to read. '.repeat(20)}\n`);
const heardFile = path.join(tmp, 'heard');
fs.writeFileSync(heardFile, '');
const heard = () => fs.readFileSync(heardFile, 'utf8');
const cli = path.join(tmp, 'cli.js');
fs.writeFileSync(cli, `
for (let i = 1; i <= 90; i += 1) console.log('line ' + i + ' of the talk');
console.log('Wrote docs/plan.md');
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
  // The user's switches to this window and away from it, as unseen.cjs keeps the focus.
  const focus = (on) => app.evaluate(({ BrowserWindow }, to) => { const win = BrowserWindow.getAllWindows()[0]; if (to) win.focus(); else win.blur(); }, on);
  const resize = (width, height) => app.evaluate(({ BrowserWindow }, to) => BrowserWindow.getAllWindows()[0].setContentSize(...to), [width, height]);
  await resize(1500, 860);
  await sleep(1200);
  await page.keyboard.press('Escape');
  await page.keyboard.type(asClaude(tmp, cli));

  context = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME, headless: !process.env.AGENT_TERM_E2E_WINDOW, viewport: { width: 380, height: 700 },
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: path.join(userData, 'chrome-panel', 'extension') });
  const panel = await context.newPage();
  panel.on('pageerror', (error) => errors.push(`panel: ${error.message}`));
  await panel.goto(`chrome-extension://${id}/panel.html`);
  const inPanel = () => panel.evaluate(() => !!window.agentTermPanel && !document.body.classList.contains('sheet'));
  const givenBack = () => until('the terminal in the window', async () => !(await inPanel()));

  await until('the CLI known', () => panel.evaluate(() => !!document.querySelector('#sheet button.open')));
  const openLink = (url) => page.evaluate((to) => { window.pty.openURL(to); }, url);
  const said = () => page.evaluate(() => document.querySelector('.at-panel-cover .at-panel-said')?.textContent);
  const buttons = () => page.evaluate(() => [...document.querySelectorAll('.at-panel-cover button')].map((one) => [...one.childNodes].map((part) => part.textContent).join(' | ')));
  const inFront = () => panel.evaluate(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0].url);
  const count = (text) => log.text.split(text).length - 1;
  const went = () => count('was switched to; Chrome comes forward');
  const IN_CHROME = 'This terminal is in Chrome';
  const picture = async (name) => { if (shots) { await sleep(300); await page.screenshot({ path: path.join(shots, `switch-${name}.png`) }); } };
  const stays = async (what, before) => {
    await sleep(900);
    assert.equal(went(), before, `${what}: Chrome does not come forward`);
    assert.equal(await said(), IN_CHROME, what);
  };

  // ---- one tab ----

  await openLink(ONE);
  await until('the terminal in the panel', inPanel);
  await until('its tab, by name', async () => (await buttons()).join() === 'The change,Take back');
  assert.equal(await page.locator('.at-panel-tabs button').getAttribute('title'), ONE);
  await focus(false);
  await stays('nobody switched', 0);
  await panel.evaluate(async () => { const [tab] = await chrome.tabs.query({ url: '*://*/panel.html' }); await chrome.tabs.update((tab || await chrome.tabs.getCurrent()).id, { active: true }); });
  const began = Date.now();
  await focus(true);
  await until('it says where it goes', async () => (await said()) === 'Going to its tab in Chrome…', 400);
  assert.deepEqual(await buttons(), ['The change', 'Take back'], 'and nothing else changes');
  await picture('going');
  await until('Chrome comes forward', () => went() === 1);
  assert.ok(Date.now() - began >= 480, `after a moment: ${Date.now() - began} ms`);
  assert.equal(await inFront(), ONE);
  assert.ok(await inPanel(), 'the terminal stays there');
  await focus(false);
  await until('the words as they were', async () => (await said()) === IN_CHROME);

  await focus(true);
  await focus(false);
  await stays('the focus went on', 1);
  await focus(true);
  await app.evaluate(({ BrowserWindow }) => { // Playwright's own keys do not pass through the main process
    for (const type of ['keyDown', 'keyUp']) BrowserWindow.getAllWindows()[0].webContents.sendInputEvent({ type, keyCode: 'Shift' });
  });
  await stays('a key is pressed', 1);
  await focus(false);

  // ---- the list of what can be opened, from the panel ----

  const chord = () => panel.keyboard.press('ControlOrMeta+Shift+U');
  const selector = () => page.locator('.at-modal-overlay input').count();
  await panel.evaluate(() => window.agentTermPanel.terminal.focus());
  await chord();
  await until('the list, in the window', selector);
  await stays('AgentTerm brought the window', 1);
  assert.equal(await selector(), 1, 'the list is still there');
  await page.keyboard.press('Escape');
  await until('Chrome is back with nothing picked', () => count('was asked for in its window') === 1);
  assert.ok(await inPanel());
  await focus(false);

  // ---- several ----

  await openLink(TWO);
  await until('the second', async () => (await buttons()).length === 3);
  await openLink(THREE);
  await until('all three', async () => (await buttons()).length === 4);
  assert.deepEqual(await buttons(), ['Another | Last used', 'The change | /c/2', 'The change | /c/1', 'Take back']);
  assert.equal(await page.locator('.at-panel-tabs button').nth(1).getAttribute('title'), TWO);
  await page.evaluate(() => document.activeElement.blur());
  await focus(true);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await stays('several', 1);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'AnotherLast used', 'Enter goes to the last');
  await picture('several');
  const fits = () => page.evaluate(() => {
    const box = document.querySelector('.at-panel-cover .at-panel-words');
    const { top, bottom, left, right } = box.getBoundingClientRect();
    const place = document.querySelector('.at-panel-cover').getBoundingClientRect();
    return box.style.visibility === '' && top >= place.top && bottom <= place.bottom && left >= place.left && right <= place.right;
  });
  for (const [width, height] of [[1500, 860], [900, 500], [420, 320]]) {
    await resize(width, height);
    await sleep(500);
    assert.ok(await fits(), `the list fits at ${width}x${height}`);
    await picture(`several-${width}`);
  }
  await resize(1500, 860);
  await sleep(400);
  await page.locator('.at-panel-tabs button').nth(2).click();
  await until('Chrome comes forward', () => count('was asked for in its window') === 2);
  await until('on the tab pressed', async () => (await inFront()) === ONE);
  await until('which is the last used now', async () => (await buttons())[0] === 'The change | /c/1 | Last used');
  await focus(false);

  // One of them left, and a switch goes there.
  await panel.evaluate(async (urls) => { for (const tab of await chrome.tabs.query({})) if (urls.includes(tab.url)) await chrome.tabs.remove(tab.id); }, [ONE, THREE]);
  await until('one is left', async () => (await buttons()).join() === 'The change,Take back');
  await focus(true);
  await until('Chrome comes forward', () => went() === 2);
  assert.equal(await inFront(), TWO);
  await focus(false);

  // ---- a file picked ----

  await chord();
  await until('the list, in the window', selector);
  await page.keyboard.type('plan');
  await sleep(600);
  await page.keyboard.press('Enter');
  await page.waitForSelector('.md-viewer-body h1');
  await until('the terminal beside it', async () => !(await inPanel()) && !(await page.locator('.at-panel-cover').count()));
  await sleep(800);
  assert.equal(went(), 2, 'and the window stays');

  assert.deepEqual(errors, []);
  console.log('PASS chrome panel switch: to its one tab, a list of several, and the list of files from the panel');
} finally {
  if (context) await context.close().catch(() => {});
  if (app) await app.close().catch(() => {});
  site.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
