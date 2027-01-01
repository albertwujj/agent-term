// A session's tabs in a Chrome tab group, from Chrome's real side panel, with two
// AgentTerm windows and a session in each. The pages of a session are put together
// under its name, in the color nearest to its own, one page alone too, and a page of no
// session is not. One that begins with a paste has the CLI's name until the user's words. A tab the user puts in a group goes with that session, one
// they take out is with no session, and a group they rename is theirs. A panel opened anew knows
// by the groups which session a tab is with. When a session ends its group goes, and
// its tabs stay.
//
// Run after npm run build: node test/e2e/chrome-panel-groups.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { launchElectron, followMainLog, CHECKOUT_DIR } from './electron.mjs';
import { ownCheckout } from './own-checkout.mjs';

const require = createRequire(import.meta.url);
const sessionsLog = require(path.join(CHECKOUT_DIR, 'src', 'sessions-log.js'));
const { colorOf } = require(path.join(CHECKOUT_DIR, 'src', 'panel', 'group-plan.js'));
const CHROME = process.env.AGENT_TERM_CHROME || {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  linux: '/usr/bin/google-chrome',
}[process.platform];
if (!CHROME || !fs.existsSync(CHROME)) { console.log('SKIP chrome panel groups: no Google Chrome here'); process.exit(0); }

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-groups-')));
const userData = path.join(tmp, 'app');
const profile = path.join(tmp, 'chrome');
const home = path.join(tmp, 'home');
const bin = path.join(tmp, 'bin');
const work = path.join(tmp, 'parser');
const shots = process.env.AGENT_TERM_SHOTS;
for (const dir of [home, bin, work]) fs.mkdirSync(dir);
for (const rc of ['.bashrc', '.zshrc', '.profile']) fs.writeFileSync(path.join(home, rc), `export PATH='${bin}':"$PATH"\n`);
fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh
printf '\\033]0;✳ Claude Code\\007'
echo "claude is here"
while IFS= read -r line; do echo "heard: $line"; done
`, { mode: 0o755 });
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
  response.setHeader('content-type', 'text/html; charset=utf-8');
  response.end(`<title>page ${request.url.slice(1)}</title><a id="on" href="/on">on</a> <a id="new" href="/new" target="_blank">new</a>`);
});
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
const pageAt = (name) => `http://127.0.0.1:${site.address().port}/${name}`;

const apps = [];
const errors = [];
async function openWindow(prompt, { pasted = false } = {}) {
  const app = await launchElectron({
    executablePath: require('electron'),
    args: ['--no-sandbox', '--disable-gpu', `--user-data-dir=${userData}`, CHECKOUT_DIR],
    env: {
      ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), AGENT_TERM_START_CWD: work, ...checkout.env,
      AGENT_TERM_CHROME_PANEL: '1', AGENT_TERM_CHROME_HOSTS_DIR: path.join(profile, 'NativeMessagingHosts'),
    },
    timeout: 45_000,
  });
  apps.push(app);
  const log = await followMainLog(app);
  const page = await app.firstWindow();
  page.on('pageerror', (error) => errors.push(`${prompt}: ${error.message}`));
  await page.waitForSelector('.xterm-helper-textarea', { state: 'attached', timeout: 30_000 });
  await until('panel server', () => /\[panel\] ready/.test(log.text));
  await app.evaluate(({ app: electron, BrowserWindow }) => { // a test takes no focus from whoever is at the screen
    const win = BrowserWindow.getAllWindows()[0];
    win.show = () => {};
    win.focus = () => {};
    electron.focus = () => {};
  });
  await app.evaluate(({ shell }) => { shell.openExternal = () => Promise.resolve(); }); // nor opens a page in their browser
  await page.waitForSelector('.at-picker-input');
  await page.keyboard.press('Escape');
  await page.click('.at-launcher-chip[data-cli="claude"]');
  await until('its CLI', () => page.evaluate(() => document.querySelector('.xterm-rows').textContent.includes('claude is here')));
  await sleep(1000);
  if (pasted) await page.evaluate((text) => window.pty.write(`\x1b[200~${text}\x1b[201~`), prompt);
  else await page.keyboard.type(prompt);
  await page.keyboard.press('Enter');
  const started = await until('its session', () => {
    const events = sessionsLog.readLog(userData);
    const asked = events.find((event) => event.e === 'prompt' && event.prompt === prompt);
    return asked && events.find((event) => event.e === 'started' && event.id === asked.id);
  });
  return { app, page, color: colorOf(started.hue), click: (name) => page.evaluate((address) => { window.pty.openURL(address); }, pageAt(name)) };
}

let context;
try {
  const parser = await openWindow('TypeError: x is undefined', { pasted: true });
  const tables = await openWindow('Look at src/tables.js and make it faster');

  context = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME, headless: !process.env.AGENT_TERM_E2E_WINDOW, viewport: null,
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging', '--window-size=1400,900'],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: path.join(userData, 'chrome-panel', 'extension') });
  const mail = context.pages()[0];
  // Chrome's side panel, as in chrome-panel-surface.mjs.
  await mail.goto(`chrome-extension://${id}/panel.html`);
  await mail.evaluate(() => {
    document.body.innerHTML = '<button id="open">open</button>';
    document.getElementById('open').onclick = async () => chrome.sidePanel.open({ windowId: (await chrome.windows.getCurrent()).id });
  });
  await mail.click('#open');
  await mail.goto(pageAt('mail'));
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
  const warned = [];
  cdp.on('Target.receivedMessageFromTarget', ({ message }) => {
    const { method, params } = JSON.parse(message);
    if (method === 'Runtime.consoleAPICalled' && params.type === 'warning') warned.push(params.args.map((one) => one.value || one.description).join(' '));
  });
  await tell('Runtime.enable');

  // The tab strip: each tab by its page, with those of a group in brackets after its name.
  const strip = () => inPanel(`(async () => {
    const groups = new Map((await chrome.tabGroups.query({})).map((group) => [group.id, group]));
    const said = [];
    let last = -1;
    for (const { groupId, url, pendingUrl } of await chrome.tabs.query({ currentWindow: true })) {
      if (groupId !== last && last !== -1) said.push(']');
      if (groupId !== last && groupId !== -1) said.push(groups.get(groupId).title + ' ' + groups.get(groupId).color + ' [');
      last = groupId;
      said.push((pendingUrl || url).replace(/^.*\\/\\/[^/]*\\//, ''));
    }
    if (last !== -1) said.push(']');
    return said.join(' ');
  })()`);
  const becomes = async (what, expected) => {
    let now = '';
    try { await until(what, async () => { now = await strip(); return now === expected; }, 6000); } catch { assert.equal(now, expected, what); }
    await sleep(700); // and stays so
    assert.equal(await strip(), expected, `${what}, and stays so`);
  };
  const inPage = (name, act) => inPanel(`(async () => {
    const tab = (await chrome.tabs.query({})).find((one) => (one.pendingUrl || one.url).endsWith('/${name}'));
    const groups = await chrome.tabGroups.query({});
    ${act}
  })()`);
  const goTo = (name) => inPage(name, `await chrome.tabs.update(tab.id, { active: true });`);
  const title = () => inPanel(`document.body.classList.contains('sheet') ? '' : document.getElementById('title').textContent`);
  const PARSER = `Fix the parser ${parser.color}`;
  const TABLES = `Look at tables and make it faster ${tables.color}`;
  assert.notEqual(parser.color, tables.color, 'two sessions at a time are two colors');

  // Links from the two windows, by turns.
  await until('the sessions are known', () => inPanel(`document.getElementById('sheet').textContent.includes('Look at src/tables.js')`));
  await parser.click('p1');
  await until('the first session, which has no name', async () => (await title()) === 'claude');
  await becomes('its page', `mail claude ${parser.color} [ p1 ]`);
  await parser.page.evaluate(() => { window.pty.write('Fix the parser'); window.pty.write('\r'); });
  await until('the user names it', async () => (await title()) === 'Fix the parser');
  await becomes('and its group', `mail ${PARSER} [ p1 ]`);
  assert.deepEqual(await inPanel(`chrome.storage.local.get('groups').then(({ groups }) => groups.map(({ title, unnamed }) => [title, unnamed]))`), [['Fix the parser', false]], 'which a panel opened anew knows it by');
  await parser.click('p2');
  await becomes('another beside it', `mail ${PARSER} [ p1 p2 ]`);
  await goTo('p1');
  await tables.click('t1');
  await becomes('a page of the other session has its own, named as on the taskbar', `mail ${PARSER} [ p1 p2 ] ${TABLES} [ t1 ]`);
  await tables.click('t2');
  await becomes('and is joined by the next', `mail ${PARSER} [ p1 p2 ] ${TABLES} [ t1 t2 ]`);
  await until('the other session', async () => (await title()).startsWith('Look at src/tables.js'));

  // Links in a page go with it.
  const [opened] = await Promise.all([context.waitForEvent('page'), context.pages().find((page) => page.url().endsWith('/t2')).click('#new')]);
  await opened.waitForURL('**/new');
  await becomes('a tab opened from a page', `mail ${PARSER} [ p1 p2 ] ${TABLES} [ t1 t2 new ]`);
  await opened.close();

  // What the user does with the tabs, by the calls that dragging them comes to.
  await inPage('mail', `await chrome.tabs.group({ groupId: groups.find((one) => one.title === 'Fix the parser').id, tabIds: tab.id });`);
  await becomes('put in the group', `${PARSER} [ mail p1 p2 ] ${TABLES} [ t1 t2 ]`);
  await goTo('mail');
  await until('and with its session from then on', async () => (await title()) === 'Fix the parser');
  await inPage('p2', `await chrome.tabs.ungroup(tab.id);`);
  await becomes('taken out', `${PARSER} [ mail p1 ] p2 ${TABLES} [ t1 t2 ]`);
  await parser.click('p3');
  await becomes('and it stays out when another comes', `${PARSER} [ mail p3 p1 ] p2 ${TABLES} [ t1 t2 ]`);
  await inPage('t1', `await chrome.tabGroups.update(tab.groupId, { title: 'Mine' });`);
  await tables.click('t3');
  await becomes('a new name stays, and the group goes on', `${PARSER} [ mail p3 p1 ] p2 Mine ${tables.color} [ t1 t2 t3 ]`);

  // A panel opened anew: the page led on to one that no session has.
  await goTo('p3');
  await context.pages().find((page) => page.url().endsWith('/p3')).click('#on');
  await until('led on', async () => (await strip()).includes('mail on p1 ]'));
  await tables.click('t1');
  await until('the other session', async () => (await title()).startsWith('Look at src/tables.js'));
  await inPanel('sessionStorage.clear()');
  await tell('Page.navigate', { url: 'about:blank' });
  await context.pages().find((page) => page.url().endsWith('/on')).bringToFront();
  await tell('Page.navigate', { url: `chrome-extension://${id}/panel.html` });
  await until('the panel again', () => inPanel('!!window.agentTermPanel').catch(() => false));
  await until('the session of the group the tab is in', async () => (await title()) === 'Fix the parser');
  await becomes('all as it was', `${PARSER} [ mail on p1 ] p2 Mine ${tables.color} [ t1 t2 t3 ]`);

  // The sessions end.
  await parser.app.close();
  await tables.app.close();
  await sleep(1000);
  await becomes('for a while nothing changes, as while a session goes on in another window', `${PARSER} [ mail on p1 ] p2 Mine ${tables.color} [ t1 t2 t3 ]`);
  await inPanel(`(() => { const now = Date.now; Date.now = () => now() + 61000; })()`);
  await inPanel(`chrome.tabs.create({ url: ${JSON.stringify(pageAt('last'))} }).then(() => 0)`);
  await becomes('the group is gone, with its tabs where they were, and the renamed one is the user\'s', `mail on p1 p2 Mine ${tables.color} [ t1 t2 t3 ] last`);

  assert.deepEqual(warned, [], 'no warnings');
  assert.deepEqual(errors, [], 'no exceptions');
  console.log(`PASS chrome panel groups: ${PARSER}, ${TABLES}`);
} finally {
  if (context) await context.close().catch(() => {});
  for (const app of apps) await app.close().catch(() => {});
  site.close();
  checkout.remove();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
