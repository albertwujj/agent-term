// Someone without Chrome: a link goes to the default browser at once, a notice
// says what Chrome would add, with the page on it, and nothing is set up for a
// Chrome. Followed, it is told again in the next window; closed, it is not. And with one,
// a window that cannot write what Chrome loads is there for the panel anyway.
//
// Run after npm run build: node test/e2e/chrome-panel-none.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { launchElectron, followMainLog, CHECKOUT_DIR } from './electron.mjs';
import { helpPageShown } from './help-page.mjs';

const require = createRequire(import.meta.url);
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-none-')));
const home = path.join(tmp, 'home'); // which has none
const userData = path.join(tmp, 'app');
fs.mkdirSync(home);
const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), LOCALAPPDATA: home, AGENT_TERM_CHROME_PANEL: '1' };
delete env.AGENT_TERM_CHROME_HOSTS_DIR;

let app;
async function openWindow() {
  app = await launchElectron({
    executablePath: require('electron'), args: ['--no-sandbox', `--user-data-dir=${userData}`, CHECKOUT_DIR], env, timeout: 45_000,
  });
  const page = await app.firstWindow();
  await page.waitForSelector('.xterm-helper-textarea', { state: 'attached', timeout: 30_000 });
  await app.evaluate(({ shell }) => {
    globalThis.handed = [];
    shell.openExternal = (link) => { globalThis.handed.push(link); return Promise.resolve(); };
  });
  await page.waitForSelector('.at-picker-overlay');
  await page.keyboard.press('Escape'); // the session picker
  await page.waitForSelector('.at-picker-overlay', { state: 'detached' });
  return page;
}
try {
  const link = 'https://example.com/c/build/+/12345';
  const first = await openWindow();
  await first.evaluate((url) => window.pty.openURL(url), link);
  await first.locator('.nav-feedback-setup a').click();
  for (const by = Date.now() + 15_000; !(await helpPageShown(first, 'chromePanel'));) {
    assert.ok(Date.now() < by, 'the page did not open');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(await first.locator('.nav-feedback-setup').count(), 0);
  assert.deepEqual(await app.evaluate(() => globalThis.handed), [link], 'the page is not the browser\'s');
  await app.close();

  const page = await openWindow();
  await page.evaluate((url) => window.pty.openURL(url), link);
  assert.deepEqual(await app.evaluate(() => globalThis.handed), [link]);
  const notice = page.locator('.nav-feedback-setup[data-kind="panel"]');
  await notice.waitFor({ timeout: 5000 });
  assert.match(await notice.textContent(), /With Google Chrome installed/);
  if (process.env.AGENT_TERM_SHOTS) await page.screenshot({ path: path.join(process.env.AGENT_TERM_SHOTS, 'panel-none.png') });
  await notice.locator('button').click();
  await page.evaluate((url) => window.pty.openURL(url), link);
  await page.waitForTimeout(500);
  assert.equal(await notice.count(), 0);
  assert.deepEqual(fs.readdirSync(path.join(userData, 'chrome-panel')), ['chrome-offer-closed'], 'no extension and no helper');
  assert.equal(fs.existsSync(path.join(home, 'Library', 'Application Support', 'Google')), false);
  await app.close();

  const panelDir = path.join(tmp, 'b', 'chrome-panel'); // short: a socket's path has a limit
  fs.mkdirSync(path.join(panelDir, 'host.js', 'in-the-way'), { recursive: true });
  app = await launchElectron({
    executablePath: require('electron'), args: ['--no-sandbox', `--user-data-dir=${path.dirname(panelDir)}`, CHECKOUT_DIR],
    env: { ...env, AGENT_TERM_CHROME_HOSTS_DIR: path.join(tmp, 'hosts') }, timeout: 45_000,
  });
  const log = await followMainLog(app);
  for (let tries = 0; tries < 100 && !/\[panel\] ready/.test(log.text); tries += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.match(log.text, /could not write what Chrome loads/);
  assert.match(log.text, /\[panel\] ready/);
  assert.deepEqual(fs.readdirSync(path.join(panelDir, 'windows')).filter((name) => name.endsWith('.json')).length, 1, 'the panel can list it');
  assert.deepEqual(fs.readdirSync(panelDir).filter((name) => name.endsWith('.tmp')), []);
  console.log('PASS chrome panel none: a link opens, and Chrome is mentioned once; a window that could not write is listed');
} finally {
  if (app) await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
