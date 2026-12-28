// End-to-end test: what a hidden session brought back from the picker does when
// the code changed since its window started (docs/dev/auto-hide.md): the window
// comes back as it is, the picker closes, and the notice offers the restart.
// Launches the REAL app against an isolated userData dir.
//
//   1. at once for an idle agent. Some of the change is not committed, and it says
//      that a restart loads that too
//   2. once the agent is idle, for one at work
//
// The code that changes is a checkout of the test's own (own-checkout.mjs).
// Run: node test/e2e/unhide-older-code.mjs

import { followMainLog, launchFocused as launchElectron } from './electron.mjs';
import { ownCheckout } from './own-checkout.mjs';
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
const UD = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-unhide-e2e-')));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let passed = 0; const failures = [];
const check = (name, cond, extra = '') => { if (cond) { passed++; console.log(`  ✓ ${name}`); } else { failures.push(name); console.log(`  ✗ ${name} ${extra}`); } };

const checkout = ownCheckout();

for (const [id, prompt] of [[9, 'idle one, some of it not committed'], [8, 'working one']]) {
  sessionsLog.appendEvent(UD, { e: 'started', id, hue: id * 30, token: 'tok' + id });
  sessionsLog.appendEvent(UD, { e: 'cli', id, cli: 'true' });
  sessionsLog.appendEvent(UD, { e: 'prompt', id, prompt });
  sessionsLog.appendEvent(UD, { e: 'cwd', id, cwd: UD });
}
// A visible session held by this node process, so closing a window leaves one
// visible and no fresh window opens.
sessionsLog.writeActiveFile(UD, 7, { pid: process.pid, bootTime: sessionsLog.currentBootTime(), guiSession: guiSession.currentGuiSession(), touchedClock: 0, touchedAt: Date.now(), lastWorkingAt: 0, hiddenAt: null });

async function launch() {
  const app = await launchElectron({
    executablePath: ELECTRON_BIN,
    args: ['--no-sandbox', `--user-data-dir=${UD}`, checkout.entry],
    env: { ...process.env, ...checkout.env },
    timeout: 45_000,
  });
  const mainLog = await followMainLog(app);
  const w = { app, get log() { return mainLog.text; } };
  w.exited = new Promise(r => app.process().once('exit', (code) => r(code)));
  w.page = await app.firstWindow();
  await w.page.waitForSelector('.at-picker-input', { timeout: 30_000 });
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
// Resume `id` in window `w`, run `command` in its shell as its CLI, then close
// its window: the session hides. A shell left at its prompt would
// end the session instead, so `command` holds the terminal as one foreground
// job until the close. The code then changes, by `change`.
const pick = (w, id) => w.app.evaluate(({ BrowserWindow, ipcMain }, id) => {
  ipcMain.emit('front-act', { sender: BrowserWindow.getAllWindows()[0].webContents }, 'pickerPick', id);
}, id);
async function hiddenSession(w, id, command, change) {
  await pick(w, id);
  await sleep(2000);
  await w.page.evaluate(() => { const ta = document.querySelector('.xterm-helper-textarea'); if (ta) ta.focus(); });
  await w.page.keyboard.type(command);
  await w.page.keyboard.press('Enter');
  await sleep(1500);
  await w.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
  const rec = await waitFor(() => { const r = sessionsLog.readActiveFile(UD, id); return r && r.hiddenAt ? r : null; }, 5000);
  await sleep(50);
  change();
  return rec;
}
const cleanup = [];

try {
  const notice = (w) => w.page.evaluate(() => {
    const el = document.querySelector('.at-notice-standalone');
    return el ? el.textContent : null;
  });
  // The notice waits for the user to be at the window. Another app that takes the
  // keyboard meanwhile, such as a test beside this one, puts it off until they are back.
  const noticeAtWindow = (w, timeoutMs) => {
    let lookedAt = Date.now();
    return waitFor(async () => {
      const said = await notice(w);
      if (said || Date.now() - lookedAt < 2000) return said;
      lookedAt = Date.now();
      await w.app.evaluate(({ app, BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (win.isFocused()) return;
        app.focus({ steal: true });
        win.focus();
      });
      return null;
    }, timeoutMs);
  };
  const cameBack = async (w, picker, what) => {
    const code = await Promise.race([picker.exited, sleep(12_000).then(() => 'timeout')]);
    check(`${what}: the picker closes once the window is back`, code !== 'timeout', String(code));
    check(`${what}: which comes back as it is`, await w.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()));
  };

  // 1. Idle, and some of it not committed.
  const b = await launch(); cleanup.push(b);
  await hiddenSession(b, 9, 'sleep 600', () => { checkout.commit(); checkout.edit(); });
  const q = await launch(); cleanup.push(q);
  await sleep(6000);
  await pick(q, 9);
  await cameBack(b, q, 'not all committed');
  const both = await noticeAtWindow(b, 10_000);
  check('it says that a restart loads both', /code changed/.test(both) && /not committed yet/.test(both), JSON.stringify(both));
  checkout.commit(); // clean again

  // 2. Working.
  const c = await launch(); cleanup.push(c);
  await hiddenSession(c, 8, '(for i in $(seq 14); do echo work $i; sleep 1; done; sleep 600)', checkout.commit);
  const r = await launch(); cleanup.push(r);
  await pick(r, 8);
  await cameBack(c, r, 'working');
  check('nothing is said while it works', !(await notice(c)));
  const told = await noticeAtWindow(c, 25_000);
  check('and it is told once the agent is idle', /code changed/.test(told) && !/not committed/.test(told), JSON.stringify(told));
} finally {
  checkout.remove();
  if (failures.length) for (const w of cleanup) console.log('--- log\n' + w.log.split('\n').filter(l => /resume|auto-hide|picker/.test(l)).join('\n'));
  for (const w of cleanup) { try { await w.app.close(); } catch {} }
}

console.log(`\nunhide-older-code: ${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
