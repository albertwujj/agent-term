// A session picked in a window's picker comes forward where its terminal is, end
// to end: in Chrome, on the tab it was with, on older code too, and in its window once
// it was given back or was hidden. And what a closed or a hidden window means for its
// tabs: they close with it, or are with no session until it is opened again from one.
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
const windowCap = require(path.join(CHECKOUT_DIR, 'src', 'window-cap.js'));
const shots = process.env.AGENT_TERM_SHOTS;
const GRACE_MS = 2000; // a window that printed later than this ago is at work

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
  require(${JSON.stringify(path.join(CHECKOUT_DIR, 'src/relaunch.js'))}).spawnNewInstance = () => Object.assign(new EventEmitter(), { pid: 12345 });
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
  response.end(`<title>${request.url}</title><p>${request.url}</p><textarea id="note"></textarea>`);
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
      AGENT_TERM_WORKING_GRACE_MS: String(GRACE_MS), AGENT_TERM_CHROME_PANEL: '1', AGENT_TERM_CHROME_HOSTS_DIR: path.join(profile, 'NativeMessagingHosts'),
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
    one.showInactive = () => {};
    one.moveAbove = () => {};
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
const close = (win) => win.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
const isHidden = (win) => !!(sessionsLog.readActiveFile(userData, win.id) || {}).hiddenAt;
const inChrome = (win) => win.page.evaluate(() => !!document.querySelector('.at-panel-cover'));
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
  const shot = async (name) => {
    if (!shots) return;
    asked += 1;
    const { result } = await new Promise((resolve) => {
      answers.set(asked, resolve);
      cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: asked, method: 'Page.captureScreenshot', params: { format: 'png' } }) });
    });
    fs.writeFileSync(path.join(shots, name), Buffer.from(result.data, 'base64'));
  };
  const fronts = () => inPanel('fronts');
  const groups = () => inPanel('chrome.tabGroups.query({}).then((all) => all.map(({ title }) => title))');

  // Each session beside a page of its own, and then a page of none.
  await inPanel(haveSession('the alpha task'));
  await shows('chosen', 'alpha', 'the alpha task');
  await tabs.beta.bringToFront();
  await sleep(800);
  await press('the beta task');
  await shows('chosen', 'beta', 'the beta task');
  await tabs.mail.bringToFront();
  await sleep(800);

  // Picked with its window open, it comes forward in Chrome. Code that changed meanwhile
  // does not end it.
  checkout.commit();
  let third = await openWindow();
  await pick(third, alpha);
  await shows('picked', 'alpha', 'the alpha task');
  await until('the picker\'s window closes', () => third.over);
  await tabs.mail.bringToFront();
  await sleep(800);
  await alpha.page.click('.at-panel-cover button:text-is("Go to tab")');
  await shows('gone to from its window', 'alpha', 'the alpha task');
  assert.equal(await fronts(), 2, 'Chrome comes to the front for both');
  assert.equal(await came(alpha), 0, 'the window stays where it is');

  // Given back, it is in its window, and that is what is picked.
  await inPanel(`document.getElementById('yield').click()`);
  await until('its window comes with it', async () => (await came(alpha)) > 0 && !(await inChrome(alpha)));
  const before = await came(alpha);
  third = await openWindow();
  await pick(third, alpha);
  await until('its window comes forward', async () => (await came(alpha)) > before);
  await until('the picker\'s window closes', () => third.over);
  assert.equal(await fronts(), 2, 'and Chrome does not');
  await until('its tabs are in a group', async () => (await groups()).includes('the alpha task'));

  const answer = (win, button) => win.app.evaluate(({ dialog }, one) => {
    globalThis.__asked = null;
    dialog.showMessageBox = async (_window, box) => { globalThis.__asked = box; return { response: box.buttons.indexOf(one) }; };
  }, button);
  const askedOf = (win) => until('the question', () => win.app.evaluate(() => globalThis.__asked));

  // Its window closed, a tab the user keeps is with no session, until that is opened
  // again beside it. Its window comes back too, and not in front.
  await answer(alpha, 'Keep tab');
  await close(alpha);
  await until('alpha is hidden', () => isHidden(alpha));
  await until('its tab offers it', () => inPanel(`!!document.querySelector('#sheet button') && document.querySelector('#sheet button').textContent === 'Reopen: the alpha task'`));
  assert.equal(await front(), 'alpha');
  await until('its group is gone', async () => !(await groups()).includes('the alpha task'));
  await shot('close-detached.png');
  const cameSoFar = await came(alpha);
  await press('Reopen: the alpha task');
  await shows('opened again', 'alpha', 'the alpha task');
  await until('its window is in sight', () => !isHidden(alpha));
  assert.equal(await came(alpha), cameSoFar, 'and not in front of Chrome');
  assert.ok(await inChrome(alpha));
  await until('its group is back', async () => (await groups()).includes('the alpha task'));

  // With its terminal in Chrome, shown or not, the same: here its tabs close too, but for
  // the one that is pinned.
  await tabs.beta.bringToFront();
  await shows('beta', 'beta', 'the beta task');
  const pinned = await context.newPage(); // from beta's page, so with beta
  await pinned.goto(url('pinned'));
  await shows('pinned', 'pinned', 'the beta task');
  await inPanel('chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => chrome.tabs.update(tab.id, { pinned: true })).then(() => 0)');
  await tabs.beta.bringToFront();
  await tabs.beta.click('#note');
  await tabs.beta.keyboard.type('half written');
  await tabs.mail.bringToFront();
  await sleep(800);
  await answer(beta, 'Cancel');
  await close(beta);
  const { message, detail, buttons, defaultId } = await askedOf(beta);
  assert.deepEqual([message, detail], ['Close this window’s Chrome tab too?', `${await tabs.beta.title()} (has text you haven’t sent)`]);
  assert.deepEqual([buttons, defaultId], [['Close tab', 'Keep tab', 'Go to tab', 'Cancel'], 0]);
  await sleep(500);
  assert.ok(!isHidden(beta) && !tabs.beta.isClosed() && (await inChrome(beta)), 'nothing closes');
  // Or the user has a look at it first.
  await answer(beta, 'Go to tab');
  await close(beta);
  await shows('looked at', 'beta', 'the beta task');
  assert.ok(!isHidden(beta) && (await inChrome(beta)), 'nothing closes');
  await tabs.mail.bringToFront();
  await sleep(800);
  await tabs.beta.fill('#note', '');
  await answer(beta, 'Close tab');
  await close(beta);
  await until('beta is hidden', () => isHidden(beta));
  await until('its tab is closed', () => tabs.beta.isClosed());
  assert.ok(!tabs.mail.isClosed() && !tabs.alpha.isClosed() && !pinned.isClosed(), 'and no other, nor a pinned one');

  // Hidden, it is picked in its window, which comes forward.
  const chrome = await fronts();
  third = await openWindow();
  await pick(third, beta);
  await until('its window comes forward', async () => !isHidden(beta) && (await came(beta)) > 0);
  await until('the picker\'s window closes', () => third.over);
  assert.equal(await fronts(), chrome);

  // Not used for long, a window goes the same way, with no question. The user at its page
  // is use of it, and text they have not sent there keeps it.
  const clock = path.join(userData, 'input-clock.json');
  const now = JSON.parse(fs.readFileSync(clock, 'utf8'));
  const later = (minutes) => fs.writeFileSync(clock, JSON.stringify({ ...now, minutes: now.minutes + minutes })); // of use elsewhere
  const hide = async () => { await sleep(GRACE_MS); windowCap.sendControl(userData, alpha.id, 'hide'); };
  const stays = (why) => until(`it stays: ${why}`, () => alpha.log.text.includes(`staying: ${why}`));
  await tabs.alpha.bringToFront();
  await shows('alpha', 'alpha', 'the alpha task');
  later(1000);
  await tabs.alpha.click('#note');
  await hide();
  await stays('not stale');
  await tabs.alpha.keyboard.type('half written');
  await tabs.mail.bringToFront();
  await sleep(800);
  later(2000);
  await hide();
  await stays('text not sent in a tab');
  assert.ok(!isHidden(alpha) && !tabs.alpha.isClosed() && (await inChrome(alpha)));
  await tabs.alpha.fill('#note', '');
  await alpha.app.evaluate(({ dialog }) => { dialog.showMessageBox = () => { throw new Error('asked'); }; });
  await hide();
  await until('alpha is hidden', () => isHidden(alpha));
  await until('its tab is closed', () => tabs.alpha.isClosed());
  assert.ok(!(await inChrome(alpha)) && !tabs.mail.isClosed());

  // With its last tab closed in Chrome, a session has its terminal back, in its window.
  await beta.page.evaluate((address) => { window.pty.openURL(address); }, url('beta'));
  await shows('a link', 'beta', 'the beta task');
  await inPanel('chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => chrome.tabs.remove(tab.id))');
  await sleep(300);
  await pinned.close();
  await until('beta has its terminal', async () => !(await inChrome(beta)));
  assert.ok(!isHidden(beta));

  assert.deepEqual(await inPanel('wrong'), []);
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
