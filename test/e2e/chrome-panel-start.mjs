// A session started on the tab in front, from Chrome's real side panel. On a tab with
// no session, as one opened from a chat, one press opens an AgentTerm window for it, in
// the folder used last, the panel goes there, and the CLI has a line with the page's
// address and title in its prompt, for the user to write under (page-line.mjs). That names
// nothing: the session is named by the user's first words, and has the page on record. A
// window whose shell is in that folder has it, if the shell is free: a link clicked there
// opens its page with no terminal, and names that folder. An empty tab starts one with
// nothing in its prompt, and a CLI that was left is resumed from its tab, while the shell
// is AgentTerm's again.
//
// Run after npm run build: node test/e2e/chrome-panel-start.mjs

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
const sessionsLog = require(path.join(CHECKOUT_DIR, 'src', 'sessions-log.js'));
const { pagesBySession } = require(path.join(CHECKOUT_DIR, 'src', 'panel', 'pages.js'));
const CHROME = process.env.AGENT_TERM_CHROME || {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  linux: '/usr/bin/google-chrome',
}[process.platform];
if (!CHROME || !fs.existsSync(CHROME)) { console.log('SKIP chrome panel start: no Google Chrome here'); process.exit(0); }

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-start-')));
const userData = path.join(tmp, 'app');
const profile = path.join(tmp, 'chrome');
const home = path.join(tmp, 'home');
const bin = path.join(tmp, 'bin');
// Their paths are wider than the panel wherever the temp folder is, as one that is cut
// is among the checks.
const projects = path.join(tmp, 'projects-in-a-longer-folder');
const work = path.join(projects, 'parser');
const shots = process.env.AGENT_TERM_SHOTS;
const reader = path.join(projects, "the reader's");
for (const dir of [home, bin, projects, work, reader]) fs.mkdirSync(dir);
// A report of the focus is nothing typed for the shell, as on Windows, where it gets none.
for (const [rc, deaf] of [['.bashrc', `bind '"\\e[O": ""' '"\\e[I": ""'`], ['.zshrc', `bindkey -s '\\e[O' '' '\\e[I' ''`], ['.profile', '']]) {
  fs.writeFileSync(path.join(home, rc), `export PATH='${bin}':"$PATH"\n${deaf}\n`);
}
// Each says what it was started with, a line for each argument.
const argsOf = (cli) => { try { return fs.readFileSync(path.join(tmp, `${cli}.args`), 'utf8').split('\n').slice(0, -1); } catch { return null; } };
for (const cli of ['claude', 'codex']) {
  fs.writeFileSync(path.join(bin, cli), `#!/bin/sh\nexec python3 '${path.join(CHECKOUT_DIR, 'test/fixtures/page-cli.py')}' ${cli} '${tmp}' "$@"\n`, { mode: 0o755 });
}
const heard = (cli) => { try { return fs.readFileSync(path.join(tmp, `${cli}.heard`), 'utf8').split('\n').slice(0, -1).map((one) => JSON.parse(one)); } catch { return []; } };
// The window for the session is this test's to open, with what it was to be opened with.
const boot = path.join(tmp, 'boot.cjs');
fs.writeFileSync(boot, `
  const { EventEmitter } = require('node:events');
  globalThis.__launches = [];
  require(${JSON.stringify(path.join(CHECKOUT_DIR, 'src/relaunch.js'))}).spawnNewInstance = (argv, execPath, { env = {} }) => {
    globalThis.__launches.push(Object.fromEntries(Object.entries(env).filter(([name]) => /^AGENT_TERM_(START_CWD|START_PAGE|RESUME_SESSION|REPLACES|OVER)$/.test(name))));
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

const TITLES = {
  '/acme/parser/pull/12': "Fix the parser's `end` by $(touch owned) · Pull Request #12",
  '/acme/parser/pull/13': 'Faster tables · Pull Request #13',
  '/acme/parser/pull/14': 'Not now · Pull Request #14',
  '/news/today': 'The news',
  '/notes': 'Notes',
  '/plan': 'The plan',
};
const site = http.createServer((request, response) => {
  response.setHeader('content-type', 'text/html; charset=utf-8');
  response.end(`<title>${TITLES[request.url] || request.url}</title><h1>${TITLES[request.url] || ''}</h1>`);
});
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${site.address().port}`;
const pull = (n) => `${origin}/acme/parser/pull/${n}`;

const apps = [];
const errors = [];
async function openWindow(env = {}) {
  const app = await launchElectron({
    executablePath: require('electron'),
    args: ['--no-sandbox', '--disable-gpu', `--user-data-dir=${userData}`, boot],
    env: {
      ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), AGENT_TERM_START_CWD: work, ...checkout.env,
      AGENT_TERM_CHROME_PANEL: '1', AGENT_TERM_CHROME_HOSTS_DIR: path.join(profile, 'NativeMessagingHosts'), ...env,
    },
    timeout: 45_000,
  });
  apps.push(app);
  const log = await followMainLog(app);
  const win = { app, log, over: false, pid: app.process().pid };
  app.process().once('exit', () => { win.over = true; });
  win.page = await app.firstWindow();
  win.page.on('pageerror', (error) => errors.push(`window: ${error.message}`));
  await win.page.waitForSelector('.xterm-helper-textarea', { state: 'attached', timeout: 30_000 });
  await until('panel server', () => /\[panel\] ready/.test(log.text));
  return win;
}
const folderOf = (cli) => fs.readFileSync(path.join(tmp, `${cli}.cwd`), 'utf8').trim();
const lineOf = (url, title) => `Web page ${url} "${title}":`;
const pagesOf = (name) => {
  const session = sessionsLog.listSessions(userData).find(({ prompt }) => prompt === name);
  return session ? pagesBySession(path.join(userData, 'chrome-panel', 'pages'))(session.id) : [];
};
const launches = (win) => win.app.evaluate(() => globalThis.__launches);
const prompts = () => sessionsLog.readLog(userData).filter((event) => event.e === 'prompt').map(({ prompt }) => prompt);

let context;
try {
  const one = await openWindow();
  await one.page.waitForSelector('.at-picker-input');
  await one.page.keyboard.press('Escape');
  await one.page.click('.at-launcher-chip[data-cli="claude"]');
  await until('a session', () => argsOf('claude'));
  assert.deepEqual(argsOf('claude'), [], 'started with no page, it has none');
  await sleep(1000);
  await one.page.keyboard.type('the first task');
  await one.page.keyboard.press('Enter');
  await until('its prompt', () => prompts().includes('the first task'));

  context = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME, headless: !process.env.AGENT_TERM_E2E_WINDOW, viewport: null,
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging', '--window-size=1400,900'],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: path.join(userData, 'chrome-panel', 'extension') });
  const tab = await context.newPage();
  // Chrome's side panel, as in chrome-panel-surface.mjs.
  await tab.goto(`chrome-extension://${id}/panel.html`);
  await tab.evaluate(() => {
    document.body.innerHTML = '<button id="open">open</button>';
    document.getElementById('open').onclick = async () => chrome.sidePanel.open({ windowId: (await chrome.windows.getCurrent()).id });
  });
  await tab.click('#open');
  await tab.goto(pull(12));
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
  const watch = () => inPanel(`window.wrong = []; addEventListener('error', (e) => wrong.push(e.message)); addEventListener('unhandledrejection', (e) => wrong.push(String(e.reason))); 0`);
  await watch();
  const text = () => inPanel(`(() => { const b = agentTermPanel.terminal.buffer.active; return Array.from({ length: b.length }, (_, y) => b.getLine(y).translateToString(true)).join('\\n'); })()`);
  const title = () => inPanel(`document.getElementById('title').textContent`);
  const press = (label) => until(`a button: ${label}`, () => inPanel(`(() => {
    const button = [...document.querySelectorAll('#sheet button, .row:not([hidden]) button, #others')].find((one) => one.firstChild.textContent === ${JSON.stringify(label)});
    if (button) button.click();
    return !!button;
  })()`));
  const type = (keys) => inPanel(`agentTermPanel.terminal.input(${JSON.stringify(keys)}, true)`);
  const shot = async (name) => {
    if (!shots) return;
    const { result } = await tell('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, `start-${name}.png`), Buffer.from(result.data, 'base64'));
  };
  const offer = () => inPanel(`document.body.classList.contains('sheet') ? [...document.querySelectorAll('#sheet p, #sheet button')].map((one) => one.textContent.replace(${JSON.stringify(`${projects}/`)}, '')).join('|') : ''`);
  const offers = (open, folder = 'parser', on = ' on this page') => `No session in this tab|New session${on}|claude|codex|${folder}|Open sessions|${open}`;
  const isOffered = (what, expected) => until(what, async () => (await offer()) === expected).catch(async (error) => { throw new Error(`${error.message}: ${await offer()}`); });

  // The bar that names the session, and where what stands over the terminal begins.
  const bar = () => inPanel(`[document.getElementById('bar').offsetHeight, parseFloat(getComputedStyle(document.body).getPropertyValue('--at-front-top'))]`);

  // A pull request that no session has.
  await isOffered('it is offered a session', offers('the first taskparser'));
  assert.deepEqual([await title(), await bar()], ['', [0, 0]], 'with no bar, as there is no session to name');
  const cut = await inPanel(`[...document.querySelectorAll('#sheet *')].filter((one) => (one.scrollWidth > one.clientWidth + 1 && !one.matches('.path')) || one.getBoundingClientRect().right > innerWidth).map((one) => one.textContent)`);
  assert.deepEqual(cut, [], 'in words that fit the panel');
  assert.deepEqual(await inPanel(`[...document.querySelectorAll('#sheet .path')].map((one) => {
    const text = one.firstChild.firstChild;
    const range = document.createRange();
    range.setStart(text, text.length - 6);
    range.setEnd(text, text.length);
    const [name, line] = [range.getBoundingClientRect(), one.getBoundingClientRect()];
    return [range.toString(), name.left >= line.left && name.right <= line.right + 1, one.scrollWidth > one.clientWidth];
  })`), [['parser', true, true], ['parser', true, true]], 'and of a folder too long for it, the end');
  assert.equal(await inPanel(`!!document.querySelector('#sheet select')`), false, 'the one folder is no choice');
  await sleep(300);
  await shot('offer');

  fs.rmSync(path.join(tmp, 'claude.args'));
  await press('claude');
  const [launch] = await until('a window is opened for it', async () => { const all = await launches(one); return all.length && all; });
  assert.equal(await offer(), 'Starting claude…');
  // The window that opens for it can bring a newer build of the panel.
  await inPanel(`document.querySelector('meta[name="build"]').content = 'older'; 0`);
  await until('the panel loaded again', () => inPanel('!window.wrong && !!window.agentTermPanel').catch(() => false));
  await watch();
  await until('it says something', offer);
  await sleep(500);
  assert.equal(await offer(), 'Starting claude…', 'which still knows of it');
  assert.deepEqual(await bar(), [0, 0], 'and has no name for it yet');
  assert.equal(launch.AGENT_TERM_START_CWD, work, 'in the folder of the session shown');
  assert.ok(launch.AGENT_TERM_OVER, 'behind Chrome');
  assert.deepEqual([launch.AGENT_TERM_REPLACES, launch.AGENT_TERM_RESUME_SESSION], [undefined, undefined], 'and the other session stays');
  const two = await openWindow(launch);
  assert.deepEqual(await until('Claude Code starts', () => argsOf('claude')), [], 'on nothing');
  await until('it is in the panel', async () => /claude is here, (\d+) wide/.test(await text()));
  const wide = Number((await text()).match(/here, (\d+) wide/)[1]);
  assert.equal(wide, await inPanel('agentTermPanel.terminal.cols'), 'at the panel\'s width from the start');
  assert.equal(await two.page.evaluate(() => !!document.querySelector('.at-picker-input')), false, 'with no picker before it');
  const line = lineOf(pull(12), TITLES['/acme/parser/pull/12']);
  const inPrompt = (its) => until('its page is in the prompt', async () => (await text()).replace(/\s+/g, '').includes(its.replace(/\s+/g, '')));
  await inPrompt(line);
  await sleep(1000);
  assert.deepEqual([await title(), await bar()], ['claude', [26, 26]], 'under a bar that nothing covers, with no name of the page\'s');
  assert.deepEqual([prompts(), heard('claude').length], [['the first task'], 1], 'and is not sent');
  await shot('started');
  await type('review this');
  await type('\r');
  await until('the CLI has both in one prompt', () => heard('claude')[1] === `${line}\nreview this`);
  await until('and the session its name', () => sessionsLog.listSessions(userData).some(({ prompt }) => prompt === 'review this'));
  await until('with its page kept for the picker\'s search, by the title of its tab', () => JSON.stringify(pagesOf('review this')) === JSON.stringify([{ url: pull(12), title: TITLES['/acme/parser/pull/12'] }]));
  await until('its tab is in its group, with no change of tab', () => inPanel(`chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab.groupId !== -1)`));
  console.log('PASS one press on a pull request starts Claude Code with the page in its prompt, and the user\'s words name it');

  // The page is that session's now, and the other session is still there.
  await tab.goto(`${origin}/news/today`);
  await sleep(1200);
  assert.equal(await offer(), '', 'a page the session\'s tab went on to is with that session');
  await press('Sessions');
  await isOffered('another, or a new one', 'Another session for this tab|New session on this page|claude|codex|parser|Open sessions|the first taskparser|Cancel');
  await shot('list');
  await press('the first task');
  await until('the first session', async () => (await title()) === 'the first task');
  await tab.goto(pull(12));
  await until('back at the pull request, its own session', async () => (await title()) === 'review this');

  // Each from a chat, and so in a tab of its own.
  // Chrome tells such a tab by coming to the front with it, which one without a window
  // does not (opened-from.js): here it has no opener.
  const opened = async (url) => {
    const opens = context.waitForEvent('page');
    await inPanel(`chrome.tabs.create({ url: ${JSON.stringify(url)}, active: true }).then(() => 0)`);
    return opens;
  };

  // A link clicked in a window that has no session yet, from the folder the user went to.
  const three = await openWindow();
  const atPicker = () => three.page.evaluate(() => !!document.querySelector('.at-picker-input'));
  await three.page.waitForSelector('.at-picker-input');
  await three.page.keyboard.press('Escape');
  await three.page.keyboard.type(`printf '\\033[?1004h'; cd "${reader}"\n`); // it reports its focus, as on Windows it always does
  await sleep(1800); // until AgentTerm has looked where that led
  const plan = context.waitForEvent('page');
  await three.page.evaluate((address) => { window.pty.openURL(address); }, `${origin}/plan`);
  await plan;
  await until('its page comes alone, with that folder', async () => /^No session in this tab\|New session on this page\|claude\|codex\|the reader's\|Open sessions\|review thisFix the parser.* #12\|the first taskparser$/.test(await offer()))
    .catch(async (error) => { throw new Error(`${error.message}: ${await offer()}`); });
  assert.equal(await three.page.evaluate(() => !!document.querySelector('.at-panel-cover')), false, 'and the shell stays where it was');
  await sleep(300);
  await shot('shell-link');
  await three.page.evaluate(() => document.activeElement.blur());
  await press('codex');
  assert.deepEqual(await until('Codex starts', () => argsOf('codex')),
    ['--no-alt-screen']);
  assert.equal(folderOf('codex'), reader);
  assert.equal((await launches(three)).length, 0, 'in the window that was there');
  await until('beside the page', async () => !(await offer()) && (await text()).includes('codex is here'));
  await inPrompt(lineOf(`${origin}/plan`, 'The plan'));
  assert.deepEqual([await title(), prompts().length], ['codex', 2], 'with no name yet');
  await type('compare the two');
  await type('\r');
  await until('Codex has both too', () => heard('codex')[0] === `${lineOf(`${origin}/plan`, 'The plan')}\ncompare the two`);
  await until('and is named by the user', async () => (await title()) === 'compare the two');
  await until('with its page', () => JSON.stringify(pagesOf('compare the two')) === JSON.stringify([{ url: `${origin}/plan`, title: 'The plan' }]));
  await three.page.evaluate((address) => { window.pty.openURL(address); }, `${origin}/notes`);
  await until('and one opened from it later, which the picker finds it by too', () => pagesOf('compare the two').some(({ url, title: its }) => url === `${origin}/notes` && its === 'Notes'));
  await inPanel(`chrome.tabs.query({}).then((tabs) => chrome.tabs.update(tabs.find(({ url }) => url.endsWith('/plan')).id, { active: true })).then(() => 0)`);
  console.log('PASS and Codex, on a link from a shell, in the folder gone to there');

  // Left, it is resumed from its tab, and its window has the terminal again, at the picker.
  await sleep(1500);
  await type('/exit');
  await type('\r');
  await until('the way back to it', async () => /^No session in this tab\|Resume: compare the two\|New session on this page\|claude\|codex\|the reader's\|Open sessions\|/.test(await offer()))
    .catch(async (error) => { throw new Error(`${error.message}: ${await offer()}`); });
  await until('the window at its picker', atPicker);
  assert.ok(!(await offer()).includes('Shell'));
  await sleep(300);
  await shot('left');
  fs.rmSync(path.join(tmp, 'codex.args'));
  await press('Resume: compare the two');
  await until('Codex again', () => argsOf('codex'));
  await until('in the panel', async () => !(await offer()) && (await title()) === 'compare the two');
  assert.equal(await atPicker(), false);
  await sleep(1500);
  await inPanel(`(document.querySelector('.at-resume-hint-close') || { click() {} }).click()`);
  await type('/exit');
  await type('\r');
  await until('left again', async () => (await offer()).includes('|Resume: compare the two|'));
  await until('at its picker again', atPicker);
  fs.rmSync(path.join(tmp, 'claude.args'));
  await three.page.keyboard.press('Escape');
  await three.page.keyboard.type('claude\n');
  assert.deepEqual(await until('Claude Code starts', () => argsOf('claude')), []);
  await until('it is on the list', async () => /\|claudethe reader's/.test(await offer()))
    .catch(async (error) => { throw new Error(`${error.message}: ${await offer()}`); });
  await inPanel(haveSession("the reader's"));
  await until('and is had', async () => !(await offer()) && (await text()).includes('claude is here'));

  // Beside a CLI, the folder is the one a session was used in last: Codex's, not the
  // first task's.
  await opened(`${origin}/later`);
  await until('it is offered', async () => (await offer()).startsWith("No session in this tab|New session on this page|claude|codex|the reader's|"));
  // Or one the user chooses, of those the windows in sight are in.
  const folders = () => inPanel(`[...document.querySelectorAll('#sheet option')].map((one) => [one.value, one.selected])`);
  const choose = (folder) => inPanel(`(() => {
    const menu = document.querySelector('#sheet select');
    menu.value = ${JSON.stringify(folder)};
    menu.dispatchEvent(new Event('change'));
    return document.activeElement.matches('#sheet select');
  })()`);
  assert.deepEqual(await folders(), [[reader, true], [work, false]]);
  await sleep(300);
  await shot('folders');
  assert.ok(await choose(work), 'the keyboard stays on it');
  assert.match(await offer(), /^No session in this tab\|New session on this page\|claude\|codex\|parser\|/);
  await sleep(2500);
  assert.deepEqual(await folders(), [[reader, false], [work, true]], 'and it stays chosen');

  // A CLI left before anything was asked: the tab is with none again.
  await inPanel(`chrome.tabs.query({}).then((tabs) => chrome.tabs.update(tabs.find(({ url }) => url.endsWith('/plan')).id, { active: true })).then(() => 0)`);
  await until('the CLI that was asked nothing, on its tab', async () => (await text()).includes('claude is here') && !(await offer()));
  await type('/exit');
  await type('\r');
  await until('none again', async () => (await offer()).includes("|New session on this page|claude|codex|the reader's|")).catch(async (error) => { throw new Error(`${error.message}: ${await offer()}`); });
  // A shell with something typed at its prompt is not free, nor is one in another folder:
  // the session has a window of its own.
  // With the keyboard, which it takes a moment after it is there: Escape would go to the shell.
  await until('its picker', () => three.page.evaluate(() => !!document.activeElement && document.activeElement.matches('.at-picker-input')));
  await three.page.keyboard.press('Escape');
  // Its shell is a new one, which takes a second or more in WSL. AgentTerm types `echo $$` there first.
  await until('its shell\'s prompt', () => three.page.evaluate(() => /(^|[^$])[%$#>]$/.test([...document.querySelectorAll('.xterm-rows > div')].map((row) => row.textContent.trim()).filter(Boolean).pop() || '')));
  await three.page.keyboard.type('echo half');
  await press('codex');
  assert.equal((await until('a window is asked for', async () => { const all = await launches(three); return all.length && all; }))[0].AGENT_TERM_START_CWD, reader);
  await three.page.keyboard.press('Control+C');
  await opened(`${origin}/apart`);
  await until('it is offered', async () => (await offer()).startsWith("No session in this tab|New session on this page|claude|codex|the reader's|"));
  await choose(work);
  await press('claude');
  const [, apart] = await until('a window is asked for', async () => { const all = await launches(three); return all.length === 2 && all; });
  assert.equal(apart.AGENT_TERM_START_CWD, work);
  console.log('PASS in the folder used last, or that of another window, as chosen');

  // An empty tab: the shell that is there has the CLI, with nothing in its prompt.
  fs.rmSync(path.join(tmp, 'codex.args'));
  await inPanel('chrome.tabs.create({ active: true }).then(() => 0)');
  await until('it is offered too', async () => (await offer()).startsWith("No session in this tab|New session|claude|codex|the reader's|"));
  await shot('empty');
  await press('codex');
  assert.deepEqual(await until('Codex starts', () => argsOf('codex')), ['--no-alt-screen']);
  await until('on that tab', async () => (await text()).includes('codex is here') && !(await offer()));
  await sleep(2000);
  assert.ok(!(await text()).includes('Web page'), 'with no page to name');
  assert.equal(await inPanel('chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab.url || tab.pendingUrl)'), 'chrome://newtab/');
  assert.equal((await launches(three)).length, 2, 'in the window that was there');

  assert.deepEqual(await inPanel('wrong'), []);
  assert.deepEqual(errors, []);
  console.log('PASS a session started on the page in front');
} finally {
  if (context) await context.close().catch(() => {});
  for (const app of apps) await app.close().catch(() => {});
  site.close();
  checkout.remove();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
