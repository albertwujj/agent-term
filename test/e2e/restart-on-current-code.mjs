// End-to-end test: the notice that the code changed restarts its session on the
// new code in one click. Launches the REAL app against an isolated userData dir.
// The window under test loads main with the successor spawn stubbed, so the
// click's launch is recorded and leaves no detached child; the test then
// starts the successor itself, with the environment the click asked for.
//
//   1. the notice carries the restart, and a click launches a window that is
//      told which session to carry on; the old window stays up meanwhile. It
//      says what ends with the old window
//   2. that window takes the session over: the old one closes, the session
//      resumes there through its CLI, and no picker shows
//   3. an agent at work is no reason to wait. The user went elsewhere before the
//      new window is up, which then comes without the keyboard. The session was in
//      Chrome's panel, which is gone: its CLI waits for that, and then starts here
//
// Run: node test/e2e/restart-on-current-code.mjs

import { followMainLog, launchElectron } from './electron.mjs';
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

for (const [id, prompt] of [[6, 'idle one'], [8, 'working one']]) {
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
    env: { ...process.env, ...env },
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
const newCode = (w, options = []) => w.app.evaluate(({ BrowserWindow }, options) => {
  BrowserWindow.getAllWindows()[0].webContents.send('front', 'new-code', { uncommitted: false, options });
}, options);
const launches = (w) => w.app.evaluate(() => globalThis.__newInstanceLaunches);
const button = (w) => w.page.locator('.at-notice-standalone .at-notice-action');
const text = (w) => w.page.locator('.at-notice-standalone .at-notice-text').textContent();
const isFocused = (w) => w.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused());
const fills = (w) => w.app.evaluate(({ BrowserWindow, screen }) => {
  const is = BrowserWindow.getAllWindows()[0].getBounds(); const all = screen.getDisplayMatching(is).workArea;
  return is.width >= all.width && is.height >= all.height;
});
const shot = async (w, name) => { if (SHOTS) await w.page.screenshot({ path: path.join(SHOTS, name) }); };
const cleanup = [];

try {
  console.log('1 — the notice restarts its session in one click');
  const a = await launch({ entry: BOOTSTRAP }); cleanup.push(a);
  await session(a, 6, 'sh -c "seq 900 920; sleep 600"');
  await sleep(6000);   // past the 5s of output that reads as working
  await newCode(a, ['--permission-mode']);
  await button(a).waitFor({ timeout: 5000 });
  check('the notice offers the restart', (await button(a).textContent()) === 'Restart on the new code');
  await shot(a, 'restart-notice.png');
  check('and says what ends with the window', /new window\. The options it was started with \(--permission-mode\) are not used again\. Work under way stops, and a prompt or comments not sent are lost\.$/.test(await text(a)), await text(a));
  const screen = await a.page.locator('.xterm-screen').boundingBox();
  await a.page.mouse.dblclick(screen.x + 15, screen.y + 100); // under the notice
  await a.page.waitForSelector('.terminal-comment-selection-hint');
  await a.page.keyboard.type('why this');
  await a.page.click('.at-notice-standalone .at-notice-text'); // it waits, unsent
  await a.page.waitForSelector('.terminal-comment-footer', { timeout: 5000 });
  await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 600));
  await sleep(600);
  await shot(a, 'restart-notice-comment.png');
  const ends = await a.page.evaluate(() => ['.at-notice-standalone', '.terminal-comment-footer'].map((s) => document.querySelector(s).getBoundingClientRect()).map((r) => [r.top, r.bottom]));
  check('the bar of the comments is under the notice', ends[1][0] >= ends[0][1], JSON.stringify(ends));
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

  console.log('3 — a working agent, and a user who went elsewhere meanwhile');
  const c = await launch({ entry: BOOTSTRAP }); cleanup.push(c);
  await session(c, 8, 'sh -c "while :; do echo at work; sleep 1; done"');
  await sleep(1500);
  await newCode(c);
  await button(c).click();
  check('one click restarts it at work', !!(await waitFor(async () => (await launches(c)).length === 1, 5000)));
  const went = (await launches(c))[0];
  check('with the session, over this window', went.resume === '8' && /^window:/.test(went.over), JSON.stringify(went));
  sessionsLog.updateActiveFile(UD, 8, { inFront: false, inPanel: true }, await c.app.evaluate(() => process.pid));
  const d = await launch({ env: {
    AGENT_TERM_RESUME_SESSION: '8', AGENT_TERM_OVER: went.over,
    AGENT_TERM_CHROME_PANEL: '1', AGENT_TERM_CHROME_HOSTS_DIR: path.join(UD, 'NativeMessagingHosts'),
  } }); cleanup.push(d);
  check('the new window has no keyboard', !(await isFocused(d)));
  check('and fills the screen', await fills(d));
  check('and the session goes over', (await Promise.race([c.exited, sleep(10_000).then(() => 'timeout')])) !== 'timeout', c.log.slice(-300));
  const resumed = () => /armed intercept after picker-pick id=8/.test(d.log);
  await sleep(2000);
  check('its CLI waits for the panel', !resumed());
  check('and starts with none', !!(await waitFor(resumed, 10_000)), d.log.slice(-300));
} catch (err) {
  failures.push('exception: ' + (err && err.stack || err));
  console.log('  ✗ ' + (err && err.stack || err));
} finally {
  for (const w of cleanup) { try { await w.app.close(); } catch {} }
  fs.rmSync(UD, { recursive: true, force: true });
  fs.rmSync(T, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
