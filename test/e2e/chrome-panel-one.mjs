// One Chrome window at a time has the panel, and what is opened from AgentTerm is
// there. Two Chrome windows, each with Chrome's real side panel in turn, and two
// AgentTerm windows. A link to a page that is open in the other Chrome window
// brings its tab over as it is, unless it is pinned. A panel opened in the other
// window has the terminal the first one had, which closes, with no change of width
// for the CLI in between, and it knows which session each tab was with.
//
// Run after npm run build: node test/e2e/chrome-panel-one.mjs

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
if (!CHROME || !fs.existsSync(CHROME)) { console.log('SKIP chrome panel one: no Google Chrome here'); process.exit(0); }

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-one-')));
const userData = path.join(tmp, 'app');
const profile = path.join(tmp, 'chrome');
const shots = process.env.AGENT_TERM_SHOTS;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, check, ms = 12_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(25);
  }
}

const site = http.createServer((request, response) => {
  const name = request.url.split('/').pop();
  response.setHeader('content-type', 'text/html');
  response.end(`<title>Change ${name}</title><a id="on" href="/c/build/+/606">on</a><textarea id="note"></textarea><div style="height:3000px"></div>`);
});
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
const pageAt = (name) => `http://127.0.0.1:${site.address().port}/c/build/+/${name}`;

// Says who it is, counts the changes of size it is told of, and prints what a
// file asks for, so that it can speak while its terminal is not shown.
const cli = path.join(tmp, 'cli.js');
fs.writeFileSync(cli, `
const fs = require('fs');
const [name] = process.argv.slice(2);
const file = (kind) => ${JSON.stringify(tmp)} + '/' + name + '.' + kind;
for (const kind of ['sizes', 'typed', 'say']) fs.writeFileSync(file(kind), '');
for (let i = 1; i <= 60; i += 1) console.log(name + ' line ' + i);
process.stdout.on('resize', () => { fs.appendFileSync(file('sizes'), process.stdout.columns + '\\n'); console.log(name + ' at ' + process.stdout.columns); });
process.stdin.setRawMode(true);
process.stdin.on('data', (data) => fs.appendFileSync(file('typed'), data));
let said = 0;
setInterval(() => {
  const all = fs.readFileSync(file('say'), 'utf8');
  if (all.length > said) { process.stdout.write(all.slice(said).replace(/\\n/g, '\\r\\n')); said = all.length; }
}, 50);
console.log(name + ' READY');
`);
const read = (name, kind) => fs.readFileSync(path.join(tmp, `${name}.${kind}`), 'utf8');
const say = (name, text) => fs.appendFileSync(path.join(tmp, `${name}.say`), `${text}\n`);

const apps = [];
const errors = [];
async function openWindow(name) {
  const cwd = path.join(tmp, name);
  fs.mkdirSync(cwd);
  const app = await launchElectron({
    executablePath: require('electron'),
    args: ['--no-sandbox', `--user-data-dir=${userData}`, CHECKOUT_DIR],
    env: {
      ...process.env, AGENT_TERM_START_CWD: cwd, AGENT_TERM_CHROME_PANEL: '1',
      AGENT_TERM_CHROME_HOSTS_DIR: path.join(profile, 'NativeMessagingHosts'),
    },
    timeout: 45_000,
  });
  apps.push(app);
  const log = await followMainLog(app);
  const page = await app.firstWindow();
  page.on('pageerror', (error) => errors.push(`${name}: ${error.message}`));
  await page.waitForSelector('.xterm-helper-textarea', { state: 'attached', timeout: 30_000 });
  await until('panel server', () => /\[panel\] ready/.test(log.text));
  await app.evaluate(({ app: electron, BrowserWindow }) => { // a test takes no focus from whoever is at the screen
    const win = BrowserWindow.getAllWindows()[0];
    win.show = () => {};
    win.focus = () => {};
    electron.focus = () => {};
  });
  await app.evaluate(({ shell }) => {
    globalThis.handed = [];
    shell.openExternal = (link) => { globalThis.handed.push(link); return Promise.resolve(); };
  });
  await sleep(1000);
  await page.keyboard.press('Escape');
  await page.keyboard.type(asClaude(path.join(tmp, `${name}-cli`), cli, name));
  await until(`${name}'s CLI`, () => page.evaluate((text) => document.querySelector('.xterm-rows').textContent.includes(text), `${name} READY`));
  return { app, page, takes: () => log.text.split('[panel] taken').length - 1 };
}

let context;
try {
  const alpha = await openWindow('alpha');
  const beta = await openWindow('beta');
  const isBack = (win) => async () => (await win.page.locator('.at-panel-cover').count()) === 0;

  context = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME, headless: !process.env.AGENT_TERM_E2E_WINDOW, viewport: null,
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging', '--window-size=1400,900'],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const worker = context.waitForEvent('serviceworker');
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: path.join(userData, 'chrome-panel', 'extension') });
  const chromeDoes = await worker;
  // Chrome does not say here which window one is in.
  const panels = () => chromeDoes.evaluate(async () => (await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] })).length);
  const tabOf = (address) => chromeDoes.evaluate(async (want) => {
    const tab = (await chrome.tabs.query({})).filter((one) => (one.url || one.pendingUrl) === want);
    return tab.map(({ id: tabId, windowId, active, pinned }) => ({ tabId, windowId, active, pinned }));
  }, address);

  // The side panel opens on a press in a page of the extension, as in
  // chrome-panel-surface.mjs, and is spoken to over a session of its own.
  const answers = new Map();
  let asked = 0;
  cdp.on('Target.receivedMessageFromTarget', ({ message }) => {
    const answer = JSON.parse(message);
    if (answers.has(answer.id)) { answers.get(answer.id)(answer); answers.delete(answer.id); }
  });
  async function openPanel(windowId) {
    const opens = context.waitForEvent('page');
    await chromeDoes.evaluate((args) => chrome.tabs.create({ ...args, active: false }), { windowId, url: `chrome-extension://${id}/box.html#0` });
    const press = await opens;
    await press.waitForLoadState();
    await press.evaluate((into) => {
      document.body.innerHTML = '<button id="open">open</button>';
      document.getElementById('open').onclick = () => { chrome.sidePanel.open({ windowId: into }); };
    }, windowId);
    const had = new Set((await cdp.send('Target.getTargets')).targetInfos.map(({ targetId }) => targetId));
    await press.click('#open');
    const target = await until('a side panel', async () => (await cdp.send('Target.getTargets')).targetInfos.find((one) => one.url.endsWith('/panel.html') && !had.has(one.targetId)));
    await press.close();
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: false });
    const inPanel = async (expression) => {
      const { result } = await new Promise((resolve) => {
        asked += 1;
        answers.set(asked, resolve);
        cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: asked, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }) });
      });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception.description);
      return result.result.value;
    };
    await until('its page', () => inPanel('!!window.agentTermPanel').catch(() => false));
    await inPanel(`window.wrong = []; addEventListener('error', (e) => wrong.push(e.message)); addEventListener('unhandledrejection', (e) => wrong.push(String(e.reason))); 0`);
    return {
      inPanel,
      shows: (name) => inPanel(`(() => { const b = agentTermPanel.terminal.buffer.active;
        return !document.body.classList.contains('sheet')
          && Array.from({ length: b.length }, (_, y) => b.getLine(y).translateToString(true)).includes('${name} READY'); })()`),
      press: (label) => until(`a button: ${label}`, () => inPanel(`(() => {
        const button = [...document.querySelectorAll('#sheet button, #others')].find((one) => one.textContent.startsWith(${JSON.stringify(label)}));
        if (button) button.click();
        return !!button;
      })()`)),
    };
  }
  const clicking = (win, link) => win.page.evaluate((address) => { window.pty.openURL(address); }, link);

  // The first Chrome window: alpha beside its page, then beta beside its own.
  const one = context.pages()[0];
  await one.goto(pageAt(101));
  const [{ windowId: first }] = await tabOf(pageAt(101));
  const panel = await openPanel(first);
  await one.bringToFront();
  await panel.inPanel(haveSession('alpha'));
  await until('alpha', () => panel.shows('alpha'));
  await clicking(beta, pageAt(202));
  await until('beta with its page', () => panel.shows('beta'));

  // The second: a page with something half written, one that is pinned, and a third.
  const opensSecond = context.waitForEvent('page');
  const second = await chromeDoes.evaluate((url) => chrome.windows.create({ url }).then(({ id: windowId }) => windowId), pageAt(303));
  const other = await opensSecond;
  await other.waitForLoadState();
  await other.fill('#note', 'half written');
  await other.evaluate(() => { window.scrollTo(0, 700); });
  await chromeDoes.evaluate(async ([windowId, pinned, last]) => {
    await chrome.tabs.create({ windowId, url: pinned, pinned: true });
    await chrome.tabs.create({ windowId, url: last });
  }, [second, pageAt(404), pageAt(505)]);
  await until('both there', async () => (await tabOf(pageAt(404))).length && (await tabOf(pageAt(505))).length);

  // A link to a page that is open there: its tab comes over, as it was.
  const [was] = await tabOf(pageAt(303));
  assert.equal(was.windowId, second);
  await clicking(alpha, pageAt(303));
  await until('alpha with it', () => panel.shows('alpha'));
  assert.deepEqual(await tabOf(pageAt(303)), [{ tabId: was.tabId, windowId: first, active: true, pinned: false }], 'the same tab, once');
  assert.deepEqual(await other.evaluate(() => [document.getElementById('note').value, Math.round(window.scrollY)]), ['half written', 700]);
  assert.equal((await tabOf(pageAt(505)))[0].windowId, second, 'the other window keeps the rest');

  // One that is pinned there has its place, and is opened here as well.
  await clicking(alpha, pageAt(404));
  const four = await until('opened here', async () => { const all = await tabOf(pageAt(404)); return all.length === 2 && all; });
  assert.deepEqual(four.map(({ windowId, pinned }) => [windowId === second, pinned]).sort(), [[false, false], [true, true]]);

  // A page that no session knows, which alpha went on to with its tab.
  await other.bringToFront();
  await sleep(600);
  await other.click('#on');
  await other.waitForURL('**/606');
  await sleep(800);
  assert.ok(await panel.shows('alpha'));

  // The panel opens in the second window, on a page of no session: it says so, and
  // has the terminal the first one had, which closes. The CLI is not told of a change.
  await sleep(1200);
  const sizes = read('alpha', 'sizes');
  const opened = Date.now();
  const moved = await openPanel(second);
  await until('the page is with none', () => moved.inPanel(`document.getElementById('sheet').textContent.startsWith('No session in this tab')`));
  await until('the first is closed', async () => (await panels()) === 1);
  const took = Date.now() - opened;
  assert.equal(read('alpha', 'sizes'), sizes, 'no change of size');
  assert.equal(await alpha.page.locator('.at-panel-cover').count(), 1, 'alpha stays in Chrome');
  await moved.inPanel(haveSession('Change 101')); // alpha, by its page
  await until('alpha there', () => moved.shows('alpha'));
  assert.equal(read('alpha', 'sizes'), sizes, 'nor then');
  await until('beta, which waited in the first, is back in its window', isBack(beta));
  assert.equal((await tabOf(pageAt(101)))[0].windowId, first, 'the first window stays, with its tabs');

  // Links go there now, and the tab of one comes along.
  await clicking(beta, pageAt(202));
  await until('beta with its page', () => moved.shows('beta'));
  assert.deepEqual((await tabOf(pageAt(202))).map(({ windowId, active }) => [windowId, active]), [[second, true]]);

  // A tab taken over by hand is still with its session.
  await chromeDoes.evaluate(async ([tabId, windowId]) => {
    await chrome.tabs.move(tabId, { windowId, index: -1 });
    await chrome.tabs.update(tabId, { active: true });
  }, [was.tabId, second]);
  await until('alpha with its tab', () => moved.shows('alpha'));
  assert.deepEqual(await moved.inPanel('wrong'), []);

  // Opened in the first again, on alpha's page while the second shows beta: the
  // page in front says whose it is.
  await clicking(beta, pageAt(202));
  await until('beta again', () => moved.shows('beta'));
  await one.bringToFront();
  const again = await openPanel(first);
  await until('alpha beside its page', () => again.shows('alpha'));
  await until('the second is closed', async () => (await panels()) === 1);
  await until('and beta back in its window', isBack(beta));
  assert.ok(await again.shows('alpha'));
  assert.deepEqual(await again.inPanel('wrong'), []);
  assert.deepEqual(errors, [], 'no exceptions');
  console.log(`PASS chrome panel one: from one Chrome window to the other in ${took} ms`);
} finally {
  if (context) await context.close().catch(() => {});
  for (const app of apps) await app.close().catch(() => {});
  site.closeAllConnections();
  site.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
