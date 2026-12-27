// End-to-end test: the notice that the code changed restarts its session on the
// new code in one click. Launches the REAL app against an isolated userData dir.
// The window under test loads main with the successor spawn stubbed, so the
// click's launch is recorded and leaves no detached child; the test then
// starts the successor itself, with the environment the click asked for.
//
//   1. the notice carries the restart, and a click launches a window that is
//      told which session to carry on; the old window stays up meanwhile. A
//      comment not sent holds it
//   2. that window takes the session over: the old one closes, the session
//      resumes there through its CLI, and no picker shows
//   3. a working agent: the click holds, the notice says until when, and Cancel
//      calls it off. Pressed again, it goes on by itself once the agent is idle,
//      after a prompt typed meanwhile is gone too, without taking the keyboard
//   4. an agent that starts working before the new window is up keeps its
//      window, the new window closes, and another comes once it is idle
//   5. Claude has an agent at work in the background: the click holds. With a command
//      running there, the click asks once more, and so does one started before
//      the new window is up; the second click restarts, and the session goes over
//
// Run: node test/e2e/restart-on-current-code.mjs

import { followMainLog, launchElectron } from './electron.mjs';
import { standInClaude } from './stand-in-claude.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import url from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const sessionsLog = require(path.join(APP_DIR, 'src', 'sessions-log.js'));
const guiSession = require(path.join(APP_DIR, 'src', 'gui-session.js'));
const ELECTRON_BIN = process.platform === 'darwin'
  ? path.join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  : path.join(APP_DIR, 'node_modules/electron/dist/electron');
// realpath: Electron reports userData resolved through /var -> /private/var.
const UD = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-restart-e2e-')));
const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-restart-boot-')));
const SHOTS = process.env.AGENT_TERM_E2E_SHOTS || null;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let passed = 0; const failures = [];
const check = (name, cond, extra = '') => { if (cond) { passed++; console.log(`  ✓ ${name}`); } else { failures.push(name); console.log(`  ✗ ${name} ${extra}`); } };

const BOOTSTRAP = path.join(T, 'bootstrap.cjs');
fs.writeFileSync(BOOTSTRAP, `
  const { EventEmitter } = require('node:events');
  globalThis.__newInstanceLaunches = [];
  require(${JSON.stringify(path.join(APP_DIR, 'src/relaunch.js'))}).spawnNewInstance = (argv, execPath, options) => {
    globalThis.__newInstanceLaunches.push({ resume: (options.env || {}).AGENT_TERM_RESUME_SESSION || null, over: (options.env || {}).AGENT_TERM_OVER || null });
    const child = new EventEmitter();
    child.pid = 12345;
    return child;
  };
  require(${JSON.stringify(path.join(APP_DIR, 'src/main.js'))});
`);

// An agent of no name that shows an empty prompt when idle, and works for as many
// seconds as it is told. With a second word it has a question after that, at first.
const AGENT = path.join(T, 'agent');
fs.writeFileSync(AGENT, `#!/bin/sh
n=$1 ask=$2
while :; do
  i=0; while [ $i -lt "$n" ]; do i=$((i+1)); echo "work $i"; sleep 1; done
  if [ -n "$ask" ]; then ask=; printf '\\033[?25lGo on?\\n❯ 1. Yes\\n  2. No\\n'; read -r n; printf '\\033[?25h'; fi
  printf '❯ '; read -r n || exit
done
`, { mode: 0o755 });

for (const [id, prompt] of [[6, 'idle one'], [8, 'working one'], [9, 'one with a command in the background']]) {
  sessionsLog.appendEvent(UD, { e: 'started', id, hue: id * 30, token: 'tok' + id });
  sessionsLog.appendEvent(UD, { e: 'cli', id, cli: 'true' });
  sessionsLog.appendEvent(UD, { e: 'prompt', id, prompt });
  sessionsLog.appendEvent(UD, { e: 'cwd', id, cwd: UD });
}
// A visible session held by this node process, so a window that closes leaves
// one visible and no fresh window opens.
sessionsLog.writeActiveFile(UD, 7, { pid: process.pid, bootTime: sessionsLog.currentBootTime(), guiSession: guiSession.currentGuiSession(), touchedClock: 0, touchedAt: Date.now(), lastWorkingAt: 0, hiddenAt: null });

async function launch({ entry = APP_DIR, env = {} } = {}) {
  const app = await launchElectron({
    executablePath: ELECTRON_BIN,
    args: ['--no-sandbox', `--user-data-dir=${UD}`, entry],
    env: { ...process.env, ...claude.env, ...env },
    timeout: 45_000,
  });
  const mainLog = await followMainLog(app);
  const w = { app, get log() { return mainLog.text; } };
  w.exited = new Promise(r => app.process().once('exit', (code) => r(code)));
  w.page = await app.firstWindow();
  await w.page.waitForSelector('.xterm-helper-textarea', { state: 'attached', timeout: 30_000 });
  return w;
}
async function waitFor(fn, timeoutMs) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) return null;
    await sleep(200);
  }
}
// Resume `id` in window `w` and run `command` in its shell as its CLI: one
// foreground job that holds the terminal.
async function session(w, id, command) {
  await w.page.waitForSelector('.at-picker-input', { timeout: 30_000 });
  await w.app.evaluate(({ BrowserWindow, ipcMain }, id) => { ipcMain.emit('front-act', { sender: BrowserWindow.getAllWindows()[0].webContents }, 'pickerPick', id); }, id);
  await sleep(2000);
  await w.page.evaluate(() => { const ta = document.querySelector('.xterm-helper-textarea'); if (ta) ta.focus(); });
  await w.page.keyboard.type(command);
  await w.page.keyboard.press('Enter');
}
const newCode = (w) => w.app.evaluate(({ BrowserWindow }) => {
  BrowserWindow.getAllWindows()[0].webContents.send('front', 'new-code', { uncommitted: false });
});
const launches = (w) => w.app.evaluate(() => globalThis.__newInstanceLaunches);
const button = (w) => w.page.locator('.at-notice-standalone .at-notice-action');
const text = (w) => w.page.locator('.at-notice-standalone .at-notice-text').textContent();
const says = (w, what, ms = 8000) => waitFor(async () => what.test(await text(w)), ms);
const isFocused = (w) => w.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused());
const fills = (w) => w.app.evaluate(({ BrowserWindow, screen }) => {
  const is = BrowserWindow.getAllWindows()[0].getBounds(); const all = screen.getDisplayMatching(is).workArea;
  return is.width >= all.width && is.height >= all.height;
});
const shot = async (w, name) => { if (SHOTS) await w.page.screenshot({ path: path.join(SHOTS, name) }); };
const cleanup = [];
const claude = standInClaude();

try {
  console.log('1 — the notice restarts its session in one click');
  const a = await launch({ entry: BOOTSTRAP }); cleanup.push(a);
  await session(a, 6, 'sh -c "seq 900 920; sleep 600"');
  await sleep(6000);   // past the 5s of output that reads as working
  await newCode(a);
  await button(a).waitFor({ timeout: 5000 });
  check('the notice offers the restart', (await button(a).textContent()) === 'Restart on the new code');
  await shot(a, 'restart-notice.png');
  const screen = await a.page.locator('.xterm-screen').boundingBox();
  await a.page.mouse.dblclick(screen.x + 15, screen.y + 100); // under the notice
  await a.page.waitForSelector('.terminal-comment-selection-hint');
  await a.page.keyboard.type('why this');
  check('a comment is being written', !!(await waitFor(() => a.page.evaluate(() => (document.querySelector('.terminal-comment-bubble textarea') || {}).value === 'why this'), 3000)));
  await button(a).click();
  check('and holds the restart', !!(await says(a, /once your comments are sent or discarded/)) && !(await launches(a)).length, await text(a));
  await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 600));
  await sleep(600);
  await shot(a, 'restart-waits-comment.png');
  const ends = await a.page.evaluate(() => ['.at-notice-standalone', '.terminal-comment-footer'].map((s) => document.querySelector(s).getBoundingClientRect()).map((r) => [r.top, r.bottom]));
  check('the bar of the comments is under the notice', ends[1][0] >= ends[0][1], JSON.stringify(ends));
  await button(a).click();
  await a.page.click('.terminal-comment-footer button:has-text("Discard")');
  check('and the bar goes', !(await a.page.locator('.terminal-comment-footer').count()) && !!(await says(a, /code changed/)));
  await a.app.evaluate(({ app, BrowserWindow }) => { app.focus({ steal: true }); BrowserWindow.getAllWindows()[0].focus(); });
  await sleep(500);
  await button(a).click();
  const asked = await waitFor(async () => (await launches(a)).length, 5000);
  check('one window is launched', asked === 1, JSON.stringify(await launches(a)));
  check('told which session to carry on', (await launches(a))[0].resume === '6', JSON.stringify(await launches(a)));
  check('the button waits', await button(a).isDisabled() && (await button(a).textContent()) === 'Restarting…');
  check('the old window still holds the session', sessionsLog.isSessionActive(sessionsLog.readActiveFile(UD, 6)));

  console.log('2 — the new window takes the session over');
  const READY = path.join(UD, 'window-ready-e2e');
  const there = await isFocused(a);
  check(`it is on record whether the user is there (${there})`, sessionsLog.readActiveFile(UD, 6).inFront === there);
  const b = await launch({ env: { AGENT_TERM_RESUME_SESSION: '6', AGENT_TERM_OVER: (await launches(a))[0].over, AGENT_TERM_READY_FILE: READY } }); cleanup.push(b);
  check('a window asked to say when it is up does', !!(await waitFor(() => fs.existsSync(READY), 5000)));
  check('with the user there, it has the keyboard', !there || !!(await waitFor(() => isFocused(b), 3000)));
  check('and fills the screen', await fills(b));
  check('and does not pass the request on', await b.app.evaluate(() => process.env.AGENT_TERM_READY_FILE === undefined));
  const bPid = await b.app.evaluate(() => process.pid);
  const aCode = await Promise.race([a.exited, sleep(10_000).then(() => 'timeout')]);
  check('the old window closes', aCode !== 'timeout', String(aCode));
  check('it says why', /session 6 closes; its new window resumes it/.test(a.log));
  const rec = await waitFor(() => { const r = sessionsLog.readActiveFile(UD, 6); return r && r.pid === bPid ? r : null; }, 8000);
  check('the session resumes in the new window', !!rec, JSON.stringify(sessionsLog.readActiveFile(UD, 6)));
  check('through its CLI', !!(await waitFor(() => /armed intercept after picker-pick id=6/.test(b.log), 5000)));
  check('with the resume band, and no banner', !!(await waitFor(() => b.page.evaluate(() => {
    const el = document.querySelector('.at-resume-hint');
    return !!el && !el.querySelector('.at-resume-hint-note');
  }), 5000)));
  check('and no picker', !(await b.page.evaluate(() => !!document.querySelector('.at-picker-input'))));
  check('the id does not reach the windows it opens', await b.app.evaluate(() => process.env.AGENT_TERM_RESUME_SESSION === undefined));
  await shot(b, 'restart-resumed.png');
  await b.app.close();
  cleanup.length = 0;

  console.log('3 — a working agent: the restart waits for it');
  const c = await launch({ entry: BOOTSTRAP }); cleanup.push(c);
  await session(c, 8, `${AGENT} 14 ask`);
  await sleep(1500);
  await newCode(c);
  await button(c).click();
  check('the notice says until when', !!(await says(c, /restarts on the new code once its agent is idle/)), await text(c));
  check('and stays, with a way to call it off', (await button(c).textContent()) === 'Cancel' && !(await c.page.locator('.at-notice-standalone .at-notice-close').count()));
  await shot(c, 'restart-waits.png');
  await button(c).click();
  check('Cancel does', !!(await says(c, /code changed/)) && (await button(c).textContent()) === 'Restart on the new code');
  await button(c).click();
  await says(c, /once its agent is idle/);
  check('nothing is launched meanwhile', (await launches(c)).length === 0);
  check('at a question, it waits for the answer', !!(await says(c, /once its question is answered/, 25_000)), await text(c));
  await button(c).click();
  await says(c, /code changed/);
  await button(c).click();
  check('pressed there too', !!(await says(c, /once its question is answered/)) && (await launches(c)).length === 0, await text(c));
  await c.page.locator('.xterm-screen').click();
  await c.page.keyboard.press('Enter');
  await waitFor(() => c.page.evaluate(() => window.unsentHere().emptyPrompt), 2000);
  await c.page.keyboard.type('not sent');
  check('idle, it waits for the prompt typed', !!(await says(c, /once your prompt is sent or cleared/, 25_000)), await text(c));
  await shot(c, 'restart-waits-prompt.png');
  await sleep(4000);
  check('for as long as it is there', (await launches(c)).length === 0);
  for (let i = 0; i < 8; i++) await c.page.keyboard.press('Backspace');
  check('and goes on by itself once it is deleted', !!(await waitFor(async () => (await launches(c)).length === 1, 10_000)));
  const went = (await launches(c))[0];
  check('with the session, over this window', went.resume === '8' && /^window:/.test(went.over), JSON.stringify(went));
  check('it is on record whether the user is there', sessionsLog.readActiveFile(UD, 8).inFront === await isFocused(c));

  console.log('4 — an agent that started working before the new window is up');
  await c.page.keyboard.type('9\n');
  const cPid = await c.app.evaluate(() => process.pid);
  sessionsLog.updateActiveFile(UD, 8, { inFront: false }, cPid);
  const d = await launch({ env: { AGENT_TERM_RESUME_SESSION: '8', AGENT_TERM_OVER: went.over } }); cleanup.push(d);
  check('with the user elsewhere, the new window has no keyboard', !(await isFocused(d)));
  check('and fills the screen', await fills(d));
  check('the old window keeps the session', !!(await waitFor(() => /session 8 keeps its window for now: work/.test(c.log), 8000)), c.log.slice(-300));
  check('and says it waits again', !!(await says(c, /once its agent is idle/)));
  check('the session is still the old window\'s', (sessionsLog.readActiveFile(UD, 8) || {}).pid === cPid);
  const dCode = await Promise.race([d.exited, sleep(15_000).then(() => 'timeout')]);
  check('the new window closes', dCode !== 'timeout', String(dCode));
  check('another comes once the agent is idle', !!(await waitFor(async () => (await launches(c)).length === 2, 20_000)));
  const d2 = await launch({ env: { AGENT_TERM_RESUME_SESSION: '8' } }); cleanup.push(d2);
  check('and has the session', (await Promise.race([c.exited, sleep(10_000).then(() => 'timeout')])) !== 'timeout', c.log.slice(-300));
  await d2.app.close();

  console.log('5 — a command in the background is asked about');
  const e = await launch({ entry: BOOTSTRAP }); cleanup.push(e);
  await session(e, 9, claude.command);
  check('Claude runs', !!(await waitFor(claude.running, 20_000)));
  await sleep(6000);
  const asks = () => waitFor(async () => (await button(e).textContent()) === 'Stop it and restart' && !(await button(e).isDisabled()), 8000);
  await newCode(e);
  await button(e).click();
  check('idle, it restarts at the first click', !!(await waitFor(async () => (await launches(e)).length === 1, 8000)));
  claude.is('shell'); // it starts one before the new window is up
  const f = await launch({ env: { AGENT_TERM_RESUME_SESSION: '9' } }); cleanup.push(f);
  check('the old window keeps the session, and asks', !!(await asks()) && /session 9 keeps its window for now: command/.test(e.log), e.log.slice(-400));
  check('saying what ends', /still running in the background\. Restarting stops it\./.test(await text(e)), await text(e));
  await shot(e, 'restart-ends-command.png');
  check('the new window closes', (await Promise.race([f.exited, sleep(15_000).then(() => 'timeout')])) !== 'timeout');
  claude.is('busy');
  await newCode(e); // as a later commit would say it
  await button(e).click();
  check('with an agent at work there, the click holds', !!(await says(e, /once its agent is idle/)) && (await launches(e)).length === 1);
  claude.is('shell');
  check('and the command it leaves is asked about', !!(await asks()));
  await newCode(e);
  await button(e).click();
  check('with the command running, the first click asks', !!(await asks()) && (await launches(e)).length === 1, JSON.stringify(await launches(e)));
  await button(e).click();
  check('and the second restarts', !!(await waitFor(async () => (await launches(e)).length === 2, 8000)));
  const g = await launch({ env: { AGENT_TERM_RESUME_SESSION: '9' } }); cleanup.push(g);
  check('the session goes over', (await Promise.race([e.exited, sleep(10_000).then(() => 'timeout')])) !== 'timeout');
} catch (err) {
  failures.push('exception: ' + (err && err.stack || err));
  console.log('  ✗ ' + (err && err.stack || err));
} finally {
  for (const w of cleanup) { try { await w.app.close(); } catch {} }
  fs.rmSync(UD, { recursive: true, force: true });
  fs.rmSync(T, { recursive: true, force: true });
  claude.remove();
}

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
