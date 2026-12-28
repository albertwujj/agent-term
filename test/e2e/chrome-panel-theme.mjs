// The panel's colours go with the page's, end to end: the app, and Chrome's real
// side panel beside pages that are light, dark, switch, or say nothing of it.
//
// Run after npm run build: node test/e2e/chrome-panel-theme.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { launchElectron, followMainLog, CHECKOUT_DIR } from './electron.mjs';
import { asClaude } from './fake-cli.mjs';
import { haveSession } from './panel-session.mjs';

const require = createRequire(import.meta.url);
const CHROME = process.env.AGENT_TERM_CHROME || {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  linux: '/usr/bin/google-chrome',
}[process.platform];
if (!CHROME || !fs.existsSync(CHROME)) { console.log('SKIP chrome panel theme: no Google Chrome here'); process.exit(0); }

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-look-')));
const userData = path.join(tmp, 'app');
const profile = path.join(tmp, 'chrome');
const shots = process.env.AGENT_TERM_SHOTS;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, check, ms = 12_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(25);
  }
}

const PAGES = {
  '/light': '<title>Light</title><body style="background: #fff"><p id="words">Words on a light page.</p>',
  '/dark': '<title>Dark</title><body style="background: #0d1117; color: #eee"><p id="words">Words on a dark page.</p>',
  // No ground of its own, but a dark part, under half of it.
  '/plain': '<title>Plain</title><pre style="background: #222; height: 35vh">code</pre>',
  // Builds itself, some time after it has loaded.
  '/late': '<title>Late</title><script>onload = () => setTimeout(() => { document.body.innerHTML = "<div style=\'position: fixed; inset: 0; background: #121212\'></div>"; }, 700);</script>',
  '/system': '<meta name="color-scheme" content="light dark"><title>System</title><p>As the system is.</p>',
  // Its ground is in a closed tree, and its switch fades.
  '/switch': `<title>Switch</title><style>:root { --ground: #fafafa; } :root.night { --ground: #101418; }</style><the-app></the-app><script>
    customElements.define('the-app', class extends HTMLElement { connectedCallback() {
      this.attachShadow({ mode: 'closed' }).innerHTML = '<main style="position: fixed; inset: 0; background: var(--ground); transition: background-color 300ms"></main>';
    } });</script>`,
};
const site = http.createServer((request, response) => {
  response.setHeader('content-type', 'text/html');
  response.end(PAGES[request.url] ? `<!DOCTYPE html>${PAGES[request.url]}` : '');
});
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${site.address().port}`;

const cli = path.join(tmp, 'cli.js');
fs.writeFileSync(cli, `
process.stdin.setRawMode(true);
process.stdin.on('data', (data) => { if (String(data) === 'rows') for (let i = 0; i < 90; i += 1) console.log('row ' + i); });
console.log('READY');
`);

const errors = [];
let app;
let context;
try {
  app = await launchElectron({
    executablePath: require('electron'),
    args: ['--no-sandbox', `--user-data-dir=${userData}`, CHECKOUT_DIR],
    env: {
      ...process.env, AGENT_TERM_START_CWD: tmp, AGENT_TERM_CHROME_PANEL: '1',
      AGENT_TERM_CHROME_HOSTS_DIR: path.join(profile, 'NativeMessagingHosts'),
    },
    timeout: 45_000,
  });
  const log = await followMainLog(app);
  const win = await app.firstWindow();
  win.on('pageerror', (error) => errors.push(`window: ${error.message}`));
  await win.waitForSelector('.xterm-helper-textarea', { state: 'attached', timeout: 30_000 });
  await until('panel server', () => /\[panel\] ready/.test(log.text));
  await app.evaluate(({ app: electron, BrowserWindow }) => { // a test takes no focus from whoever is at the screen
    const one = BrowserWindow.getAllWindows()[0];
    one.show = () => {};
    one.focus = () => {};
    electron.focus = () => {};
  });
  await sleep(1000);
  await win.keyboard.press('Escape');
  await win.keyboard.type(asClaude(tmp, cli));

  context = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME, headless: !process.env.AGENT_TERM_E2E_WINDOW, viewport: null,
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging', '--window-size=1400,900'],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: path.join(userData, 'chrome-panel', 'extension') });
  const page = await context.newPage();

  await page.goto(`chrome-extension://${id}/panel.html`);
  await page.evaluate(() => {
    document.body.innerHTML = '<button id="open">open</button>';
    document.getElementById('open').onclick = async () => chrome.sidePanel.open({ windowId: (await chrome.windows.getCurrent()).id });
  });
  await page.click('#open');
  await page.goto(`${base}/light`);
  const target = await until('the side panel', async () => (await cdp.send('Target.getTargets')).targetInfos.find((one) => one.url.endsWith('/panel.html')));
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: false });
  const answers = new Map();
  let asked = 0;
  cdp.on('Target.receivedMessageFromTarget', ({ message }) => {
    const answer = JSON.parse(message);
    if (answers.has(answer.id)) { answers.get(answer.id)(answer); answers.delete(answer.id); }
  });
  const tell = (method, params = {}) => new Promise((resolve) => {
    asked += 1;
    answers.set(asked, resolve);
    cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: asked, method, params }) });
  });
  const inPanel = async (expression) => {
    const { result } = await tell('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception.description);
    return result.result.value;
  };
  await inPanel(`window.wrong = []; addEventListener('error', (e) => wrong.push(e.message)); addEventListener('unhandledrejection', (e) => wrong.push(String(e.reason))); 0`);
  await inPanel(haveSession());
  await until('the terminal in the panel', () => inPanel(`!document.body.classList.contains('sheet')`));
  await inPanel(`window.looks = []; new MutationObserver(() => looks.push(document.documentElement.classList.contains('light') ? 'light' : 'dark'))
    .observe(document.documentElement, { attributes: true, attributeFilter: ['class'] }); 0`);
  const isLight = () => inPanel(`document.documentElement.classList.contains('light')`);
  const becomes = (look, why) => until(`${look}: ${why}`, async () => (await isLight()) === (look === 'light'), 5000);
  const looksSince = () => inPanel('looks.splice(0)');
  const stays = async (look, why, ms = 1000) => { await sleep(ms); assert.deepEqual([await isLight(), await looksSince()], [look === 'light', []], why); };
  const shot = async (name) => {
    if (!shots) return;
    await page.screenshot({ path: path.join(shots, `theme-${name}.png`) });
    const { result } = await tell('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, `theme-${name}-panel.png`), Buffer.from(result.data, 'base64'));
  };
  const frame = () => page.frames().find((one) => one.url().includes('box.html'));
  const boxIsLight = () => frame().evaluate(() => [document.documentElement.classList.contains('light'), !document.querySelector('.cu-composer').classList.contains('cu-dark')]);

  // ---- the page in front, loaded or gone to ----

  await becomes('light', 'a light page');
  assert.notEqual(await inPanel('getComputedStyle(document.body).filter'), 'none');
  await sleep(300);
  await shot('light');
  await looksSince();
  await page.goto(`${base}/dark`);
  await becomes('dark', 'a dark page');
  await until('and is as it always was', async () => (await inPanel('getComputedStyle(document.body).filter')) === 'none');
  await shot('dark');
  const other = await context.newPage();
  await other.goto(`${base}/plain`);
  await becomes('light', 'a tab whose page gives itself no ground, with a dark part');
  await page.bringToFront();
  await becomes('dark', 'back at the first tab');
  await other.close();

  // ---- a page that has not shown itself yet is not taken for a light one ----

  await sleep(300);
  await looksSince();
  await page.goto(`${base}/late`);
  await stays('dark', 'from a dark page to one that is dark once it is built', 2500);
  await page.goto(`${base}/dark`);
  await stays('dark', 'from one dark page to another');

  // ---- it changes under the panel ----

  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(`${base}/system`);
  await becomes('light', 'the page goes by the system');
  await page.emulateMedia({ colorScheme: 'dark' });
  await becomes('dark', 'as the system changes');
  await page.goto(`${base}/switch`);
  await becomes('light', 'a page with a switch');
  await page.evaluate(() => document.documentElement.classList.add('night'));
  await becomes('dark', 'switched');
  await page.evaluate(() => document.documentElement.classList.remove('night'));
  await becomes('light', 'and back');

  // ---- the button and the box on the page ----

  await page.goto(`${base}/light`);
  await sleep(300);
  await page.dblclick('#words', { position: { x: 12, y: 8 } });
  const layer = () => page.evaluate(() => { const el = document.querySelector('[popover="manual"]'); return el && el.getBoundingClientRect().toJSON(); });
  const button = await until('the button', layer);
  await shot('button');
  await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
  await until('the box', async () => frame() && Promise.race([frame().evaluate(() => !!document.querySelector('.cu-composer')).catch(() => false), sleep(1000)]));
  await page.keyboard.type('a comment on it');
  await sleep(200);
  await shot('box');
  assert.deepEqual(await boxIsLight(), [true, true]);
  await page.evaluate(() => { document.body.style.background = '#0d1117'; });
  await until('the box is dark once the page is', async () => (await boxIsLight()).every((light) => !light));
  await sleep(200);
  await shot('box-dark');
  await page.keyboard.press('Escape');

  // ---- a page of Chrome's own goes by Chrome's setting ----

  const chromes = (await inPanel(`matchMedia('(prefers-color-scheme: dark)').matches`)) ? 'dark' : 'light';
  for (const before of ['/light', '/dark']) {
    await page.goto(base + before);
    await becomes(before.slice(1), 'before it');
    await page.goto('chrome://version');
    await becomes(chromes, 'a page that cannot be looked into');
  }

  // ---- the scrollbar ----

  await page.goto(`${base}/light`);
  await inPanel(`agentTermPanel.terminal.input('rows', true)`);
  await until('something to scroll', () => inPanel(`agentTermPanel.terminal.buffer.active.baseY > 40`));
  assert.deepEqual(await inPanel(`(() => {
    const bar = document.querySelector('.scrollbar.vertical');
    return [bar.offsetWidth, bar.querySelector('.slider').offsetWidth, getComputedStyle(bar.querySelector('.slider')).borderTopLeftRadius];
  })()`), [10, 10, '0px'], 'square, and no wider than the window\'s strip for it');
  await inPanel(`agentTermPanel.terminal.scrollLines(-20)`);
  await sleep(300);
  await shot('scrolled');

  assert.deepEqual(await inPanel('wrong'), []);
  assert.deepEqual(errors, []);
  console.log('PASS the panel is light beside a light page and dark beside a dark one, as is the box on the page');
} finally {
  if (context) await context.close().catch(() => {});
  if (app) await app.close().catch(() => {});
  site.close();
  site.closeAllConnections();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
