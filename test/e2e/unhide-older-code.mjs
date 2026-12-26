// End-to-end test: what a hidden session brought back from the picker does when
// the code changed since its window started (docs/dev/auto-hide.md). Launches
// the REAL app against an isolated userData dir.
//
//   1. all of the change is committed: the window closes when picked, and its
//      session resumes in the picker's window
//   2. some of it is not: the window comes back as it is, the picker closes, and
//      a notice says that a restart loads both
//   3. the agent is working: the window comes back as it is, and is told once
//      the agent is idle
//   4. Claude is idle, with a command running in the background: the window
//      comes back as it is, and is told
//
// The code that changes is a checkout of the test's own (own-checkout.mjs).
// Run: node test/e2e/unhide-older-code.mjs

import { followMainLog, launchElectron } from './electron.mjs';
import { ownCheckout } from './own-checkout.mjs';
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
const UD = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-unhide-e2e-')));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let passed = 0; const failures = [];
const check = (name, cond, extra = '') => { if (cond) { passed++; console.log(`  ✓ ${name}`); } else { failures.push(name); console.log(`  ✗ ${name} ${extra}`); } };

const checkout = ownCheckout();
const claude = standInClaude('shell');

for (const [id, prompt] of [[6, 'idle one'], [9, 'idle one, some of it not committed'], [8, 'working one'], [10, 'one with a command in the background']]) {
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
    env: { ...process.env, ...checkout.env, ...claude.env },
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
  // 1. Idle, and all committed: it closes, and the session resumes in the picker.
  const a = await launch(); cleanup.push(a);
  const aPid = await a.app.evaluate(() => process.pid);
  await hiddenSession(a, 6, 'sleep 600', checkout.commit);   // an idle CLI: no output
  const p = await launch(); cleanup.push(p);
  await sleep(6000);                     // past the 5s of output that reads as working
  const pPid = await p.app.evaluate(() => process.pid);
  // Every band this window shows, in order, from before the pick.
  await p.page.evaluate(() => {
    window.__bands = [];
    new MutationObserver(() => {
      const el = document.querySelector('.at-resume-hint-text');
      const text = el ? el.textContent.replace(/\s+/g, ' ').trim() : '';
      if (text && window.__bands.at(-1) !== text) window.__bands.push(text);
    }).observe(document.body, { childList: true, subtree: true });
  });
  await pick(p, 6);
  const aCode = await Promise.race([a.exited, sleep(10_000).then(() => 'timeout')]);
  check('the older window closes', aCode !== 'timeout', String(aCode));
  check('it says why', /session 6 started before the code changed; closing so it resumes on the current code/.test(a.log));
  const rec6 = await waitFor(() => { const r = sessionsLog.readActiveFile(UD, 6); return r && r.pid === pPid ? r : null; }, 5000);
  check('the session resumes in the picker window', !!rec6, JSON.stringify(sessionsLog.readActiveFile(UD, 6)));
  check('through its CLI, on the current code', !!(await waitFor(() => /armed intercept after picker-pick id=6/.test(p.log), 5000)));
  const why = await waitFor(() => p.page.evaluate(() => document.body.innerText.includes('This session is re-established on the new code, so it needs to resume through the CLI')), 5000);
  check('the picker window says why it resumes through the CLI', !!why);
  const bands = await p.page.evaluate(() => window.__bands);
  check('the picker window says a resume is under way before the CLI is launched',
    bands.length >= 2 && /Resuming this session\s*·\s*bringing it back/.test(bands[0]) && /\/resume/.test(bands.at(-1)), JSON.stringify(bands));
  check('the older window left a closed event', sessionsLog.readLog(UD).some(e => e.id === 6 && e.e === 'closed'));
  check('and exited on its own', aPid && !(() => { try { process.kill(aPid, 0); return true; } catch { return false; } })());

  const notice = (w) => w.page.evaluate(() => {
    const el = document.querySelector('.at-notice-standalone');
    return el ? el.textContent : null;
  });
  const cameBack = async (w, picker, what) => {
    const code = await Promise.race([picker.exited, sleep(12_000).then(() => 'timeout')]);
    check(`${what}: the picker closes once the window is back`, code !== 'timeout', String(code));
    check(`${what}: which comes back as it is`, await w.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()));
  };

  // 2. Idle, and some of it not committed.
  const b = await launch(); cleanup.push(b);
  await hiddenSession(b, 9, 'sleep 600', () => { checkout.commit(); checkout.edit(); });
  const q = await launch(); cleanup.push(q);
  await sleep(6000);
  await pick(q, 9);
  await cameBack(b, q, 'not all committed');
  const both = await waitFor(() => notice(b), 5000);
  check('it says that a restart loads both', /code changed/.test(both) && /not committed yet/.test(both), JSON.stringify(both));
  checkout.commit(); // clean again

  // 3. Working.
  const c = await launch(); cleanup.push(c);
  await hiddenSession(c, 8, '(for i in $(seq 14); do echo work $i; sleep 1; done; sleep 600)', checkout.commit);
  const r = await launch(); cleanup.push(r);
  await pick(r, 8);
  await cameBack(c, r, 'working');
  check('nothing is said while it works', !(await notice(c)));
  const told = await waitFor(() => notice(c), 25_000);
  check('and it is told once the agent is idle', /code changed/.test(told) && !/not committed/.test(told), JSON.stringify(told));

  // 4. Claude, idle with a command in the background.
  const d = await launch(); cleanup.push(d);
  await hiddenSession(d, 10, claude.command, checkout.commit);
  check('Claude runs', claude.running());
  const s = await launch(); cleanup.push(s);
  await sleep(6000);
  await pick(s, 10);
  await cameBack(d, s, 'a command in the background');
  const offered = await waitFor(() => notice(d), 5000);
  check('and it is told of the code', /code changed/.test(offered), JSON.stringify(offered));
} finally {
  checkout.remove();
  claude.remove();
  if (failures.length) for (const w of cleanup) console.log('--- log\n' + w.log.split('\n').filter(l => /resume|auto-hide|picker/.test(l)).join('\n'));
  for (const w of cleanup) { try { await w.app.close(); } catch {} }
}

console.log(`\nunhide-older-code: ${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
