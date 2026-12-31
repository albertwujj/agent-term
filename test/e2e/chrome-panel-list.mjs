// What a window whose terminal is in Chrome has in its place: the session's tabs, by icon,
// title and site. Where the user comes to the window it stays, whether there is one or
// several, and Enter or a press goes to a tab. And the chord for the list of what can be
// opened, pressed in the panel: the window comes for it, with nothing picked Chrome is
// back, and with a file picked the terminal is beside it.
//
// Chrome and the panel are run as in chrome-panel.mjs, the panel's page as a tab.
// Run after npm run build: node test/e2e/chrome-panel-list.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { launchElectron, followMainLog, CHECKOUT_DIR } from './electron.mjs';
import { asClaude } from './fake-cli.mjs';
import { pressViewBar } from './view-switch.mjs';

const require = createRequire(import.meta.url);
const CHROME = process.env.AGENT_TERM_CHROME || {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  linux: '/usr/bin/google-chrome',
}[process.platform];
if (!CHROME || !fs.existsSync(CHROME)) { console.log('SKIP chrome panel list: no Google Chrome here'); process.exit(0); }

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-list-')));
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
  const icon = { '/icon-1.svg': '#1f883d', '/icon-2.svg': 'white' }[request.url]; // the second as a site has it for dark mode
  if (icon) {
    response.setHeader('content-type', 'image/svg+xml');
    response.end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="8" fill="${icon}"/></svg>`);
    return;
  }
  response.setHeader('content-type', 'text/html; charset=utf-8');
  response.end(`<link rel="icon" href="${/[12]$/.test(request.url) ? `/icon-${request.url.slice(-1)}.svg` : 'data:,'}"><title>${/[12]$/.test(request.url) ? 'The change' : 'Another'}</title><p>one`);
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
  const buttons = () => page.evaluate(() => [...document.querySelectorAll('.at-panel-cover button')].map((one) => [...one.childNodes].map((part) => part.textContent).filter(Boolean).join(' | ')));
  const inFront = () => panel.evaluate(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0].url);
  const count = (text) => log.text.split(text).length - 1;
  const gone = () => count('Chrome comes forward with it');
  const picture = async (name) => { if (shots) { await sleep(300); await page.screenshot({ path: path.join(shots, `list-${name}.png`) }); } };
  // The user comes to the window, whose page is told so by Electron only with a real focus.
  // What had the keyboard there has it still.
  const come = async () => {
    await focus(true);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  };
  const selected = () => page.evaluate(() => {
    const one = document.activeElement;
    return one.matches('.to-tab') && getComputedStyle(one).outlineStyle === 'solid' ? one.title : null; // and marked
  });
  const SITE = `127.0.0.1:${site.address().port}`;

  // ---- one tab ----

  await openLink(ONE);
  await until('the terminal in the panel', inPanel);
  // Named, and gone to by a button that says so: in a button of its own it was taken for a field.
  const only = () => page.evaluate(() => { const one = document.querySelector('.at-panel-cover .at-panel-tab'); return one && [...one.childNodes].map((part) => part.textContent).filter(Boolean).join(' | '); });
  await until('its tab, by title and site', async () => (await only()) === `The change | ${SITE}`);
  assert.deepEqual(await buttons(), ['Go to tab', 'Take back']);
  assert.equal(await page.locator('.at-panel-cover .to-tab').getAttribute('title'), ONE);
  await until('its icon', () => page.evaluate(() => { const icon = document.querySelector('.at-panel-tab img'); return icon && icon.src.startsWith('data:image/png') && icon.naturalWidth === 32; }));
  await focus(false);
  await panel.evaluate(async () => { await chrome.tabs.update((await chrome.tabs.getCurrent()).id, { active: true }); });
  await come();
  await sleep(1200);
  assert.equal(gone(), 0, 'the window stays');
  assert.equal(await selected(), ONE);
  await picture('one');
  await page.keyboard.press('Enter');
  await until('Chrome comes forward', () => gone() === 1);
  assert.equal(await inFront(), ONE);
  assert.ok(await inPanel(), 'the terminal stays there');
  await focus(false);

  // ---- the list of what can be opened, from the panel ----

  const chord = () => panel.keyboard.press('ControlOrMeta+Shift+U');
  const selector = () => page.locator('.at-modal-overlay input').count();
  await panel.evaluate(() => window.agentTermPanel.terminal.focus());
  await chord();
  await until('the list, in the window', selector);
  await page.keyboard.press('Escape');
  await until('Chrome is back with nothing picked', () => gone() === 2);
  assert.ok(await inPanel());
  await focus(false);

  // ---- several ----

  await openLink(TWO);
  await until('the second', async () => (await buttons()).length === 3);
  await openLink(THREE);
  await until('all three, by title', async () => { const now = await buttons(); return now.length === 4 && now[0].startsWith('Another'); });
  assert.deepEqual(await buttons(), [`Another | ${SITE} | Last used`, 'The change | /c/2', 'The change | /c/1', 'Take back']);
  assert.equal(await page.locator('.at-panel-tabs button').nth(1).getAttribute('title'), TWO);
  await focus(false);
  await come();
  assert.equal(await selected(), THREE, 'Enter goes to the last');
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
  await until('Chrome comes forward', () => gone() === 3);
  await until('on the tab pressed', async () => (await inFront()) === ONE);
  await until('which is the last used now', async () => (await buttons())[0] === 'The change | /c/1 | Last used');
  await focus(false);

  // Back in the window the last used is selected, though the order is another: after the
  // press on the third row, and after a tab chosen in Chrome itself.
  await come();
  assert.equal(await selected(), ONE, 'the one pressed, first now');
  await focus(false);
  await panel.evaluate(async (url) => { await chrome.tabs.update((await chrome.tabs.query({})).find((tab) => tab.url === url).id, { active: true }); }, TWO);
  await until('the one chosen in Chrome is first', async () => (await buttons())[0] === 'The change | /c/2 | Last used');
  await come();
  assert.equal(await selected(), TWO, 'the one chosen in Chrome');
  await page.keyboard.press('Tab');
  assert.equal(await selected(), ONE, 'the next, by the keyboard');
  await page.keyboard.press('Enter');
  await until('Chrome comes forward', () => gone() === 4);
  assert.equal(await inFront(), ONE);
  await until('which is first again', async () => (await buttons())[0] === 'The change | /c/1 | Last used');
  await focus(false);

  // A page with no icon has another in its place.
  // Each is on a ground it stands out from.
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.at-panel-tabs .icon')].map((one) => `${one.firstChild.nodeName} on ${getComputedStyle(one).backgroundColor}`)),
    ['IMG on rgb(241, 243, 244)', 'IMG on rgb(60, 64, 67)', 'svg on rgb(241, 243, 244)']);
  await panel.evaluate(async (urls) => { for (const tab of await chrome.tabs.query({})) if (urls.includes(tab.url)) await chrome.tabs.remove(tab.id); }, [ONE, THREE]);
  await until('one is left', async () => (await buttons()).join() === 'Go to tab,Take back' && (await only()) === `The change | ${SITE}`);

  // ---- a file picked ----

  await chord();
  await until('the list, in the window', selector);
  await page.keyboard.type('plan');
  await sleep(600);
  await page.keyboard.press('Enter');
  await page.waitForSelector('.md-viewer-body h1');
  await until('the terminal beside it', async () => !(await inPanel()) && !(await page.locator('.at-panel-cover').count()));
  await sleep(800);
  assert.equal(gone(), 4, 'and the window stays');

  // ---- the document open in the window, asked for from the panel ----

  // On the screen of the window, hidden there: Enter goes to it either way, for in
  // Chrome the user is not looking at it.
  const first = () => page.evaluate(() => { const row = document.querySelector('.at-vsel-row-selected'); return `${row.querySelector('.at-vsel-key').textContent.split('/').pop()} ${(row.querySelector('.at-vsel-state') || { textContent: '' }).textContent}`; });
  for (const mark of ['open', 'hidden']) {
    if (mark === 'hidden') { await pressViewBar(page); await until('rolled up', async () => !(await page.locator('.vb-shell.vb-md.open').count())); }
    await openLink(ONE);
    await until('the terminal in the panel', inPanel);
    if (mark === 'open') {
      // The list beside the document is as it is alone.
      await until('its tabs beside the document', () => page.evaluate(() => [...document.querySelectorAll('.at-panel-tabs button')].filter((one) => one.checkVisibility({ visibilityProperty: true })).map((one) => one.title).join() ).then((now) => now === [ONE, TWO].join()));
      await focus(true);
      const second = page.locator('.at-panel-tabs button:visible').nth(1);
      await second.click();
      await until('Chrome comes forward', () => gone() === 5);
      await until('its order', async () => (await page.locator('.at-panel-tabs button:visible').first().getAttribute('title')) === TWO);
      await focus(false);
      await come();
      assert.equal(await selected(), TWO, 'the last used, beside a document');
    }
    await focus(false);
    await sleep(600);
    await panel.evaluate(() => window.agentTermPanel.terminal.focus());
    await chord();
    await until('the list, in the window', () => page.locator('.at-vsel-row-selected').count());
    assert.equal(await first(), `plan.md ${mark}`);
    await page.keyboard.press('Enter');
    await until(`the terminal beside the ${mark} one`, async () => !(await inPanel()) && await page.locator('.vb-shell.vb-md.open').count() && !(await page.locator('.at-panel-cover').count()));
    await sleep(800);
    assert.equal(gone(), 5, 'and the window stays');
  }

  assert.deepEqual(errors, []);
  console.log('PASS chrome panel list: the tabs a window has in Chrome, and the list of files from the panel');
} finally {
  if (context) await context.close().catch(() => {});
  if (app) await app.close().catch(() => {});
  site.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
