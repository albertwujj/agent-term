// The panel shows the session of the page in front. Two AgentTerm windows, and
// Chrome's real side panel over several tabs: a session chosen beside a page is
// back when the page is, the other one waits in Chrome at the panel's width, so
// its CLI has nothing to print again, and what it said meanwhile is there. A
// page of no session changes nothing, a page that a session only names is
// offered, and a session given back is not taken again without a press. A link
// clicked in a session that was never in Chrome brings that session with its page.
// Where a link leads on to pages no session knows, the session goes with the tab.
//
// Run after npm run build: node test/e2e/chrome-panel-follow.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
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
if (!CHROME || !fs.existsSync(CHROME)) { console.log('SKIP chrome panel follow: no Google Chrome here'); process.exit(0); }

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-follow-')));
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
  if (name === 'short') { response.writeHead(302, { location: '/c/build/+/909' }).end(); return; } // as a short link, or one that signs in
  response.setHeader('content-type', 'text/html');
  response.end(`<title>Change ${name}</title><a id="on" href="/c/build/+/606">on</a>
    <a id="new" href="/c/build/+/707" target="_blank">new</a><a id="beta" href="/c/build/+/202">beta</a>`);
});
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
const pageAt = (name) => `http://127.0.0.1:${site.address().port}/c/build/+/${name}`;
const url = { alpha: pageAt(101), beta: pageAt(202), mail: pageAt(303), named: pageAt(404), clicked: pageAt(505), second: pageAt(808) };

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
  await page.keyboard.type(`node ${cli} ${name}\n`);
  await until(`${name}'s CLI`, () => page.evaluate((text) => document.querySelector('.xterm-rows').textContent.includes(text), `${name} READY`));
  return { app, page, takes: () => log.text.split('[panel] taken').length - 1 };
}

let context;
try {
  const alpha = await openWindow('alpha');
  const beta = await openWindow('beta');

  context = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME, headless: !process.env.AGENT_TERM_E2E_WINDOW, viewport: null,
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging', '--window-size=1400,900'],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: path.join(userData, 'chrome-panel', 'extension') });
  const tabs = {};
  for (const name of ['beta', 'mail', 'named', 'alpha']) {
    tabs[name] = await context.newPage();
    if (name !== 'alpha') await tabs[name].goto(url[name]);
  }

  // Chrome's side panel, as in chrome-panel-surface.mjs.
  await tabs.alpha.goto(`chrome-extension://${id}/panel.html`);
  await tabs.alpha.evaluate(() => {
    document.body.innerHTML = '<button id="open">open</button>';
    document.getElementById('open').onclick = async () => chrome.sidePanel.open({ windowId: (await chrome.windows.getCurrent()).id });
  });
  await tabs.alpha.click('#open');
  await tabs.alpha.goto(url.alpha);
  const target = await until('the side panel', async () => (await cdp.send('Target.getTargets')).targetInfos.find((one) => one.url.endsWith('/panel.html')));
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: false });
  const answers = new Map();
  let asked = 0;
  cdp.on('Target.receivedMessageFromTarget', ({ message }) => {
    const answer = JSON.parse(message);
    if (answers.has(answer.id)) { answers.get(answer.id)(answer); answers.delete(answer.id); }
  });
  const tell = (method, params = {}) => new Promise((resolve) => {
    asked += 1;
    answers.set(asked, resolve);
    cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: asked, method, params }) });
  });
  const inPanel = async (expression) => {
    const { result } = await tell('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception.description);
    return result.result.value;
  };
  await inPanel(`window.wrong = []; addEventListener('error', (e) => wrong.push(e.message)); addEventListener('unhandledrejection', (e) => wrong.push(String(e.reason))); 0`);
  const title = () => inPanel(`document.getElementById('title').textContent`);
  const isLive = () => inPanel(`!document.body.classList.contains('sheet')`);
  const text = () => inPanel(`(() => { const b = agentTermPanel.terminal.buffer.active; return Array.from({ length: b.length }, (_, y) => b.getLine(y).translateToString(true)).join('\\n'); })()`);
  const press = (label) => until(`a button: ${label}`, () => inPanel(`(() => {
    const button = [...document.querySelectorAll('#sheet button, .row:not([hidden]) button, #others, .terminal-comment-footer button')].find((one) => one.textContent.startsWith(${JSON.stringify(label)}));
    if (button) button.click();
    return !!button;
  })()`));
  const shows = async (name) => (await title()) === name && (await isLive()) && (await text()).includes(`${name} READY`);
  const row = () => inPanel(`(() => { const row = document.getElementById('whose'); return row.hidden ? '' : row.textContent; })()`);
  const type = (keys) => inPanel(`agentTermPanel.terminal.input(${JSON.stringify(keys)}, true)`);
  const shot = async (name) => {
    if (!shots) return;
    const { result } = await tell('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, `follow-${name}.png`), Buffer.from(result.data, 'base64'));
  };
  const go = async (name) => { const from = Date.now(); await tabs[name].bringToFront(); return from; };

  const mainId = await inPanel('chrome.windows.getCurrent().then(({ id }) => id)');

  // Two windows and no link: the user says which.
  await press('alpha');
  await until('alpha', () => shows('alpha'));
  await go('beta');
  await sleep(1500);
  assert.equal(await title(), 'alpha', 'a page of no session changes nothing');

  // A link clicked in the other window, which no panel ever had. Of two Chrome
  // windows with a panel, the one used last gets it.
  const clicking = (link) => beta.page.evaluate((address) => { window.pty.openURL(address); }, link);
  const secondOpens = context.waitForEvent('page');
  const secondId = await inPanel(`chrome.windows.create({ url: 'panel.html', focused: true }).then(({ id }) => id)`);
  const second = await secondOpens;
  await until('the panel of a second Chrome window', () => second.evaluate(() => document.getElementById('sheet').textContent.includes('beta')));
  const windowOf = (address) => inPanel(`chrome.tabs.query({}).then((tabs) => (tabs.find((tab) => (tab.url || tab.pendingUrl) === ${JSON.stringify(address)}) || {}).windowId)`);
  await clicking(url.second);
  assert.equal(await until('opened there', () => windowOf(url.second).then((at) => at !== mainId && at)), secondId);
  await until('beta there', () => second.evaluate(() => document.getElementById('title').textContent === 'beta' && !document.body.classList.contains('sheet')));
  assert.equal(await title(), 'alpha');
  await inPanel(`chrome.windows.remove(${secondId})`);
  await until('back in its window', async () => (await beta.page.locator('.at-panel-cover').count()) === 0);
  const clickedOpens = context.waitForEvent('page');
  await clicking(url.clicked);
  const clicked = await clickedOpens;
  assert.equal(await until('opened here', () => windowOf(url.clicked)), mainId);
  assert.equal(await beta.app.evaluate(() => globalThis.handed.length), 0, 'the default browser gets neither');
  await until('beta comes with it', () => shows('beta'));
  await clicked.close();
  await go('alpha');
  await until('alpha', () => shows('alpha'));
  await go('beta');
  await sleep(800);
  await press('Sessions');
  await until('the list', () => inPanel(`document.getElementById('sheet').textContent.includes('Cancel')`));
  assert.match(await inPanel(`document.getElementById('sheet').textContent`), /alpha \(shown now\)Change 101/, 'with the page a session is about');
  await shot('list');
  await press('beta');
  await until('beta', () => shows('beta'));

  // From here on each comes with its page, and has nothing to print again.
  await sleep(1500); // the last of what the first change of width brought
  const sizes = () => ['alpha', 'beta'].map((name) => read(name, 'sizes'));
  const before = sizes();
  const took = [];
  for (const name of ['alpha', 'beta', 'alpha', 'beta', 'alpha']) {
    const from = await go(name);
    await until(`${name} with its page`, () => shows(name));
    took.push(Date.now() - from);
  }
  assert.deepEqual(sizes(), before, 'no change of size');
  await type('for alpha');
  await until('typed', () => read('alpha', 'typed').includes('for alpha'));
  assert.equal(read('beta', 'typed'), '', 'and not in the other');

  // Said while another is shown.
  say('beta', 'beta said this meanwhile');
  await sleep(400);
  assert.ok(!(await text()).includes('meanwhile'));
  await go('beta');
  await until('what it said', async () => (await shows('beta')) && (await text()).split('beta said this meanwhile').length === 2);

  // Passed on the way to another tab.
  const takes = alpha.takes();
  await go('alpha');
  await go('mail');
  await sleep(1200);
  assert.equal(await title(), 'beta');
  assert.equal(alpha.takes(), takes, 'not gone to');
  await type('beside the mail'); // which does not make the mail this session's
  await go('alpha');
  await until('alpha', () => shows('alpha'));
  await go('mail');
  await sleep(1200);
  assert.equal(await title(), 'alpha');

  // A comment being written on a page as the tab changes waits with the session it
  // was for, and the other has none of it.
  const waiting = () => inPanel(`(document.querySelector('.terminal-comment-footer-count') || { textContent: '' }).textContent`);
  const over = (tab) => tab.evaluate(() => { const el = document.querySelector('[popover="manual"]'); return el && el.getBoundingClientRect().toJSON(); });
  await go('alpha');
  await tabs.alpha.evaluate(() => getSelection().selectAllChildren(document.getElementById('on')));
  const button = await until('the button', () => over(tabs.alpha));
  await tabs.alpha.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
  await until('the box', async () => { const at = await over(tabs.alpha); return at && at.width > 300 && at.height > 110; });
  await sleep(300);
  await tabs.alpha.keyboard.type('for alpha alone');
  await go('beta');
  await until('beta', () => shows('beta'));
  assert.equal(await waiting(), '');
  await until('no box left behind', async () => !(await over(tabs.alpha)));
  await go('alpha');
  await until('alpha', () => shows('alpha'));
  await until('its comment', async () => (await waiting()) === '1 comment');
  await until('marked', () => tabs.alpha.evaluate(() => CSS.highlights.has('agent-term-comment')));
  await press('Send');
  await until('sent to it', () => read('alpha', 'typed').includes('for alpha alone'));
  assert.ok(!read('beta', 'typed').includes('for alpha alone'));

  // A page in the conversation of the session that is not shown.
  say('beta', `I read ${url.named}`);
  await sleep(400);
  await go('named');
  await until('the offer', async () => (await row()).startsWith('This page is from: beta'));
  assert.equal(await title(), 'alpha');
  await shot('offer');
  await press('Switch');
  await until('beta', () => shows('beta'));
  await go('alpha');
  await until('alpha', () => shows('alpha'));
  await go('named');
  await until('and by itself after that', () => shows('beta'));

  // A page the session that is not shown has changed.
  await go('alpha');
  await until('alpha', () => shows('alpha'));
  await tabs.beta.evaluate(() => { window.before = true; });
  say('beta', `Page updated: ${url.beta}`);
  await until('its page loaded again', () => tabs.beta.evaluate(() => document.readyState === 'complete' && !window.before).catch(() => false));
  assert.equal(await title(), 'alpha');

  // Links in the page. 606 and 707 are in no conversation.
  const away = async () => { await go('beta'); await until('beta', () => shows('beta')); };
  await tabs.alpha.click('#on');
  await tabs.alpha.waitForURL('**/606');
  await sleep(800);
  assert.equal(await title(), 'alpha', 'the session stays as its tab goes on');
  await away();
  await go('alpha');
  await until('alpha with its tab, on a page of no session', () => shows('alpha'));
  const [opened] = await Promise.all([context.waitForEvent('page'), tabs.alpha.click('#new')]);
  await opened.waitForURL('**/707');
  await away();
  await opened.bringToFront();
  await until('alpha with a tab opened from its page', () => shows('alpha'));
  await opened.close();
  await go('alpha');
  await tabs.alpha.click('#beta');
  await until('beta, whose page the link leads to', () => shows('beta'));
  await tabs.alpha.goBack();
  await until('alpha on the way back', () => shows('alpha'));

  // A link pressed in the panel, whose address leads on to another.
  say('alpha', `see ${new URL('/s/short', url.alpha).href}`);
  await until('the link', async () => (await text()).includes('/s/short'));
  await sleep(300);
  const at = await inPanel(`(() => {
    const { terminal } = agentTermPanel, { active } = terminal.buffer;
    const box = document.querySelector('.xterm-screen').getBoundingClientRect();
    for (let y = active.length - 1; y >= 0; y -= 1) {
      const x = active.getLine(y).translateToString(true).indexOf('http');
      if (x >= 0) return { x: box.left + (x + 2.5) * box.width / terminal.cols, y: box.top + (y - active.viewportY + 0.5) * box.height / terminal.rows };
    }
  })()`);
  const pressed = context.waitForEvent('page');
  await tell('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
  for (const type of ['mousePressed', 'mouseReleased']) await tell('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  const led = await pressed;
  await led.waitForURL('**/909');
  await sleep(800);
  assert.equal(await title(), 'alpha');
  await away();
  await led.bringToFront();
  await until('alpha where its link led', () => shows('alpha'));
  await led.close();
  await go('alpha');
  await sleep(800);

  // Given back: with AgentTerm until it is asked for.
  await inPanel(`document.getElementById('yield').click()`);
  await until('given back', async () => !(await isLive()));
  await until('the window has it', async () => (await alpha.page.locator('.at-panel-cover').count()) === 0);
  await go('beta');
  await until('beta', () => shows('beta'));
  await go('alpha');
  await until('the offer', async () => (await row()).startsWith('This page is from: alpha'));
  assert.equal(await title(), 'beta');
  await press('Switch');
  await until('alpha', () => shows('alpha'));
  assert.equal(await beta.page.locator('.at-panel-cover').count(), 1, 'the other stays in Chrome');

  assert.deepEqual(await inPanel('wrong'), []);

  // A panel opened after a link that the default browser got: the tab in front
  // is where the link led only if that browser is this one.
  for (const [browser, whose] of [['Microsoft Edge', 'alpha'], ['Google Chrome', 'beta']]) {
    await inPanel('sessionStorage.clear()');
    await tell('Page.navigate', { url: 'about:blank' });
    await until('both windows have theirs', async () => (await Promise.all([alpha, beta].map(({ page }) => page.locator('.at-panel-cover').count()))).join() === '0,0');
    await go('mail');
    await beta.app.evaluate(({ app }, name) => { app.getApplicationNameForProtocol = () => name; globalThis.handed = []; }, browser);
    await clicking(pageAt(909));
    await until('the default browser has it', () => beta.app.evaluate(() => globalThis.handed.length === 1));
    await tell('Page.navigate', { url: `chrome-extension://${id}/panel.html` });
    await until('the panel again', () => inPanel('!!window.agentTermPanel').catch(() => false));
    await until('beta, whose link it was', () => shows('beta'));
    await go('alpha');
    await until('alpha', () => shows('alpha'));
    await go('mail');
    await sleep(900);
    assert.equal(await title(), whose, `the tab in front after a link in ${browser}`);
  }

  assert.deepEqual(errors, [], 'no exceptions');
  console.log(`PASS chrome panel follow: each session with its page, in ${took.join(', ')} ms from the change of tab`);
} finally {
  if (context) await context.close().catch(() => {});
  for (const app of apps) await app.close().catch(() => {});
  site.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
