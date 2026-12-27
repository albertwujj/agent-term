// The session picker is wherever the terminal is, end to end: a window's picker
// comes with it into Chrome's panel, with what was typed there, and goes back
// with it; a CLI that exits in the panel opens it there; a session started,
// resumed, or live in another window is in the panel; and when the code changed,
// the window that takes the old one's place is in the panel too.
//
// Set up as chrome-panel.mjs is, with a fake `claude` first on PATH as in
// cli-exit-picker.mjs, and code of the test's own to change (own-checkout.mjs).
// Run after npm run build: node test/e2e/chrome-panel-picker.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { launchElectron, followMainLog, CHECKOUT_DIR } from './electron.mjs';
import { ownCheckout } from './own-checkout.mjs';

const require = createRequire(import.meta.url);
const CHROME = process.env.AGENT_TERM_CHROME || {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  linux: '/usr/bin/google-chrome',
}[process.platform];
if (!CHROME || !fs.existsSync(CHROME)) { console.log('SKIP chrome panel picker: no Google Chrome here'); process.exit(0); }
const sessionsLog = require(path.join(CHECKOUT_DIR, 'src', 'sessions-log.js'));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-pick-')));
const userData = path.join(tmp, 'app');
const profile = path.join(tmp, 'chrome');
const home = path.join(tmp, 'home');
const bin = path.join(tmp, 'bin');
const work = path.join(tmp, 'work');
const shots = process.env.AGENT_TERM_SHOTS;
for (const dir of [home, bin, work]) fs.mkdirSync(dir);
for (const rc of ['.bashrc', '.zshrc', '.profile']) fs.writeFileSync(path.join(home, rc), `export PATH='${bin}':"$PATH"\n`);
fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh
# At work and idle in the title, as Claude Code says it.
printf '\\033]0;✳ Claude Code\\007'
printf 'claude is here\\n❯ '
while IFS= read -r line; do
  [ "$line" = /exit ] && exit 0
  printf '\\033]0;⠂ Claude Code\\007'; sleep 1.5
  printf 'heard: %s\\n\\033]0;✳ Claude Code\\007❯ ' "$line"
done
`, { mode: 0o755 });
// The window that takes another's place is this test's to open, with what it was
// to be opened with.
const boot = path.join(tmp, 'boot.cjs');
fs.writeFileSync(boot, `
  const { EventEmitter } = require('node:events');
  globalThis.__launches = [];
  require(${JSON.stringify(path.join(CHECKOUT_DIR, 'src/relaunch.js'))}).spawnNewInstance = (argv, execPath, { env = {} }) => {
    globalThis.__launches.push(Object.fromEntries(Object.entries(env).filter(([name]) => /^AGENT_TERM_(START_CWD|READY_FILE|RESUME_SESSION|REPLACES|OVER)$/.test(name))));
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
const picker = (target) => target.evaluate(() => {
  const input = document.querySelector('.at-picker-input');
  return input && {
    text: input.value, focused: document.activeElement === input,
    ids: [...document.querySelectorAll('.at-picker-row[data-id]')].map((row) => Number(row.dataset.id)),
  };
});
const has = (target, selector) => target.evaluate((s) => !!document.querySelector(s), selector);

let inFront = null;
const isInFront = () => inFront.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused());

let context;
try {
  const one = await openWindow();
  await one.page.waitForSelector('.at-picker-input');
  await one.page.keyboard.type('abc');

  context = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME, headless: !process.env.AGENT_TERM_E2E_WINDOW, viewport: { width: 380, height: 900 },
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: path.join(userData, 'chrome-panel', 'extension') });
  const panel = await context.newPage();
  panel.on('pageerror', (error) => errors.push(`panel: ${error.message}`));
  await panel.setViewportSize({ width: 380, height: 900 });
  await panel.goto(`chrome-extension://${id}/panel.html`);
  const shot = async (name) => { if (shots) { await sleep(250); await panel.screenshot({ path: path.join(shots, `picker-${name}.png`) }); } };
  const screen = () => panel.evaluate(() => {
    const { buffer } = window.agentTermPanel.terminal;
    return Array.from({ length: buffer.active.length }, (_, y) => buffer.active.getLine(y).translateToString(true)).join('\n');
  });
  const say = async (text) => { await panel.keyboard.type(text); await panel.keyboard.press('Enter'); await sleep(300); };
  const prompts = () => sessionsLog.readLog(userData).filter((event) => event.e === 'prompt');
  const sessionOf = async (text) => (await until(`the session of ${text}`, () => prompts().find((event) => event.prompt === text))).id;
  const pickerInPanel = (what) => until(`${what}, and has the keyboard`, async () => {
    const open = await picker(panel);
    return open && open.focused && open;
  });

  // A window on its picker, with something typed there.
  let shown = await pickerInPanel('the picker comes with the terminal');
  assert.equal(shown.text, 'abc', 'with what was typed there');
  assert.equal(await picker(one.page), null, 'the window has none');
  await panel.keyboard.type('d');
  await sleep(200);
  await one.app.evaluate(({ BrowserWindow, app }) => { // a test takes no focus
    const win = BrowserWindow.getAllWindows()[0];
    win.show = () => {}; win.focus = () => {}; app.focus = () => {};
  });
  await panel.click('#yield');
  shown = await until('the picker goes back with it', () => picker(one.page));
  assert.equal(shown.text, 'abcd');
  assert.equal(await picker(panel), null);
  await panel.click('text=Take back');
  await until('and comes again', async () => ((await picker(panel)) || {}).text === 'abcd');
  await panel.fill('.at-picker-input', '');
  await shot('empty');

  // Escape leaves the shell and the strip; the chord has the picker back.
  await panel.keyboard.press('Escape');
  await until('Escape closes it', async () => !(await picker(panel)));
  assert.ok(await has(panel, '.at-launcher'), 'the strip that starts a CLI is there');
  await shot('strip');
  await panel.setViewportSize({ width: 360, height: 900 });
  assert.ok(await panel.evaluate(() => document.querySelector('.at-launcher-close').getBoundingClientRect().right <= innerWidth), 'all of it, in the narrowest panel');
  // A launch line left at the prompt, in a panel lower than the terminal: its
  // band does not cover it, though the shell is empty but for that line.
  await panel.setViewportSize({ width: 380, height: 420 });
  await panel.click('.at-launcher-chip[data-cli="codex"]', { modifiers: ['Shift'] });
  await until('the line is typed', async () => /codex/.test(await screen()));
  await until('its band takes the place of the strip', async () => (await has(panel, '.at-resume-hint.launch')) && !(await has(panel, '.at-launcher')));
  await sleep(400); // it slides in
  await shot('launch-line');
  const line = await panel.evaluate(() => {
    const band = document.querySelector('.at-resume-hint.launch').getBoundingClientRect();
    const box = document.querySelector('.xterm-screen').getBoundingClientRect();
    return { band: band.bottom, first: box.top, room: document.querySelector('#room').getBoundingClientRect().bottom };
  });
  assert.ok(line.first >= line.band - 1 && line.first < line.room, `the first line is in sight, below the band: ${JSON.stringify(line)}`);
  await panel.keyboard.press('Control+C');
  await until('the band goes with the line', async () => !(await has(panel, '.at-resume-hint')));
  await panel.setViewportSize({ width: 380, height: 900 });
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  await panel.keyboard.press(`${mod}+Shift+S`);
  await pickerInPanel('the chord opens it again');
  await panel.keyboard.press('Escape');
  await until('closed', async () => !(await picker(panel)));

  // A CLI started from the strip, and left.
  await panel.click('.at-launcher-chip[data-cli="claude"]');
  await until('claude runs', async () => /claude is here/.test(await screen()));
  assert.ok(!(await has(panel, '.at-launcher')), 'the strip goes');
  await sleep(500);
  await say('first task here');
  const first = await sessionOf('first task here');
  await until('the panel has its name', async () => /first task/.test(await panel.textContent('#title')));
  await panel.keyboard.press('Control+C');
  shown = await pickerInPanel('a CLI that exits opens the picker in the panel');
  assert.ok(shown.ids.includes(first), `with the ended session in it: ${JSON.stringify(shown)}`);
  assert.equal(await picker(one.page), null, 'and not in the window behind Chrome');
  await shot('exited');

  // That session again.
  await panel.click(`.at-picker-row[data-id="${first}"]`);
  await until('it resumes in the panel', async () => (await screen()).split('claude is here').length > 1 && (sessionsLog.readActiveFile(userData, first) || {}).pid === one.pid);
  assert.ok(await has(panel, '.at-resume-hint'), 'the band says how the resume goes on');
  await shot('band');
  await sleep(1000);
  // Its Enter is the resume's: it is not a line of the user's.
  await panel.click('.at-resume-hint-close');
  await say('/exit');
  await pickerInPanel('and is left again');

  // A session live in another window.
  const two = await openWindow();
  await two.page.waitForSelector('.at-picker-input');
  await two.page.keyboard.press('Escape');
  await two.page.click('.at-launcher-chip[data-cli="claude"]');
  await sleep(1500);
  await two.page.keyboard.type('second task there');
  await two.page.keyboard.press('Enter');
  const second = await sessionOf('second task there');
  await two.app.evaluate(({ BrowserWindow, app }) => {
    const win = BrowserWindow.getAllWindows()[0];
    globalThis.__came = [];
    win.show = () => globalThis.__came.push('show'); win.focus = () => globalThis.__came.push('focus');
    app.focus = () => globalThis.__came.push('front');
  });
  await panel.keyboard.press('Escape');
  await until('closed', async () => !(await picker(panel)));
  await panel.keyboard.press(`${mod}+Shift+S`);
  await until('the other window\'s session is listed', async () => ((await picker(panel)) || { ids: [] }).ids.includes(second));
  await panel.click(`.at-picker-row[data-id="${second}"]`);
  await until('the panel goes to its window', async () => /heard: second task there/.test(await screen()));
  await until('the window it left had nothing, and closes', () => one.over);
  await until('the other has given its terminal', async () => has(two.page, '.at-panel-cover'));
  assert.deepEqual(await two.app.evaluate(() => globalThis.__came), [], 'and stays behind Chrome');

  // Another app in front from here on, as Chrome is: with none there, macOS
  // brings the next window up itself when one closes.
  if (process.platform === 'darwin') {
    inFront = await launchElectron({
      executablePath: require('electron'),
      args: ['--no-sandbox', `--user-data-dir=${path.join(tmp, 'front')}`, path.join(CHECKOUT_DIR, 'test/fixtures/foreground-app.js')],
      timeout: 45_000,
    });
    await inFront.firstWindow();
    await inFront.evaluate(({ app, BrowserWindow }) => { app.focus({ steal: true }); BrowserWindow.getAllWindows()[0].focus(); });
    await until('another app in front', isInFront);
  }

  // The code changed: told in the panel once idle.
  await sleep(5500);
  checkout.commit();
  checkout.edit();
  await say('something short');
  const notice = await until('the notice is in the panel', () => panel.evaluate(() => {
    const el = document.querySelector('.at-notice-standalone');
    return el && el.textContent;
  }), 25_000);
  assert.match(notice, /code changed.*not committed yet/);
  assert.ok(!(await has(two.page, '.at-notice-standalone')), 'and not in the window');
  await shot('notice');

  // Its restart: the session goes on in a new window, and the panel with it.
  const asksFor = (win, n) => until('a window is asked for', async () => (await win.app.evaluate(() => globalThis.__launches))[n - 1]);
  const behind = async (win) => {
    assert.equal(await win.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused()), false, 'it does not come to the front');
    if (inFront) assert.ok(await isInFront(), 'and what was there stays');
  };
  // It waits for what is typed here and not sent, and then for the agent's answer.
  await panel.click('.xterm-screen');
  await panel.keyboard.type('one more thing');
  await panel.click('.at-notice-action');
  const says = (what) => until(String(what), () => panel.evaluate((source) => new RegExp(source).test((document.querySelector('.at-notice-standalone') || {}).textContent), what.source));
  await says(/once your prompt is sent or cleared.*Cancel$/);
  await shot('waits');
  assert.deepEqual(await two.app.evaluate(() => globalThis.__launches), []);
  await panel.click('.xterm-screen');
  await panel.keyboard.press('Enter');
  let asked = await asksFor(two, 1);
  assert.match(await screen(), /heard: one more thing/);
  assert.equal(asked.AGENT_TERM_REPLACES, String(two.pid));
  assert.equal(asked.AGENT_TERM_RESUME_SESSION, String(second));
  const three = await openWindow(asked);
  await behind(three);
  await until('the old window closes', () => two.over, 20_000);
  await until('the panel has the new one', async () => has(three.page, '.at-panel-cover'));
  await until('where the session resumes', async () => /claude is here/.test(await screen()) && (sessionsLog.readActiveFile(userData, second) || {}).pid === three.pid);
  assert.equal(await picker(panel), null, 'with no picker');
  assert.ok(!(await has(panel, '.at-notice-standalone')), 'and nothing more to say');
  await shot('restarted');

  // Left after another commit, its next session is a new window's.
  checkout.commit();
  await sleep(500);
  await panel.click('.at-resume-hint-close');
  await panel.keyboard.press('Control+C');
  asked = await asksFor(three, 1);
  assert.equal(asked.AGENT_TERM_REPLACES, String(three.pid));
  assert.equal(await picker(panel), null, 'no picker meanwhile');
  await shot('coming');
  const four = await openWindow(asked);
  await behind(four);
  await until('that window closes', () => three.over, 20_000);
  shown = await pickerInPanel('the panel follows, and has the new one\'s picker');
  assert.ok([first, second].every((one) => shown.ids.includes(one)), JSON.stringify(shown));
  await until('it is the new window\'s', async () => has(four.page, '.at-panel-cover'));
  assert.deepEqual(errors, [], 'no exceptions');
  console.log('PASS chrome panel picker');
} catch (error) {
  console.log(JSON.stringify(sessionsLog.readLog(userData)));
  const rest = context && context.pages().at(-1);
  if (rest) console.log(await rest.evaluate(() => {
    const active = window.agentTermPanel && window.agentTermPanel.terminal.buffer.active;
    return active && Array.from({ length: active.length }, (_, y) => active.getLine(y).translateToString(true)).filter(Boolean).join('\n');
  }).catch(() => ''));
  for (const app of apps) console.log((await followMainLog(app).then((log) => log.text, () => '')).split('\n').filter((l) => /\[(panel|picker|cli|resume|new-code|new-instance|auto-hide)\]/.test(l)).slice(-14).join('\n'), '\n--');
  throw error;
} finally {
  if (context) await context.close().catch(() => {});
  for (const app of [...apps, inFront]) if (app) await app.close().catch(() => {});
  checkout.remove();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
