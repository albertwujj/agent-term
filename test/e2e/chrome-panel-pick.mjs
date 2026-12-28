// A session picked in a window's picker comes forward where its terminal is, end
// to end: in Chrome, on the tab it was with, whether its window is hidden, open or
// on older code; and in its window once it was given back. The picker's window
// closes, or stays on its picker if no other is in view to start a session from.
//
// Set up as chrome-panel-follow.mjs is, with the fake `claude` and the launches of
// chrome-panel-picker.mjs. Run after npm run build: node test/e2e/chrome-panel-pick.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { launchElectron, followMainLog, CHECKOUT_DIR } from './electron.mjs';
import { ownCheckout } from './own-checkout.mjs';
import { haveSession } from './panel-session.mjs';

const require = createRequire(import.meta.url);
const CHROME = process.env.AGENT_TERM_CHROME || {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  linux: '/usr/bin/google-chrome',
}[process.platform];
if (!CHROME || !fs.existsSync(CHROME)) { console.log('SKIP chrome panel pick: no Google Chrome here'); process.exit(0); }
const sessionsLog = require(path.join(CHECKOUT_DIR, 'src', 'sessions-log.js'));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-pickback-')));
const userData = path.join(tmp, 'app');
const profile = path.join(tmp, 'chrome');
const [home, bin, work] = ['home', 'bin', 'work'].map((name) => path.join(tmp, name));
for (const dir of [home, bin, work]) fs.mkdirSync(dir);
for (const rc of ['.bashrc', '.zshrc', '.profile']) fs.writeFileSync(path.join(home, rc), `export PATH='${bin}':"$PATH"\n`);
fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh
printf '\\033]0;✳ Claude Code\\007'
echo "claude is here"
while IFS= read -r line; do echo "heard: $line"; done
`, { mode: 0o755 });
const boot = path.join(tmp, 'boot.cjs');
fs.writeFileSync(boot, `
  const { EventEmitter } = require('node:events');
  globalThis.__launches = 0;
  require(${JSON.stringify(path.join(CHECKOUT_DIR, 'src/relaunch.js'))}).spawnNewInstance = () => {
    globalThis.__launches += 1;
    return Object.assign(new EventEmitter(), { pid: 12345 });
  };
  require(${JSON.stringify(path.join(CHECKOUT_DIR, 'src/main.js'))});
`);
const checkout = ownCheckout();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, check, ms = 12_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(50);
  }
}

const site = http.createServer((request, response) => {
  response.setHeader('content-type', 'text/html');
  response.end(`<title>${request.url}</title><p>${request.url}</p>`);
});
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
const url = (name) => `http://127.0.0.1:${site.address().port}/c/build/+/${name}`;

const apps = [];
const errors = [];
async function openWindow() {
  const app = await launchElectron({
    executablePath: require('electron'),
    args: ['--no-sandbox', '--disable-gpu', `--user-data-dir=${userData}`, boot],
    env: {
      ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), AGENT_TERM_START_CWD: work, ...checkout.env,
      AGENT_TERM_CHROME_PANEL: '1', AGENT_TERM_CHROME_HOSTS_DIR: path.join(profile, 'NativeMessagingHosts'),
    },
    timeout: 45_000,
  });
  apps.push(app);
  const log = await followMainLog(app);
  const win = { app, log, over: false };
  app.process().once('exit', () => { win.over = true; });
  win.page = await app.firstWindow();
  win.page.on('pageerror', (error) => errors.push(`window: ${error.message}`));
  await win.page.waitForSelector('.at-picker-input', { timeout: 30_000 });
  await until('panel server', () => /\[panel\] ready/.test(log.text));
  await app.evaluate(({ app: electron, BrowserWindow }) => { // a test takes no focus
    const [one] = BrowserWindow.getAllWindows();
    globalThis.__came = 0;
    one.show = () => { globalThis.__came += 1; };
    one.focus = () => {};
    electron.focus = () => {};
  });
  return win;
}
async function openSession(prompt) {
  const win = await openWindow();
  await win.page.keyboard.press('Escape');
  await win.page.click('.at-launcher-chip[data-cli="claude"]');
  await sleep(1500);
  await win.page.keyboard.type(prompt);
  await win.page.keyboard.press('Enter');
  win.id = (await until(`the session of ${prompt}`, () => sessionsLog.readLog(userData).find((event) => event.e === 'prompt' && event.prompt === prompt))).id;
  return win;
}
const came = (win) => win.app.evaluate(() => globalThis.__came);
const launches = (win) => win.app.evaluate(() => globalThis.__launches);
const close = (win) => win.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
const isHidden = (win) => !!(sessionsLog.readActiveFile(userData, win.id) || {}).hiddenAt;
const picker = (win) => win.page.evaluate(() => !!document.querySelector('.at-picker-input'));
const pick = (win, { id }) => win.page.click(`.at-picker-row[data-id="${id}"]`);

let context;
try {
  const alpha = await openSession('the alpha task'); // one by one: each window that starts builds the code
  const beta = await openSession('the beta task');

  context = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME, headless: !process.env.AGENT_TERM_E2E_WINDOW, viewport: null,
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging', '--window-size=1400,900'],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: path.join(userData, 'chrome-panel', 'extension') });
  const tabs = {};
  for (const name of ['beta', 'mail', 'alpha']) {
    tabs[name] = await context.newPage();
    if (name !== 'alpha') await tabs[name].goto(url(name));
  }
  // Chrome's side panel, as in chrome-panel-surface.mjs.
  await tabs.alpha.goto(`chrome-extension://${id}/panel.html`);
  await tabs.alpha.evaluate(() => {
    document.body.innerHTML = '<button id="open">open</button>';
    document.getElementById('open').onclick = async () => chrome.sidePanel.open({ windowId: (await chrome.windows.getCurrent()).id });
  });
  await tabs.alpha.click('#open');
  await tabs.alpha.goto(url('alpha'));
  const target = await until('the side panel', async () => (await cdp.send('Target.getTargets')).targetInfos.find((one) => one.url.endsWith('/panel.html')));
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: false });
  const answers = new Map();
  let asked = 0;
  cdp.on('Target.receivedMessageFromTarget', ({ message }) => {
    const answer = JSON.parse(message);
    if (answers.has(answer.id)) { answers.get(answer.id)(answer); answers.delete(answer.id); }
  });
  const inPanel = async (expression) => {
    const { result } = await new Promise((resolve) => {
      asked += 1;
      answers.set(asked, resolve);
      cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: asked, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }) });
    });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception.description);
    return result.result.value;
  };
  await inPanel(`window.wrong = []; addEventListener('error', (e) => wrong.push(e.message)); addEventListener('unhandledrejection', (e) => wrong.push(String(e.reason)));
    window.fronts = 0; { const { update } = chrome.windows; chrome.windows.update = (id, to) => { if (to.focused) fronts += 1; return update.call(chrome.windows, id, to); }; } 0`);
  const press = (label) => until(`a button: ${label}`, () => inPanel(`(() => {
    const button = [...document.querySelectorAll('#sheet button, #others')].find((one) => one.textContent.startsWith(${JSON.stringify(label)}));
    if (button) button.click();
    return !!button;
  })()`));
  const front = () => inPanel('chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab.title.split("/").pop())');
  const state = async () => JSON.stringify([await front(), await inPanel(`document.getElementById('title').textContent`), await inPanel(`!document.body.classList.contains('sheet')`)]);
  const shows = (what, tab, title) => until(`${what}: ${title} beside ${tab}`, async () => (await state()) === JSON.stringify([tab, title, true]));
  const fronts = () => inPanel('fronts');

  // Each session beside a page of its own, and then a page of none.
  await inPanel(haveSession('the alpha task'));
  await shows('chosen', 'alpha', 'the alpha task');
  await tabs.beta.bringToFront();
  await sleep(800);
  await press('Sessions');
  await press('the beta task');
  await shows('chosen', 'beta', 'the beta task');
  await tabs.mail.bringToFront();
  await sleep(800);

  // Its window closed, the session goes on in Chrome, which is where it is picked.
  await close(alpha);
  await until('alpha is hidden', () => isHidden(alpha));
  assert.equal(await launches(alpha), 0, 'the other window is there to start from');
  let third = await openWindow();
  await pick(third, alpha);
  await shows('picked', 'alpha', 'the alpha task');
  assert.equal(await fronts(), 1, 'Chrome comes to the front');
  await until('the picker\'s window closes', () => third.over);
  assert.ok(isHidden(alpha) && (await came(alpha)) === 0, 'and its own window stays hidden');

  // With both hidden, the picker's window is the one left to start from. Code
  // that changed meanwhile does not end a session that is in Chrome.
  await close(beta);
  await until('beta is hidden', () => isHidden(beta));
  await until('a fresh window is asked for', async () => (await launches(beta)) === 1);
  third = await openWindow();
  checkout.commit();
  await pick(third, beta);
  await shows('picked', 'beta', 'the beta task');
  await until('the picker\'s window stays, with its picker', () => picker(third));
  await tabs.mail.bringToFront();
  await sleep(800);
  await pick(third, beta);
  await shows('the one shown, picked from another tab', 'beta', 'the beta task');
  await until('the picker again', () => picker(third));
  await sleep(300);
  await pick(third, alpha);
  await shows('and the other', 'alpha', 'the alpha task');
  await until('the picker again', () => picker(third));
  assert.equal(await fronts(), 4);
  assert.ok(!third.over && !alpha.over && !beta.over);
  assert.ok(isHidden(alpha) && isHidden(beta));

  // Given back, it is in its window, and that is what is picked.
  await inPanel(`document.getElementById('yield').click()`);
  await until('its window comes back with it', async () => !isHidden(alpha) && (await alpha.page.locator('.at-panel-cover').count()) === 0);
  const before = await came(alpha);
  await sleep(300);
  await pick(third, alpha);
  await until('its window comes forward', async () => (await came(alpha)) > before);
  await until('the picker\'s window closes', () => third.over);
  assert.equal(await fronts(), 4, 'and Chrome does not');

  // Taken again with its window open, it is picked in Chrome, or gone to from its
  // window, which stays as it is.
  await press('Take back');
  await shows('taken', 'alpha', 'the alpha task');
  await tabs.mail.bringToFront();
  await sleep(800);
  const shownBefore = await came(alpha);
  third = await openWindow();
  await pick(third, alpha);
  await shows('picked with its window open', 'alpha', 'the alpha task');
  await until('the picker\'s window closes', () => third.over);
  await tabs.mail.bringToFront();
  await sleep(800);
  await alpha.page.click('.at-panel-cover button:text-is("Go to tab")');
  await shows('gone to from its window', 'alpha', 'the alpha task');
  assert.equal(await fronts(), 6, 'Chrome comes to the front for both');
  assert.equal(await alpha.page.locator('.at-panel-cover').count(), 1, 'and the terminal stays there');
  assert.equal(await came(alpha), shownBefore, 'the window stays where it is');

  // With the panel closed, a hidden session is its window's again, and is picked there.
  assert.deepEqual(await inPanel('wrong'), []);
  await context.close();
  context = null;
  await until('the terminal is back', async () => (await beta.page.locator('.at-panel-cover').count()) === 0);
  assert.ok(isHidden(beta), 'its window does not come by itself');

  assert.deepEqual(errors, [], 'no exceptions');
  console.log('PASS chrome panel pick');
} catch (error) {
  for (const app of apps) console.log((await followMainLog(app).then((log) => log.text, () => '')).split('\n').filter((l) => /\[(panel|picker|resume|new-code|auto-hide|main)\]/.test(l)).slice(-10).join('\n').slice(0, 1800), '\n--');
  throw error;
} finally {
  if (context) await context.close().catch(() => {});
  for (const app of apps) await app.close().catch(() => {});
  checkout.remove();
  site.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
