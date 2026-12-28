// The agent prints that it changed a page, and the tab that has the page is
// loaded again where it is, behind whatever tab is in front. Text the user typed
// there and has not sent leaves it to the user, and a row of the panel says so.
// Another says that Chrome does not give the access this takes. A page only
// mentioned, and the line drawn again by the CLI, do nothing.
//
// Chrome and the panel are run as in chrome-panel-links.mjs. Chrome's own
// question for the access cannot be answered from here: it is given back in
// the settings.
// Run after npm run build: node test/e2e/chrome-panel-refresh.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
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
if (!CHROME || !fs.existsSync(CHROME)) { console.log('SKIP chrome panel refresh: no Google Chrome here'); process.exit(0); }

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-refresh-')));
const userData = path.join(tmp, 'app');
const profile = path.join(tmp, 'chrome');
const shots = process.env.AGENT_TERM_SHOTS;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const RESIZED_MS = 2000; // what comes this soon after a change of width is the CLI drawing again
const NOTHING_MS = 2200; // past the wait for the output to settle, and the refresh's own
async function until(what, check, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(50);
  }
}

// A page as Gerrit's are: its boxes are in a shadow root, one of them filled by
// the site with a draft that is saved, and beside icons, which an extension may
// not look into.
const asked = [];
const site = http.createServer((request, response) => {
  if (request.url === '/favicon.ico') { response.statusCode = 404; response.end(); return; }
  asked.push(request.headers.host.split(':')[0] + request.url);
  response.setHeader('content-type', 'text/html');
  response.end(`<title>Change 12345: Fix login</title><div id="host"></div><script>
    const root = document.getElementById('host').attachShadow({ mode: 'open' });
    root.innerHTML = '<svg width="9" height="9"><rect width="9" height="9"/></svg><textarea id="saved"></textarea><textarea id="reply"></textarea>';
    root.getElementById('saved').value = 'a draft that is saved';
  </script>`);
});
await new Promise((resolve) => site.listen(0, resolve));
const { port } = site.address();
const change = `http://127.0.0.1:${port}/c/platform/build/+/12345`;
const other = `http://localhost:${port}/c/platform/build/+/678`;
const early = `http://127.0.0.1:${port}/c/platform/build/+/999`;
const loads = (url) => asked.filter((one) => one === new URL(url).hostname + new URL(url).pathname).length;

// Prints as Claude Code does, a marked link broken over rows of its own.
const cli = path.join(tmp, 'cli.js');
fs.writeFileSync(cli, `
const [change, other, early] = ${JSON.stringify([change, other, early])};
let id = 0;
const line = (words, uri) => {
  const width = process.stdout.columns - 2;
  id += 1;
  const mark = (text) => '\\x1b]8;id=' + id + ';' + uri + '\\x07' + text + '\\x1b]8;;\\x07';
  const first = uri.slice(0, width - words.length);
  const rest = uri.slice(first.length).match(new RegExp('.{1,' + width + '}', 'g')) || [];
  return ['  ' + words + mark(first), ...rest.map((row) => '  ' + mark(row))];
};
let last = [];
const print = (rows) => { last = rows; process.stdout.write(rows.join('\\r\\n') + '\\r\\n'); };
process.stdin.setRawMode(true);
process.stdin.on('data', (data) => {
  const key = String(data);
  if (key === 'a') print(line('Page updated: ', change + '/comment/9f3c2d1a_77e0b1c4/'));
  if (key === 'o') print(line('Page updated: ', other));
  if (key === 'e') print(line('Page updated: ', early));
  if (key === 'm') print(line('I read ', change));
  if (key === 'r') process.stdout.write('\\x1b[' + last.length + 'A' + last.map((row) => '\\x1b[2K' + row).join('\\r\\n') + '\\r\\n');
});
console.log('READY');
`);

let app;
let context;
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
  await app.evaluate(({ app: electron, BrowserWindow }) => { // a test takes no focus from whoever is at the screen
    const win = BrowserWindow.getAllWindows()[0];
    win.show = () => {};
    win.focus = () => {};
    electron.focus = () => {};
    win.setSize(1200, 700); // no taller than the panel, on any screen: in a lower panel the text moves
  });
  await sleep(1200);
  await page.keyboard.press('Escape');
  await page.keyboard.type(asClaude(tmp, cli));
  await until('the CLI', () => page.evaluate(() => /READY/.test(document.querySelector('.xterm-rows').textContent)));
  await page.keyboard.type('hi\n'); // what it prints before a prompt may be an old conversation

  const extension = path.join(userData, 'chrome-panel', 'extension');
  context = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME, headless: !process.env.AGENT_TERM_E2E_WINDOW, viewport: { width: 380, height: 700 },
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const before = await context.newPage(); // open before the extension was there
  await before.goto(early);
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: extension });
  const panel = await context.newPage();
  panel.on('pageerror', (error) => errors.push(`panel: ${error.message}`));
  panel.on('console', (message) => { if (message.text().startsWith('[refresh]')) errors.push(message.text()); });
  await panel.goto(`chrome-extension://${id}/panel.html`);
  const inPanel = () => panel.evaluate(() => !document.body.classList.contains('sheet'));
  await panel.evaluate(haveSession());
  await until('the terminal in the panel', inPanel);

  const review = await context.newPage();
  await review.goto(change);
  const second = await context.newPage();
  await second.goto(other);
  assert.deepEqual([loads(change), loads(other)], [1, 1]);
  const key = async (name) => {
    await panel.bringToFront();
    await panel.evaluate(() => window.agentTermPanel.terminal.focus());
    await panel.keyboard.press(name);
  };
  const row = panel.locator('#updated');
  const place = async () => ({
    room: await panel.locator('#room').boundingBox(),
    ...await panel.evaluate(() => ({ text: document.querySelector('.xterm-screen').getBoundingClientRect().bottom, rows: window.agentTermPanel.terminal.rows })),
  });

  await sleep(RESIZED_MS);

  // Loaded again as it was, not taken to the comment, with the panel's tab in front.
  await key('a');
  await until('the change loaded again', () => loads(change) === 2);
  const said = panel.locator('.cu-toast');
  await said.waitFor({ timeout: 8000 });
  assert.equal(await said.innerText(), 'Page refreshed: Change 12345: Fix login');
  if (shots) { await sleep(300); await panel.screenshot({ path: path.join(shots, 'panel-refreshed.png') }); }
  assert.equal(review.url(), change);
  assert.equal(await panel.evaluate(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0].url.endsWith('/panel.html')), true);
  assert.equal(await row.isVisible(), false);
  const calm = await place();

  await until('the message gone by itself', async () => !(await said.count()));
  assert.deepEqual(await place(), calm, 'and nothing moved');

  await key('r');
  await sleep(NOTHING_MS);
  await key('m');
  await sleep(NOTHING_MS);
  assert.equal(loads(change), 2, 'drawn again, and mentioned');
  assert.equal(await said.count(), 0);

  // Text not sent.
  await review.bringToFront();
  await review.locator('#reply').click();
  await review.keyboard.type('half a thought');
  await key('a');
  await row.waitFor({ timeout: 8000 });
  assert.match(await row.innerText(), /Change 12345[\s\S]*not sent/);
  assert.deepEqual(await row.locator('button').allInnerTexts(), ['✕'], 'the browser has the refresh');
  // Over the terminal, whose text stays where it was.
  const [over, now] = [await row.boundingBox(), await place()];
  assert.ok(over.y + over.height <= now.room.y && now.room.y > calm.room.y, JSON.stringify([over, calm, now]));
  assert.ok(Math.abs(now.text - calm.text) < 1 && now.rows === calm.rows, JSON.stringify([calm, now]));
  if (shots) await panel.screenshot({ path: path.join(shots, 'panel-unsent.png') });
  assert.equal(loads(change), 2);
  assert.equal(await review.locator('#reply').inputValue(), 'half a thought');
  await review.locator('#reply').fill(''); // sent, or given up
  await key('a');
  await until('loaded again once the box is empty', () => loads(change) === 3);
  await until('the row gone', async () => !(await row.isVisible()));

  // Open before anything was watched: its box may be the user's, until it is loaded again.
  await key('e');
  await row.waitFor({ timeout: 8000 });
  assert.match(await row.innerText(), /not sent/);
  assert.equal(loads(early), 1);
  await before.reload();
  await until('the row gone with the user\'s own refresh', async () => !(await row.isVisible()));
  assert.equal(loads(early), 2);
  await key('e');
  await until('and by itself from then on', () => loads(early) === 3);

  // The access taken away in Chrome's settings, which is said at once.
  const settings = await context.newPage();
  await settings.goto('chrome://extensions');
  const access = (hostAccess) => settings.evaluate(([extensionId, how]) => chrome.developerPrivate.updateExtensionConfiguration({ extensionId, hostAccess: how }), [id, hostAccess]);
  const warning = panel.locator('#access');
  assert.equal(await warning.isVisible(), false, 'nothing to say while Chrome gives it');
  await panel.evaluate(() => { chrome.permissions.request = async (what) => { window.wanted = what; return false; }; });
  const everySite = { origins: ['http://*/*', 'https://*/*'] };
  await access('ON_CLICK');
  await panel.bringToFront();
  await warning.waitFor({ timeout: 8000 });
  assert.match(await warning.innerText(), /No comments on pages, and no refresh/);
  if (shots) await panel.screenshot({ path: path.join(shots, 'panel-access.png') });
  await warning.getByText('Allow').click();
  assert.deepEqual(await panel.evaluate(() => window.wanted), everySite);
  await panel.evaluate(() => { window.wanted = null; });
  // A page that was updated meanwhile says it instead.
  await key('o');
  await row.waitFor({ timeout: 8000 });
  assert.equal(await warning.isVisible(), false);
  assert.equal(loads(other), 1);
  assert.deepEqual(await row.locator('button').allInnerTexts(), ['Allow', '✕']);
  if (shots) await panel.screenshot({ path: path.join(shots, 'panel-updated.png') });
  await row.getByText('Allow').click();
  assert.deepEqual(await panel.evaluate(() => window.wanted), everySite);
  await row.getByText('✕').click();
  await access('ON_ALL_SITES');
  await key('o');
  await until('loaded again with the access back', () => loads(other) === 2);
  assert.equal(await row.isVisible(), false);
  // Closed, it is not said again, until the access was there once more.
  const taken = async (shows) => {
    await access('ON_CLICK');
    await panel.bringToFront();
    await sleep(700);
    assert.equal(await warning.isVisible(), shows);
  };
  await taken(true);
  await warning.getByText('✕').click();
  assert.equal(await panel.evaluate(() => !!localStorage.getItem('access-closed')), true);
  await access('ON_ALL_SITES');
  await until('the answer forgotten', () => panel.evaluate(() => !localStorage.getItem('access-closed')));
  await taken(true);
  await access('ON_ALL_SITES');
  await until('the row gone with the access', async () => !(await warning.isVisible()));

  // With the terminal given back and the panel still open.
  await panel.click('#yield');
  await until('given back', async () => !(await inPanel()));
  await sleep(RESIZED_MS);
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.press('a');
  await until('loaded again from the window', () => loads(change) === 4);

  assert.deepEqual(errors, [], 'no exceptions');
  console.log('PASS chrome panel refresh: loaded again in place, left to the user with unsent text there, and the missing access said');
} finally {
  if (context) await context.close().catch(() => {});
  if (app) await app.close().catch(() => {});
  site.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
