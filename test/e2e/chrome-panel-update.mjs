// The extension follows AgentTerm's code: a start of newer code writes the
// extension's folder, and a panel that is open takes it from there. A newer
// page is loaded by itself. A newer manifest or background script is asked for,
// since loading it closes the panel, and by a panel opened after the update too,
// whose code may count on a permission that the extension does not have yet.
//
// No window of the app is needed: the folder is written as a start writes it, and
// the one window that crashes is its panel server in a process of its own.
// Run after npm run build: node test/e2e/chrome-panel-update.mjs

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { haveSession } from './panel-session.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { setUpPanel } = createRequire(import.meta.url)('../../src/panel/setup.js');
const CHROME = process.env.AGENT_TERM_CHROME || {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  linux: '/usr/bin/google-chrome',
}[process.platform];
if (!CHROME || !fs.existsSync(CHROME)) { console.log('SKIP chrome panel update: no Google Chrome here'); process.exit(0); }

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-panel-up-')));
const profile = path.join(tmp, 'chrome');
const code = path.join(tmp, 'code');
fs.cpSync(path.join(repo, 'src/chrome-panel'), path.join(code, 'src/chrome-panel'), { recursive: true });
fs.cpSync(path.join(repo, 'dist/chrome-panel'), path.join(code, 'dist/chrome-panel'), { recursive: true });
const start = () => setUpPanel({
  dir: path.join(tmp, 'panel'), srcDir: path.join(code, 'src'), distDir: path.join(code, 'dist'),
  registerIn: path.join(profile, 'NativeMessagingHosts'),
});

const manifestFile = path.join(code, 'src/chrome-panel/manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
const putManifest = (permissions) => fs.writeFileSync(manifestFile, JSON.stringify({ ...manifest, permissions }));

let context;
let crashing;
try {
  putManifest(['sidePanel', 'nativeMessaging']); // the least there was
  const { extension } = start();
  context = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME, headless: !process.env.AGENT_TERM_E2E_WINDOW, viewport: { width: 380, height: 700 },
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  // On, as it is where the extension was loaded by hand: without it Chrome turns
  // an unpacked extension off when it is loaded again.
  const settings = await context.newPage();
  await settings.goto('chrome://extensions');
  await settings.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: extension });
  const open = async () => {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${id}/panel.html`);
    await page.waitForSelector('text=No AgentTerm window is open.');
    return page;
  };
  const build = (page) => page.evaluate(() => document.querySelector('meta[name="build"]').content);
  const version = (page) => page.evaluate(() => chrome.runtime.getManifest().version_name);

  const openAgain = async () => {
    for (let i = 0; ; i += 1) { // Chrome is loading it again
      try { return await open(); } catch (error) { if (i > 15) throw error; await new Promise((r) => setTimeout(r, 300)); }
    }
  };

  // A panel opened after an update that asks for more.
  putManifest(manifest.permissions);
  start();
  let panel = await context.newPage();
  const wrong = [];
  panel.on('pageerror', (error) => wrong.push(error.message));
  await panel.goto(`chrome-extension://${id}/panel.html`);
  const loadIt = await panel.waitForSelector('button:has-text("Load it")', { timeout: 8000 });
  assert.equal(await panel.evaluate(() => typeof window.agentTermPanel), 'undefined', 'nothing else of it runs');
  assert.deepEqual(wrong, []);
  if (process.env.AGENT_TERM_SHOTS) await panel.screenshot({ path: path.join(process.env.AGENT_TERM_SHOTS, 'panel-update-opened.png') });
  const gone = panel.waitForEvent('close', { timeout: 15_000 });
  await loadIt.click().catch(() => {}); // which closes the panel
  await gone;
  panel = await openAgain();
  assert.ok(await panel.evaluate((permissions) => chrome.permissions.contains({ permissions }), manifest.permissions), 'with all it counts on');

  const first = { build: await build(panel), version: await version(panel) };
  assert.match(first.build, /^[0-9a-f]{10}$/);

  // The same code started again changes nothing in a panel that is open.
  await panel.evaluate(() => { window.same = true; });
  start();
  await panel.waitForTimeout(2500);
  assert.equal(await panel.evaluate(() => window.same), true, 'the same code is not loaded again');

  // Newer code in the page.
  fs.appendFileSync(path.join(code, 'dist/chrome-panel/panel.js'), '\nwindow.newer = true;\n');
  start();
  await panel.waitForFunction(() => window.newer === true, null, { timeout: 8000 });
  assert.notEqual(await build(panel), first.build);
  assert.equal(await version(panel), first.version, 'the extension itself is as it was');

  // A window that has its terminal here crashes, and leaves its file behind.
  crashing = spawn(process.execPath, ['-e', `
    const server = require(${JSON.stringify(path.join(repo, 'src/panel/server.js'))}).createPanelServer({
      dir: ${JSON.stringify(path.join(tmp, 'panel'))},
      describe: () => ({ title: 'crashes', cwd: '/a', cli: 'claude', inSight: true }), onInput() {}, onReturn() {},
      onTake({ id, cols }) { server.copy({ id, cols, rows: 20, after: 0, data: 'its terminal', links: [], comments: [] }); },
    });
    server.listen();
  `], { stdio: 'inherit' });
  await panel.evaluate(haveSession('crashes'));
  await panel.waitForFunction(() => document.querySelector('.xterm-rows').textContent.includes('its terminal'), null, { timeout: 8000 });
  crashing.kill('SIGKILL');
  await panel.waitForSelector('text=No AgentTerm window is open.');

  // Newer code in the background script, and a permission more in the manifest.
  fs.appendFileSync(path.join(code, 'src/chrome-panel/background.js'), '\n// newer\n');
  putManifest([...manifest.permissions, 'alarms', 'bookmarks']);
  start();
  const closed = panel.waitForEvent('close', { timeout: 15_000 });
  const load = await panel.waitForSelector('button:has-text("Load it")', { timeout: 8000 });
  if (process.env.AGENT_TERM_SHOTS) await panel.screenshot({ path: path.join(process.env.AGENT_TERM_SHOTS, 'panel-update.png') });
  // As slow as a hand: the button under the press is the one under the release.
  await panel.waitForTimeout(600);
  assert.ok(await load.evaluate((button) => button.isConnected), 'the button stays');
  const at = await load.boundingBox();
  await panel.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await panel.mouse.down();
  await panel.waitForTimeout(250);
  await panel.mouse.up().catch(() => {}); // the click closes the panel, which may be before this is answered
  await closed;
  panel = await openAgain();
  assert.notEqual(await version(panel), first.version, 'Chrome has the newer extension');
  assert.equal(await panel.locator('text=Load it').count(), 0, 'and has nothing more to load');
  assert.ok(await panel.evaluate(() => chrome.permissions.contains({ permissions: ['bookmarks'] })), 'with the permission it asks for');
  console.log(`PASS chrome panel update: page ${first.build} -> ${await build(panel)}, extension ${first.version} -> ${await version(panel)}`);
} finally {
  if (context) await context.close().catch(() => {});
  if (crashing) crashing.kill('SIGKILL');
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
