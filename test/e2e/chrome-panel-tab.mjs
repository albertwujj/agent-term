// The session of a tab, in Chrome's real side panel, with two AgentTerm windows and a
// session in each. A tab with none says so, and has a session to go on with, the
// others, and a new one: on an empty tab and on any site. One press has the session
// there, and it stays with the tab, wherever that goes. On the user's other tabs there
// is no terminal and nothing by what they pick out, while the session goes on under
// that, with what was typed. A tab taken out of the group is with no session again.
//
// Run after npm run build: node test/e2e/chrome-panel-tab.mjs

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
if (!CHROME || !fs.existsSync(CHROME)) { console.log('SKIP chrome panel tab: no Google Chrome here'); process.exit(0); }

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-tab-')));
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
  response.end(`<title>page ${request.url.slice(1)}</title><p style="font: 20px sans-serif">Some words to pick out</p><a id="on" href="/on">on</a> <a id="new" href="/new" target="_blank">new</a>`);
});
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
const pageAt = (name) => `http://127.0.0.1:${site.address().port}/${name}`;

const apps = [];
const errors = [];
async function openWindow(prompt) {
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
  await page.keyboard.type(prompt);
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
  const parser = await openWindow('Fix the parser');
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
      said.push((pendingUrl || url).replace(/^.*\\/\\/[^/]*\\//, '') || 'empty');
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
  const pageOn = (name) => context.pages().find((page) => page.url().endsWith(`/${name}`));
  // The panel as it reads: the session's name if it has one, and what is over the
  // terminal, or the terminal's sign that it is seen.
  const says = () => inPanel(`(() => {
    const sheet = document.body.classList.contains('sheet') && [...document.querySelectorAll('#sheet p, #sheet button')].map((one) => one.innerText.replace(/\\n/g, ' - ').replace(${JSON.stringify(`${tmp}/`)}, ''));
    return [document.getElementById('title').textContent, ...(sheet || ['(terminal)'])].filter(Boolean).join(' | ');
  })()`);
  const reads = async (what, expected) => {
    let now = '';
    try { await until(what, async () => { now = await says(); return now === expected; }, 6000); } catch { assert.equal(now, expected, what); }
    await sleep(700); // and stays so
    assert.equal(await says(), expected, `${what}, and stays so`);
  };
  const press = (label) => until(`a button: ${label}`, () => inPanel(`(() => {
    const button = [...document.querySelectorAll('#sheet button, #others')].find((one) => one.textContent.startsWith(${JSON.stringify(label)}));
    if (button) button.click();
    return !!button;
  })()`));
  const text = () => inPanel(`(() => { const b = agentTermPanel.terminal.buffer.active; return Array.from({ length: b.length }, (_, y) => b.getLine(y).translateToString(true)).join('\\n'); })()`);
  const type = (keys) => inPanel(`agentTermPanel.terminal.input(${JSON.stringify(keys)}, true)`);
  // Whether a passage picked out there has a button by it (page.js).
  const canComment = async (name) => {
    const page = pageOn(name);
    await page.dblclick('p', { position: { x: 20, y: 12 } });
    await sleep(500);
    assert.equal(await page.evaluate(() => getSelection().toString().trim()), 'Some');
    return page.evaluate(() => document.querySelectorAll('[popover="manual"]').length > 0);
  };
  const cover = (win) => win.page.locator('.at-panel-cover').count();
  const shot = async (name) => {
    if (!shots) return;
    const { result } = await tell('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, `tab-${name}.png`), Buffer.from(result.data, 'base64'));
  };
  const PARSER = `Fix the parser ${parser.color}`;
  const TABLES = 'Look at src/tables.js and make it faster';
  const NONE = 'No session in this tab';
  const START = 'New session on this page | claude | codex | parser';
  const EMPTY = 'New session | claude | codex | parser';
  const open = (...names) => `Open sessions | ${names.join(' | ')}`;
  const offers = (names, start = START) => `${NONE} | ${start} | ${open(...names)}`;
  let [aTables, aParser] = [`${TABLES} - parser`, 'Fix the parser - parser']; // with the folder, or its pages in Chrome

  // A site that has nothing to do with any session.
  await reads('a tab with no session', offers([aTables, aParser]));
  assert.deepEqual([await cover(parser), await cover(tables)], [0, 0], 'the terminals stay in AgentTerm');
  assert.equal(await canComment('mail'), false, 'nothing on its page');
  await shot('site');

  // An empty tab, where one press has the session go on.
  await inPanel(`chrome.tabs.create({ active: true }).then(() => 0)`);
  await reads('an empty tab', offers([aTables, aParser], EMPTY));
  await shot('empty');
  await press('Fix the parser');
  await reads('chosen for it', 'Fix the parser | (terminal)');
  await becomes('which puts it in the group', `mail ${PARSER} [ empty ]`);
  await type('half of it');
  await until('typed', async () => (await text()).includes('half of it'));

  // The tab stays with it, wherever the user goes there.
  const empty = context.pages().find((page) => /^chrome:/.test(page.url()));
  await empty.goto(pageAt('docs'));
  await reads('a site visited in it', 'Fix the parser | (terminal)');
  await becomes('is in the group', `mail ${PARSER} [ docs ]`);
  assert.equal(await canComment('docs'), true, 'and has the button');
  await shot('session');
  await press('Sessions');
  await reads('another one for it', `Fix the parser | Another session for this tab | ${START} | ${open(aTables)} | Cancel`);
  await shot('another');
  await press('Cancel');
  await reads('or not', 'Fix the parser | (terminal)');

  // The other tabs are the user's own.
  const hasKeyboard = () => inPanel(`!!document.activeElement.closest('.xterm')`);
  assert.equal(await hasKeyboard(), true);
  await goTo('mail');
  await reads('back at the mail', offers([aParser, aTables]));
  assert.equal(await hasKeyboard(), false, 'no key goes to a terminal out of sight');
  assert.equal(await canComment('mail'), false);
  assert.equal(await cover(parser), 1, 'the terminal stays in Chrome');
  await type('x');
  await sleep(300);
  await goTo('docs');
  await reads('and back', 'Fix the parser | (terminal)');
  assert.match(await text(), /half of it$/m, 'as it was left, with nothing typed from the other tab');
  assert.equal(await hasKeyboard(), true, 'and with the keyboard, which it had');

  // Taken out of its group, a tab is with no session, though its page came from one.
  await parser.click('p1');
  await becomes('a page of the session', `mail ${PARSER} [ docs p1 ]`);
  await reads('with its terminal', 'Fix the parser | (terminal)');
  assert.equal(await canComment('p1'), true);
  await inPage('p1', `await chrome.tabs.ungroup(tab.id);`);
  aParser = 'Fix the parser - page p1';
  await reads('taken out', offers([aParser, aTables]));
  await becomes('and it stays out', `mail ${PARSER} [ docs ] p1`);
  await sleep(300);
  assert.equal(await canComment('p1'), false, 'nor is anything on its page now');
  await goTo('docs');
  await reads('the other tab is as it was', 'Fix the parser | (terminal)');
  await goTo('p1');
  await reads('and so is this', offers([aParser, aTables]));
  await press('Fix the parser');
  await reads('had there again', 'Fix the parser | (terminal)');
  await becomes('it is in the group again', `mail ${PARSER} [ docs p1 ]`);

  // A page that a conversation names: that session is the one to go on with.
  await tables.page.evaluate((address) => window.pty.write(`see ${address} for it\r`), pageAt('named'));
  await inPanel(`chrome.tabs.create({ url: ${JSON.stringify(pageAt('named'))} }).then(() => 0)`);
  await reads('a page that is named', offers([`${TABLES} - This page is in its conversation`, aParser]));
  await shot('named');

  // Given back, its tab says where it is.
  await goTo('docs');
  await reads('its tab', 'Fix the parser | (terminal)');
  await inPanel(`document.getElementById('yield').click()`);
  await reads('given back', 'Fix the parser | This terminal is in AgentTerm. | Take back | Another session…');
  assert.equal(await cover(parser), 0);
  await shot('back');
  await goTo('mail');
  await reads('another tab has the way on', offers([aParser, aTables]));
  await goTo('p1');
  await reads('any tab of its says so', 'Fix the parser | This terminal is in AgentTerm. | Take back | Another session…');
  await press('Take back');
  await reads('taken', 'Fix the parser | (terminal)');

  // With its last tab closed, a session has its terminal back in its window.
  await inPage('p1', `await chrome.tabs.remove(tab.id);`);
  await inPage('docs', `await chrome.tabs.remove(tab.id);`);
  await goTo('mail');
  aParser = 'Fix the parser - parser';
  await reads('its tabs closed', offers([aTables, aParser]));
  await until('the terminal is back', async () => (await cover(parser)) === 0);
  await parser.click('p1');
  await reads('a link clicked in it', 'Fix the parser | (terminal)');
  await becomes('and its group', `mail ${PARSER} [ p1 ] named`);

  // Put away, a session is not in sight, and is not listed.
  await goTo('mail');
  aParser = 'Fix the parser - page p1'; // which it has open again
  await reads('both in sight', offers([aParser, aTables]));
  await tables.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await reads('and one', offers([aParser]));

  // Its window closes.
  await parser.app.close();
  await reads('the session ended', `${NONE} | ${START}`);
  await tables.app.close();
  await reads('and with no window', 'No AgentTerm window is open.');

  assert.deepEqual(await inPanel('wrong'), [], 'nothing thrown');
  assert.deepEqual(warned, [], 'no warnings');
  assert.deepEqual(errors, [], 'no exceptions');
  console.log(`PASS chrome panel tab`);
} finally {
  if (context) await context.close().catch(() => {});
  for (const app of apps) await app.close().catch(() => {});
  site.close();
  checkout.remove();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
