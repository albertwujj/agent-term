// End-to-end test: when a hidden session closes without the user's word
// (docs/dev/auto-hide.md, Cost). Launches the REAL app against isolated userData
// dirs, each with a Claude Code of the test's own that has a command running in the
// background (stand-in-claude.mjs).
//
//   - past the live cap, it stays while that command runs, and closes once it ended
//   - unused for long on the input clock, it closes, command or not; and one closed
//     so says why when it is resumed
//
// Run: node test/e2e/hidden-closes.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { CHECKOUT_DIR, followMainLog, launchElectron } from './electron.mjs';
import { standInClaude } from './stand-in-claude.mjs';

const require = createRequire(import.meta.url);
const sessionsLog = require(path.join(CHECKOUT_DIR, 'src', 'sessions-log.js'));
const guiSession = require(path.join(CHECKOUT_DIR, 'src', 'gui-session.js'));
const { MAX_LIVE, CLOSE_AFTER_MINUTES } = require(path.join(CHECKOUT_DIR, 'src', 'window-cap.js'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what, fn, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const got = await fn(); if (got) return got; }
  throw new Error(`timed out: ${what}`);
};

// Windows of this process's, in view: with one, hiding session 1 opens no fresh
// window, which would outlive the test.
function openOthers(UD, count) {
  const record = { pid: process.pid, bootTime: sessionsLog.currentBootTime(), guiSession: guiSession.currentGuiSession(), lastWorkingAt: 0, touchedClock: 0, touchedAt: 0, hiddenAt: null };
  for (let i = 0; i < count; i += 1) sessionsLog.writeActiveFile(UD, 20 + i, record);
}

// Session 1 resumes in a window of its own and runs Claude; `then` hides it and sees
// how it ends.
async function withSession(name, closedBy, then) {
  // realpath: Electron reports userData resolved through /var -> /private/var.
  const UD = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `agent-term-hidden-${name}-e2e-`)));
  const claude = standInClaude('shell');
  sessionsLog.appendEvent(UD, { e: 'started', id: 1, hue: 30, token: 'tok1' });
  sessionsLog.appendEvent(UD, { e: 'cli', id: 1, cli: 'true' });
  sessionsLog.appendEvent(UD, { e: 'prompt', id: 1, prompt: 'watch the build' });
  sessionsLog.appendEvent(UD, { e: 'cwd', id: 1, cwd: UD });
  sessionsLog.appendEvent(UD, { e: 'closed', id: 1, by: closedBy });
  const app = await launchElectron({
    executablePath: require('electron'),
    args: ['--no-sandbox', `--user-data-dir=${UD}`, CHECKOUT_DIR],
    env: { ...process.env, ...claude.env, AGENT_TERM_HEALTH_CHECK_MS: '1000' },
    timeout: 45_000,
  });
  try {
    const log = await followMainLog(app);
    const exited = new Promise((resolve) => app.process().once('exit', () => resolve(true)));
    const page = await app.firstWindow();
    await page.waitForSelector('.at-picker-input', { timeout: 30_000 });
    await app.evaluate(({ BrowserWindow, ipcMain }) => {
      ipcMain.emit('front-act', { sender: BrowserWindow.getAllWindows()[0].webContents }, 'pickerPick', 1);
    });
    await sleep(1500);
    const said = await page.evaluate(() => document.body.innerText);
    if (process.env.AGENT_TERM_SHOTS) await page.screenshot({ path: path.join(process.env.AGENT_TERM_SHOTS, `closed-${closedBy}.png`) });
    await page.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type(`${claude.command}\n`);
    await until('Claude runs', claude.running);
    const hide = async () => {
      await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
      await until('it hides', () => (sessionsLog.readActiveFile(UD, 1) || {}).hiddenAt);
    };
    const closes = (ms) => Promise.race([exited, sleep(ms).then(() => false)]);
    await then({ UD, claude, said, hide, closes });
    assert.doesNotMatch(log.text, /opening a fresh one/, 'no window is left behind');
    assert.ok(sessionsLog.readLog(UD).some((event) => event.id === 1 && event.e === 'closed' && event.by === name), `closed as ${name}`);
    return log.text;
  } finally {
    await app.close().catch(() => {});
    claude.remove();
    fs.rmSync(UD, { recursive: true, force: true, maxRetries: 5 });
  }
}

const pastTheCap = () => withSession('cap', 'unused', async ({ UD, claude, said, hide, closes }) => {
  assert.match(said, /closed this session after it was hidden and unused for a long time/);
  openOthers(UD, MAX_LIVE); // so session 1 is the one to close
  await sleep(5500); // past the output that reads as working
  await hide();
  assert.equal(await closes(4500), false, 'it stays while the command runs');
  claude.is('idle');
  assert.ok(await closes(10_000), 'it closes once the command has ended');
});

const unused = () => withSession('unused', 'cap', async ({ UD, said, hide, closes }) => {
  assert.match(said, /closed this session while it was hidden, to keep at most 8 running/);
  const file = path.join(UD, 'input-clock.json');
  const setClock = (minutes) => fs.writeFileSync(file, JSON.stringify({ minutes, minute: Math.floor(Date.now() / 60_000) }));
  // Untouched for longer than the limit while in view, which does not count.
  const hidAt = 10 * CLOSE_AFTER_MINUTES;
  setClock(hidAt);
  openOthers(UD, 1);
  await hide();
  setClock(hidAt + CLOSE_AFTER_MINUTES - 1);
  assert.equal(await closes(3500), false, 'it stays up to the limit, counted from when it hid');
  setClock(hidAt + CLOSE_AFTER_MINUTES);
  assert.ok(await closes(10_000), 'it closes at the limit, its command running or not');
});

const [cap, forgotten] = await Promise.all([pastTheCap(), unused()]);
assert.match(cap, /closing hidden session 1: more than 8 sessions are live/);
assert.ok(forgotten.includes(`closing hidden session 1: unused for ${CLOSE_AFTER_MINUTES} minutes of the input clock`));
console.log('PASS hidden sessions close past the live cap and once long unused');
