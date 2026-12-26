// End-to-end test: a hidden session past the live cap that has a command running
// in the background stays, and closes once that has ended (docs/dev/auto-hide.md,
// Cost). Launches the REAL app against an isolated userData dir, with a Claude Code
// of the test's own (stand-in-claude.mjs).
//
// Run: node test/e2e/live-cap-underway.mjs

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
const { MAX_LIVE } = require(path.join(CHECKOUT_DIR, 'src', 'window-cap.js'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what, fn, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const got = await fn(); if (got) return got; }
  throw new Error(`timed out: ${what}`);
};

// realpath: Electron reports userData resolved through /var -> /private/var.
const UD = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-live-cap-e2e-')));
const claude = standInClaude('shell');
sessionsLog.appendEvent(UD, { e: 'started', id: 1, hue: 30, token: 'tok1' });
sessionsLog.appendEvent(UD, { e: 'cli', id: 1, cli: 'true' });
sessionsLog.appendEvent(UD, { e: 'prompt', id: 1, prompt: 'watch the build' });
sessionsLog.appendEvent(UD, { e: 'cwd', id: 1, cwd: UD });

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
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type(`${claude.command}\n`);
  await until('Claude runs', claude.running);

  // The others are this process's, and in view, so session 1 is the one to close.
  const others = { pid: process.pid, bootTime: sessionsLog.currentBootTime(), guiSession: guiSession.currentGuiSession(), lastWorkingAt: 0 };
  for (let i = 0; i < MAX_LIVE; i += 1) {
    sessionsLog.writeActiveFile(UD, 20 + i, { ...others, touchedClock: 0, touchedAt: 0, hiddenAt: null });
  }
  await sleep(5500); // past the output that reads as working
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
  const mine = () => sessionsLog.readActiveFile(UD, 1) || {};
  await until('it hides', () => mine().hiddenAt);
  await sleep(4500); // some checks later
  assert.equal(await Promise.race([exited, sleep(10)]), undefined, 'it stays while the command runs');

  claude.is('idle');
  assert.ok(await Promise.race([exited, sleep(10_000)]), 'it closes once the command has ended');
  assert.match(log.text, /closing hidden session 1: more than 8 sessions are live/);
  assert.ok(sessionsLog.readLog(UD).some((event) => event.id === 1 && event.e === 'closed' && event.by === 'cap'), 'closed by the cap');
  console.log('PASS live cap, work under way');
} finally {
  await app.close().catch(() => {});
  claude.remove();
  fs.rmSync(UD, { recursive: true, force: true, maxRetries: 5 });
}
