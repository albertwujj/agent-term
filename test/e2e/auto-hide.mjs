// End-to-end test for auto-hide (docs/dev/auto-hide.md) against an isolated
// userData dir. Launches the REAL app; the other "windows" are active records
// held by this node process, so they read as live without being windows.
//
//   1. opening a window asks stale windows to hide, and only those: a working
//      one and a recently used one are left alone
//   2. a stale window asked to hide leaves the screen (and, on macOS, the Dock)
//   3. a picker's 'show' brings it back in front with its timer restarted, and
//      on macOS with a Dock tile even though `npm ci` removed its bundle link
//   4. a turn its agent finishes while hidden leaves it hidden, its timer
//      as it was
//   5. past MAX_LIVE live sessions, a hidden window whose timer is among the
//      oldest closes itself and is recorded as closed
//   6. a fresh window whose picker brings a live session forward closes once
//      that session's window is back, and stays if it never answers
//   7. closing a session's window hides it, even while its agent works; a
//      window with no session closes, and closing the last visible window
//      opens a fresh one
//   8. Cmd/Ctrl+Shift+N pressed in a picker brings back the hidden session
//      used most recently in its place; with none hidden, the picker stays
//   9. a session the cap closed resumes from the picker through the CLI,
//      with a banner saying why
//  10. closing a session's window with its shell back at the prompt (the CLI
//      exited) ends the session
//
// The input clock is advanced by rewriting its file; the working grace is
// shortened through AGENT_TERM_WORKING_GRACE_MS. The cap check runs on the
// once-a-minute health timer, so the last step waits up to ~70s.
// Run: node test/e2e/auto-hide.mjs

import { followMainLog, launchElectron } from './electron.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import url from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const sessionsLog = require(path.join(APP_DIR, 'src', 'sessions-log.js'));
const guiSession = require(path.join(APP_DIR, 'src', 'gui-session.js'));
const { MAX_LIVE } = require(path.join(APP_DIR, 'src', 'window-cap.js'));
const { ensureNamedBundleLink, namedBundleExecPath, namedBundlePath } = require(path.join(APP_DIR, 'src', 'electron-app-name.js'));
const ELECTRON_BIN = process.platform === 'darwin'
  ? path.join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  : path.join(APP_DIR, 'node_modules/electron/dist/electron');
// macOS launches through the AgentTerm.app link, which every window of a checkout
// shares. A clone of the bundle gives this run a link of its own to delete.
const BUNDLE_CLONE = process.platform === 'darwin'
  ? fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-bundle-e2e-')))
  : null;
if (BUNDLE_CLONE) {
  fs.mkdirSync(path.join(BUNDLE_CLONE, 'dist'));
  execFileSync('cp', ['-cR', path.resolve(ELECTRON_BIN, '../../..'), path.join(BUNDLE_CLONE, 'dist')]);
  ensureNamedBundleLink({ fs, electronDir: BUNDLE_CLONE });
}
const BUNDLE_LINK = BUNDLE_CLONE && namedBundlePath(BUNDLE_CLONE);
// The real tiles named AgentTerm, or null when System Events may not read the Dock
// (the terminal needs Accessibility). app.dock.isVisible() is the process's own
// state, true even for a process the Dock has no tile for.
const dockTiles = () => {
  try {
    return execFileSync('osascript', ['-e', 'tell application "System Events" to tell process "Dock" to get name of every UI element of list 1'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split(', ').filter(n => n.trim() === 'AgentTerm').length;
  } catch { return null; }
};
// realpath: Electron reports userData resolved through /var -> /private/var.
const UD = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-auto-hide-e2e-')));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const waitForTiles = async (want) => {
  let n = dockTiles();
  for (const t0 = Date.now(); n !== want && Date.now() - t0 < 5000; n = dockTiles()) await sleep(200);
  return n;
};
let passed = 0; const failures = [];
const check = (name, cond, extra = '') => { if (cond) { passed++; console.log(`  ✓ ${name}`); } else { failures.push(name); console.log(`  ✗ ${name} ${extra}`); } };

const CLOCK_FILE = path.join(UD, 'input-clock.json');
const readClock = () => JSON.parse(fs.readFileSync(CLOCK_FILE, 'utf8')).minutes;
// Move the input clock far past every timer, as hours of work elsewhere would.
const advanceClock = (by = 1000) => {
  const minutes = readClock() + by;
  fs.writeFileSync(CLOCK_FILE, JSON.stringify({ minutes, minute: Math.floor(Date.now() / 60_000) }));
  return minutes;
};
const control = (id, action) => {
  fs.mkdirSync(path.join(UD, 'cap-control'), { recursive: true });
  fs.writeFileSync(path.join(UD, 'cap-control', `${id}.json`), JSON.stringify({ action, t: Date.now() }));
};
const readControl = (id) => { try { return JSON.parse(fs.readFileSync(path.join(UD, 'cap-control', `${id}.json`), 'utf8')); } catch { return null; } };
const heldHere = (fields) => ({ pid: process.pid, bootTime: sessionsLog.currentBootTime(), guiSession: guiSession.currentGuiSession(), ...fields });

fs.writeFileSync(CLOCK_FILE, JSON.stringify({ minutes: 500, minute: 0 }));
for (const [id, prompt] of [[5, 'stale one'], [6, 'resumable one'], [7, 'working one'], [8, 'fresh one']]) {
  sessionsLog.appendEvent(UD, { e: 'started', id, hue: id * 30, token: 'tok' + id });
  sessionsLog.appendEvent(UD, { e: 'cli', id, cli: 'true' });
  sessionsLog.appendEvent(UD, { e: 'prompt', id, prompt });
  sessionsLog.appendEvent(UD, { e: 'cwd', id, cwd: UD });
}
sessionsLog.writeActiveFile(UD, 5, heldHere({ token: 'tok5', touchedClock: 100, touchedAt: Date.now(), lastWorkingAt: 0, hiddenAt: null }));
sessionsLog.writeActiveFile(UD, 7, heldHere({ token: 'tok7', touchedClock: 100, touchedAt: Date.now(), lastWorkingAt: Date.now() + 3600e3, hiddenAt: null }));
sessionsLog.writeActiveFile(UD, 8, heldHere({ token: 'tok8', touchedClock: 500, touchedAt: Date.now(), lastWorkingAt: 0, hiddenAt: null }));

// The app a person works in while this window hides and comes back. On macOS
// focus follows the active app: blur() leaves AgentTerm active, and once its
// window hides, macOS alone picks what comes to the front, so whether a
// return took focus would depend on the desktop. Elsewhere blur() hands focus
// to the window manager, as a click on another window does, and so it does in a
// window nobody sees (unseen.cjs).
const foreground = process.platform === 'darwin' && process.env.AGENT_TERM_E2E_WINDOW ? await launchElectron({
  executablePath: ELECTRON_BIN,
  args: ['--no-sandbox', `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-foreground-e2e-'))}`,
    path.join(APP_DIR, 'test/fixtures/foreground-app.js')],
  timeout: 45_000,
}) : null;
if (foreground) await foreground.firstWindow();
const foregroundFocused = () => foreground.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused());

const app = await launchElectron({
  executablePath: BUNDLE_CLONE ? namedBundleExecPath(BUNDLE_CLONE) : ELECTRON_BIN,
  args: ['--no-sandbox', `--user-data-dir=${UD}`, APP_DIR],
  env: { ...process.env, AGENT_TERM_WORKING_GRACE_MS: '2000' },
  timeout: 45_000,
});
const mainLog = await followMainLog(app);
const proc = app.process();
const exited = new Promise(r => proc.once('exit', (code) => r(code)));
async function waitForLog(re, timeoutMs, from = 0) {
  const t0 = Date.now();
  for (;;) {
    const m = mainLog.text.slice(from).match(re);
    if (m) return m;
    if (Date.now() - t0 > timeoutMs) return null;
    await sleep(200);
  }
}
const windowState = () => app.evaluate(({ app, BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows()[0];
  return { visible: w.isVisible(), focused: w.isFocused(), dock: app.dock ? app.dock.isVisible() : null };
});
async function focusElsewhere() {
  if (!foreground) return app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].blur(); });
  await foreground.evaluate(({ app, BrowserWindow }) => {
    app.focus({ steal: true });
    BrowserWindow.getAllWindows()[0].focus();
  });
  for (const t0 = Date.now(); Date.now() - t0 < 5000; await sleep(100)) {
    if (await foregroundFocused() && !(await windowState()).focused) return;
  }
  throw new Error('the foreground app never took focus');
}

try {
  const page = await app.firstWindow();
  await page.waitForSelector('.xterm-helper-textarea', { timeout: 30_000 });
  const ud = await app.evaluate(({ app }) => app.getPath('userData'));
  check('userData is the isolated dir', ud === UD, ud);

  // 1. The opening asks the stale window, and only it.
  check('opening asks the stale window to hide', !!(await waitForLog(/asked stale sessions to hide: 5\b/, 10_000)));
  check('stale window got a hide message', (readControl(5) || {}).action === 'hide');
  check('working window left alone', readControl(7) === null);
  check('recently used window left alone', readControl(8) === null);

  // This window becomes session 6.
  await app.evaluate(({ BrowserWindow, ipcMain }) => { ipcMain.emit('front-act', { sender: BrowserWindow.getAllWindows()[0].webContents }, 'pickerPick', 6); });
  await sleep(2000);
  let rec6 = sessionsLog.readActiveFile(UD, 6);
  check('the session record carries its timer', rec6 && typeof rec6.touchedClock === 'number', JSON.stringify(rec6));

  // 2. Stale, idle, unfocused: it hides when asked.
  const hideNow = async () => {
    advanceClock();
    await focusElsewhere();
    const from = mainLog.text.length;
    control(6, 'hide');
    return waitForLog(/hiding session 6|staying: [a-z ]+/, 5000, from);
  };
  await sleep(7000);                     // past the 5s idle and the 2s grace since the shell's last output
  const tilesUp = BUNDLE_CLONE && foreground ? dockTiles() : null; // a window nobody sees has none
  if (BUNDLE_CLONE && foreground && tilesUp === null) console.log('  - Dock tile checks skipped: System Events cannot read the Dock (grant this terminal Accessibility)');
  let hid = await hideNow();
  check('stale window hides when asked', hid && /hiding/.test(hid[0]), hid && hid[0]);
  await sleep(500);
  let state = await windowState();
  check('hidden window is off screen', state.visible === false, JSON.stringify(state));
  if (process.platform === 'darwin') check('hidden window is off the Dock', state.dock === false, JSON.stringify(state));
  if (tilesUp !== null) check('its Dock tile is gone', await waitForTiles(tilesUp - 1) === tilesUp - 1);
  rec6 = sessionsLog.readActiveFile(UD, 6);
  check('registry marks it hidden', rec6 && rec6.hiddenAt, JSON.stringify(rec6));

  // 3. Brought forward from a picker, after `npm ci` removed the bundle link.
  if (BUNDLE_LINK) fs.unlinkSync(BUNDLE_LINK);
  control(6, 'show');
  await sleep(1500);
  state = await windowState();
  rec6 = sessionsLog.readActiveFile(UD, 6);
  check('shown window is on screen', state.visible === true, JSON.stringify(state));
  if (process.platform === 'darwin') check('shown window is back on the Dock', state.dock === true, JSON.stringify(state));
  if (BUNDLE_LINK) check('the return makes the deleted bundle link again', fs.existsSync(BUNDLE_LINK));
  if (tilesUp !== null) check('and the window has a Dock tile again', await waitForTiles(tilesUp) === tilesUp);
  check('registry marks it visible', rec6 && !rec6.hiddenAt, JSON.stringify(rec6));
  check('bringing it forward restarted its timer', rec6 && rec6.touchedClock === readClock(), `${rec6 && rec6.touchedClock} vs ${readClock()}`);
  check('bringing it forward focused it', state.focused === true, JSON.stringify(state));
  {
    advanceClock();
    const from = mainLog.text.length;
    control(6, 'hide');
    const m = await waitForLog(/hiding session 6|staying: [a-z ]+/, 5000, from);
    check('the focused window stays when asked to hide', m && m[0] === 'staying: focused', m && m[0]);
  }

  // 4. A turn that ends while hidden leaves it hidden, timer and all. The
  //    command stays quiet long enough to hide, then works ~20s untitled
  //    (past TURN_MIN_MS) and stops.
  await page.evaluate(() => { const ta = document.querySelector('.xterm-helper-textarea'); if (ta) ta.focus(); });
  await page.keyboard.type('sleep 9; for i in $(seq 20); do echo tick $i; sleep 1; done');
  await page.keyboard.press('Enter');
  await sleep(6500);
  hid = await hideNow();
  check('hides before the turn starts', hid && /hiding/.test(hid[0]), hid && hid[0]);
  const hiddenTimer = sessionsLog.readActiveFile(UD, 6).touchedClock;
  advanceClock(100); // less than closes a hidden session (hidden-closes.mjs)
  {
    const from = mainLog.text.length;
    const ended = await waitForLog(/turn ended while hidden; session 6 stays hidden/, 45_000, from);
    check('a finished turn leaves the hidden window hidden', !!ended);
  }
  // The timer is read from the record, so wait for a heartbeat written after
  // the turn ended.
  {
    const endedAt = Date.now();
    const file = path.join(UD, 'active', '6.json');
    while (fs.statSync(file).mtimeMs <= endedAt && Date.now() - endedAt < 40_000) await sleep(500);
  }
  state = await windowState();
  rec6 = sessionsLog.readActiveFile(UD, 6);
  check('it is still off screen', state.visible === false, JSON.stringify(state));
  if (process.platform === 'darwin') check('it is still off the Dock', state.dock === false, JSON.stringify(state));
  check('registry still marks it hidden', rec6 && rec6.hiddenAt, JSON.stringify(rec6));
  check('the turn left its timer as it was', rec6 && rec6.touchedClock === hiddenTimer, `${rec6 && rec6.touchedClock} vs ${hiddenTimer}`);
  control(6, 'show');
  await sleep(1500);
  state = await windowState();
  check('the picker brings it back', state.visible === true, JSON.stringify(state));
  check('a window on the current code comes back without the new-code notice',
    !(await page.evaluate(() => document.body.innerText.includes('code changed since this window started'))));

  // A working window stays, however stale.
  await page.evaluate(() => { const ta = document.querySelector('.xterm-helper-textarea'); if (ta) ta.focus(); });
  // In a subshell, one foreground job holds the terminal for the whole loop,
  // so the close in 7a cannot land between two sleeps with the shell at its
  // prompt.
  await page.keyboard.type('(for i in $(seq 6); do echo work $i; sleep 1; done)');
  await page.keyboard.press('Enter');
  await sleep(3000);
  hid = await hideNow();
  check('a working window stays when asked to hide', hid && hid[0] === 'staying: working', hid && hid[0]);

  // 7a. Closing it hides it all the same. Sessions 7 and 8 read as visible,
  //     so no fresh window opens.
  {
    const from = mainLog.text.length;
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
    await sleep(800);
    state = await windowState();
    rec6 = sessionsLog.readActiveFile(UD, 6);
    check('closing a session window hides it', /window closed; hiding session 6/.test(mainLog.text.slice(from)));
    check('the closed window is off screen, its session alive', state.visible === false && rec6 && rec6.hiddenAt, JSON.stringify(state));
    check('with other windows visible, no fresh window opens', !/no visible window left/.test(mainLog.text.slice(from)));
    control(6, 'show');
    await sleep(1500);
    state = await windowState();
    check('the picker brings the closed session back', state.visible === true, JSON.stringify(state));
  }

  // 5. The live cap. Session 6 hides again; the fake session 5 is hidden with
  //    an older timer. Two sessions over the cap: 5 and 6 are the victims,
  //    and 6 closes itself at its next health check.
  await sleep(10000);
  hid = await hideNow();
  check('hides again', hid && /hiding/.test(hid[0]), hid && hid[0]);
  sessionsLog.writeActiveFile(UD, 5, heldHere({ token: 'tok5', touchedClock: 1, touchedAt: 1, lastWorkingAt: 0, hiddenAt: Date.now() }));
  const live = 4;                        // 5, 6, 7, 8
  for (let i = 0; i < MAX_LIVE + 2 - live; i++) {
    sessionsLog.writeActiveFile(UD, 20 + i, heldHere({ touchedClock: 0, touchedAt: 0, lastWorkingAt: 0, hiddenAt: null }));
  }
  const code = await Promise.race([exited, sleep(75_000).then(() => 'timeout')]);
  check('a hidden session past the cap closes itself', code !== 'timeout', String(code));
  check('the log says why', /closing hidden session 6: more than 8 sessions are live/.test(mainLog.text));
  const ended = sessionsLog.readLog(UD).filter(e => e.id === 6).map(e => e.e);
  check('it is recorded as closed', ended.includes('closed'), JSON.stringify(ended));
  check('by the cap', sessionsLog.readLog(UD).some(e => e.id === 6 && e.e === 'closed' && e.by === 'cap'));
  // The picker orders an ended session by the timer its window ended with.
  const capClose = sessionsLog.readLog(UD).find(e => e.id === 6 && e.e === 'closed' && e.by === 'cap');
  check('with the timer it ended on', capClose && Number.isFinite(capClose.touchedAt) && capClose.touchedAt > 0, JSON.stringify(capClose));
} finally {
  try { await app.close(); } catch {}
  if (foreground) try { await foreground.close(); } catch {}
}

// 6. A picker window hands over to the session it found, then closes. The fake
//    session 7's record is not hidden, so it is back once it takes the message,
//    which this test does in its place.
{
  const b = await launchElectron({
    executablePath: ELECTRON_BIN,
    args: ['--no-sandbox', `--user-data-dir=${UD}`, APP_DIR],
    timeout: 45_000,
  });
  const bLog = await followMainLog(b);
  const bExited = new Promise(r => b.process().once('exit', (code) => r(code)));
  try {
    const page = await b.firstWindow();
    await page.waitForSelector('.xterm-helper-textarea', { timeout: 30_000 });
    const control7 = path.join(UD, 'cap-control', '7.json');
    try { fs.unlinkSync(control7); } catch {}
    await page.waitForSelector('.at-picker-row[data-id="7"]', { timeout: 30_000 });
    check('a session with an open window reads as active', await page.locator('.at-picker-row[data-id="7"] .at-picker-active-badge').count() === 1);
    await page.click('.at-picker-row[data-id="7"]');
    for (const t0 = Date.now(); !readControl(7) && Date.now() - t0 < 5000;) await sleep(100);
    check('the found session is asked to show', (readControl(7) || {}).action === 'show');
    const early = await Promise.race([bExited, sleep(1000).then(() => 'waiting')]);
    check('the picker window waits for it to take the message', early === 'waiting', String(early));
    fs.unlinkSync(control7);
    const code = await Promise.race([bExited, sleep(10_000).then(() => 'timeout')]);
    check('the picker window closes once it is back', code !== 'timeout', String(code));
    check('the log says so', /session 7 is back; closing the picker window/.test(bLog.text));
  } finally {
    try { await b.close(); } catch {}
  }

  const c = await launchElectron({
    executablePath: ELECTRON_BIN,
    args: ['--no-sandbox', `--user-data-dir=${UD}`, APP_DIR],
    timeout: 45_000,
  });
  const cLog = await followMainLog(c);
  const cExited = new Promise(r => c.process().once('exit', (code) => r(code)));
  try {
    const page = await c.firstWindow();
    await page.click('.at-picker-row[data-id="7"]', { timeout: 30_000 });
    const stayed = await Promise.race([cExited, sleep(9000).then(() => 'running')]); // past HANDOFF_CONFIRM_MS
    check('a session that never answers leaves the picker window open', stayed === 'running', String(stayed));
    check('the log says that too', /session 7 did not come back; keeping this window/.test(cLog.text));
  } finally {
    try { await c.close(); } catch {}
    try { fs.unlinkSync(path.join(UD, 'cap-control', '7.json')); } catch {}
  }
}

// 7b. A window with no session closes for real, and with every other session
//     hidden it is replaced by a fresh window.
{
  for (const id of sessionsLog.listActiveIds(UD)) {
    const rec = sessionsLog.readActiveFile(UD, id);
    if (rec && rec.pid === process.pid) sessionsLog.writeActiveFile(UD, id, { ...rec, hiddenAt: Date.now() });
  }
  const c = await launchElectron({
    executablePath: ELECTRON_BIN,
    args: ['--no-sandbox', `--user-data-dir=${UD}`, APP_DIR],
    timeout: 45_000,
  });
  const cLog = await followMainLog(c);
  const cExited = new Promise(r => c.process().once('exit', (code) => r(code)));
  try {
    const page = await c.firstWindow();
    await page.waitForSelector('.xterm-helper-textarea', { timeout: 30_000 });
    await c.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); }).catch(() => {});
    const code = await Promise.race([cExited, sleep(10_000).then(() => 'timeout')]);
    check('a window with no session closes for real', code !== 'timeout', String(code));
    check('the last visible window is replaced by a fresh one', /no visible window left; opening a fresh one/.test(cLog.text), cLog.text.slice(-400));
    const spawned = cLog.text.match(/\[new-instance\] spawned pid (\d+)/);
    check('the fresh window was spawned', !!spawned);
    if (spawned) { try { process.kill(Number(spawned[1]), 'SIGTERM'); } catch {} }
  } finally {
    try { await c.close(); } catch {}
  }
}

// 8. The second Cmd/Ctrl+Shift+N, pressed with the picker in front.
const pressNewWindowKey = (a) => a.evaluate(({ BrowserWindow }) => {
  const mac = process.platform === 'darwin';
  BrowserWindow.getAllWindows()[0].webContents.emit('before-input-event', { preventDefault() {} },
    { type: 'keyDown', key: 'N', shift: true, meta: mac, control: !mac, alt: false });
});
const launchPicker = async () => {
  const a = await launchElectron({
    executablePath: ELECTRON_BIN,
    args: ['--no-sandbox', `--user-data-dir=${UD}`, APP_DIR],
    timeout: 45_000,
  });
  const mainLog = await followMainLog(a);
  const out = { app: a, get log() { return mainLog.text; } };
  out.exited = new Promise(r => a.process().once('exit', (code) => r(code)));
  out.page = await a.firstWindow();
  await out.page.waitForSelector('.at-picker-input', { timeout: 30_000 });
  return out;
};
{
  // Every fake session is hidden since 7b; 30 is the one used most recently.
  sessionsLog.writeActiveFile(UD, 30, heldHere({ touchedClock: 900_000, touchedAt: Date.now(), lastWorkingAt: 0, hiddenAt: Date.now() }));
  try { fs.unlinkSync(path.join(UD, 'cap-control', '30.json')); } catch {}
  const d = await launchPicker();
  try {
    await pressNewWindowKey(d.app);
    await sleep(500);
    check('the second press asks the most recent hidden session to show', (readControl(30) || {}).action === 'show', JSON.stringify(readControl(30)));
    check('the picker says which one it brings back', /bringing back session 30, the hidden one used most recently/.test(d.log));
    const rec30 = sessionsLog.readActiveFile(UD, 30);
    fs.unlinkSync(path.join(UD, 'cap-control', '30.json'));
    sessionsLog.writeActiveFile(UD, 30, { ...rec30, hiddenAt: null });   // its window took the message and is back
    const code = await Promise.race([d.exited, sleep(10_000).then(() => 'timeout')]);
    check('the picker closes once that session is back', code !== 'timeout', String(code));
  } finally {
    try { await d.app.close(); } catch {}
  }

  for (const id of sessionsLog.listActiveIds(UD)) {
    const rec = sessionsLog.readActiveFile(UD, id);
    if (rec && rec.pid === process.pid) sessionsLog.writeActiveFile(UD, id, { ...rec, hiddenAt: null });
  }
  const e = await launchPicker();
  try {
    await pressNewWindowKey(e.app);
    await e.page.waitForFunction(() => document.body.innerText.includes('No hidden sessions'), null, { timeout: 5000 }).catch(() => {});
    check('with nothing hidden, the picker says so', await e.page.evaluate(() => document.body.innerText.includes('No hidden sessions')));
    const still = await Promise.race([e.exited, sleep(1500).then(() => 'running')]);
    check('and stays', still === 'running', String(still));
  } finally {
    try { await e.app.close(); } catch {}
  }
}

// 9. Session 6 was closed by the cap in step 5. Picked in a fresh picker, it
//    resumes through the CLI, and a banner says why.
{
  const f = await launchPicker();
  try {
    await f.page.click('.at-picker-row[data-id="6"]');
    const shown = await f.page.waitForFunction(
      () => document.body.innerText.includes('AgentTerm closed this session while it was hidden'),
      null, { timeout: 5000 }).then(() => true, () => false);
    check('a session the cap closed says so when it resumes', shown);
    check('and it resumes through the CLI', await f.page.evaluate(() => !!document.querySelector('.at-resume-hint')));

    // 10. The CLI here is `true`, so the shell is back at its prompt at once.
    await sleep(2000);
    const closedBefore = sessionsLog.readLog(UD).filter(e => e.id === 6 && e.e === 'closed').length;
    await f.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); }).catch(() => {});
    const code = await Promise.race([f.exited, sleep(10_000).then(() => 'timeout')]);
    check('closing a window whose CLI exited ends its session', code !== 'timeout', String(code));
    check('the log says why', /window closed with its shell at the prompt; closing session 6/.test(f.log), f.log.slice(-400));
    check('it is not hidden', !/hiding session 6/.test(f.log));
    const closedAfter = sessionsLog.readLog(UD).filter(e => e.id === 6 && e.e === 'closed').length;
    check('it is recorded as closed', closedAfter === closedBefore + 1, `${closedBefore} -> ${closedAfter}`);
    check('its record is released', !sessionsLog.isSessionActive(sessionsLog.readActiveFile(UD, 6)));
  } finally {
    try { await f.app.close(); } catch {}
  }
}

if (BUNDLE_CLONE) fs.rmSync(BUNDLE_CLONE, { recursive: true, force: true });

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log(mainLog.text.split('\n').filter(l => /auto-hide|resume/.test(l)).join('\n'));
  process.exit(1);
}
