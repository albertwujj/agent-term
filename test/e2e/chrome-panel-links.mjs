// A link clicked in the terminal, with the Chrome side panel: the page opens
// beside the panel and the terminal goes there. Clicked again, the tab that has
// the page is shown as it was left. With no panel open the browser is handed the
// link, and a panel opened next takes the terminal the link was in. An address that
// the CLI broke for the width of one is whole in the other. A comment written in the
// panel reaches the CLI.
//
// Chrome and the panel are run as in chrome-panel.mjs, the panel's page as a tab.
// Run after npm run build: node test/e2e/chrome-panel-links.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { launchElectron, followMainLog, CHECKOUT_DIR } from './electron.mjs';
import { asClaude } from './fake-cli.mjs';

const require = createRequire(import.meta.url);
const { createPanelServer } = require('../../src/panel/server.js');
const CHROME = process.env.AGENT_TERM_CHROME || {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  linux: '/usr/bin/google-chrome',
}[process.platform];
if (!CHROME || !fs.existsSync(CHROME)) { console.log('SKIP chrome panel links: no Google Chrome here'); process.exit(0); }

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-links-')));
const userData = path.join(tmp, 'app');
const profile = path.join(tmp, 'chrome');
const shots = process.env.AGENT_TERM_SHOTS;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, check, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(50);
  }
}

const asked = []; // the pages Chrome has loaded
const site = http.createServer((request, response) => {
  if (request.url !== '/favicon.ico') asked.push(request.url);
  response.setHeader('content-type', 'text/html');
  response.end(`<title>${request.url}</title><h1>${request.url}</h1>`);
});
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${site.address().port}`;
const change = `${origin}/c/platform/build/+/123456`;
const file = `${change}/7/src/main/java/com/example/Foo.java`;
const plain = `${origin}/a/page/whose/address/is/printed/whole/and/wraps`;

// Prints as Claude Code does: a marked link, broken by the CLI over two rows,
// and at an `a` or a `b` an address as its prompt shows one, plain and cut two cells short
// of the row's end.
const cli = path.join(tmp, 'cli.js');
// One for the window and one for the panel, no two rows of them alike.
const [typed, typedToo] = [0, 1].map((n) => `${origin}/typed/${Array.from({ length: 30 }, (_, i) => `part-${n}${i + 10}`).join('/')}`);
const heardFile = path.join(tmp, 'heard');
const typedFile = path.join(tmp, 'typed');
fs.writeFileSync(heardFile, '');
fs.writeFileSync(cli, `
const mark = (uri, text) => '\\x1b]8;id=' + uri.length + ';' + uri + '\\x07' + text + '\\x1b]8;;\\x07';
const [change, file, plain] = ${JSON.stringify([change, file, plain])};
console.log('Posted: ' + mark(change, 'CHANGE-ONE') + ' for you.');
console.log('  ' + mark(file, 'FILE-HEAD') + '\\n  ' + mark(file, 'FILE-TAIL') + ' is the file.');
console.log(plain);
process.stdin.setRawMode(true);
const fs = require('fs');
process.stdin.on('data', (data) => {
  fs.appendFileSync(${JSON.stringify(heardFile)}, data);
  const typed = ${JSON.stringify({ a: typed, b: typedToo })}[data];
  if (!typed) return;
  const rows = typed.match(new RegExp('.{1,' + (process.stdout.columns - 4) + '}', 'g'));
  console.log(rows.map((row, i) => (i ? '  ' : '> ') + row).join('\\n'));
  fs.writeFileSync(${JSON.stringify(typedFile)}, JSON.stringify(rows));
});
`);

let app;
let context;
let decoy;
try {
  app = await launchElectron({
    executablePath: require('electron'),
    args: ['--no-sandbox', `--user-data-dir=${userData}`, CHECKOUT_DIR],
    env: { ...process.env, AGENT_TERM_CHROME_PANEL: '1', AGENT_TERM_CHROME_HOSTS_DIR: path.join(profile, 'NativeMessagingHosts') },
    timeout: 45_000,
  });
  const log = await followMainLog(app);
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(`window: ${error.message}`));
  await page.waitForSelector('.xterm-helper-textarea', { timeout: 30_000 });
  await until('panel server', () => /\[panel\] ready/.test(log.text));
  await app.evaluate(({ shell }) => {
    globalThis.handed = [];
    shell.openExternal = (url) => { globalThis.handed.push(url); return Promise.resolve(); };
  });
  // Counted, not done: a test takes no focus from whoever is at the screen.
  await app.evaluate(({ app: electron, BrowserWindow }) => {
    globalThis.forward = 0;
    const win = BrowserWindow.getAllWindows()[0];
    win.show = () => { globalThis.forward += 1; };
    win.focus = () => {};
    electron.focus = () => {};
  });
  const forward = () => app.evaluate(() => globalThis.forward);
  const handed = () => app.evaluate(() => globalThis.handed);
  await sleep(1200);
  await page.keyboard.press('Escape');
  await page.keyboard.type(asClaude(tmp, cli));

  // Another window, used more recently: the one a panel would list first.
  decoy = createPanelServer({
    dir: path.join(userData, 'chrome-panel'), pid: 1, onTake() {}, onInput() {}, onReturn() {},
    describe: () => ({ title: 'another window', cli: 'claude', inSight: true, usedAt: Date.now() + 60_000 }),
  });
  await decoy.listen();

  // Where a text is on a page with a terminal, and a press on it once it stays there:
  // a panel that has just taken the terminal wraps the lines above to its own width,
  // which moves it down.
  const press = async (target, text) => {
    const spot = () => target.evaluate((wanted) => {
      for (const row of document.querySelectorAll('.xterm-rows > div')) {
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        const nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);
        const from = nodes.map((node) => node.data).join('').indexOf(wanted);
        if (from < 0) continue;
        let left = from + 2;
        for (const node of nodes) {
          if (left < node.length) {
            const range = document.createRange();
            range.setStart(node, left);
            range.setEnd(node, left + 1);
            const box = range.getBoundingClientRect();
            return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          }
          left -= node.length;
        }
      }
      return null;
    }, text);
    const at = await until(`${text} on the screen`, async () => {
      const was = await spot();
      await sleep(150);
      const now = await spot();
      return was && now && was.x === now.x && was.y === now.y && now;
    });
    // From elsewhere, as a hand comes: xterm looks for a link when the pointer
    // reaches another cell than it was last seen on.
    await target.mouse.move(at.x + 40, at.y + 60);
    await target.mouse.move(at.x, at.y, { steps: 4 });
    await sleep(250); // a link is looked for under a pointer that has come to rest
    await target.mouse.down();
    await target.mouse.up();
  };

  // A press is given up when another app's window takes the focus just then, as
  // happens beside other tests, and only then is it made again.
  await page.evaluate(() => { window.blurs = 0; addEventListener('blur', () => { window.blurs += 1; }); });
  const blurs = () => page.evaluate(() => window.blurs);
  const pressToBrowser = async (text, count) => {
    for (;;) {
      const before = await blurs();
      await press(page, text);
      try { await until('handed to the browser', async () => (await handed()).length === count, 3000); return; }
      catch (error) { if ((await blurs()) === before) throw error; }
    }
  };

  await app.evaluate(({ app: electron }) => { electron.getApplicationNameForProtocol = () => 'Google Chrome'; }); // whichever this machine's is

  // No panel: the browser's, as without the feature.
  await pressToBrowser('CHANGE-ONE', 1);
  assert.deepEqual(await handed(), [change]);

  // Which tells of the panel, until told not to.
  const offer = page.locator('.nav-feedback-setup[data-kind="panel"]');
  await offer.waitFor({ timeout: 5000 });
  assert.equal(await offer.locator('a').textContent(), 'docs/chrome-panel.md');
  if (shots) await page.screenshot({ path: path.join(shots, 'panel-offer.png') });
  const panelDir = path.join(userData, 'chrome-panel');
  assert.equal(fs.existsSync(path.join(panelDir, 'offer-closed')), false);
  await offer.locator('button').click();
  await until('the answer kept', () => fs.existsSync(path.join(panelDir, 'offer-closed')));
  assert.equal(await offer.count(), 0);
  assert.equal(fs.existsSync(path.join(panelDir, 'extension-seen')), false);

  // An address in the CLI's prompt, by each end of it.
  const typedRows = async (target, key) => {
    fs.rmSync(typedFile, { force: true });
    await target.keyboard.press(key);
    await until('an address in the prompt', () => fs.existsSync(typedFile) && fs.readFileSync(typedFile, 'utf8'));
    return JSON.parse(fs.readFileSync(typedFile, 'utf8'));
  };
  const wide = await typedRows(page, 'a');
  assert.ok(wide.length > 1, 'broken in the window');
  await press(page, wide[wide.length - 1]);
  await until('the whole of it handed over', async () => (await handed()).length === 2);
  await press(page, wide[0]);
  await until('and again', async () => (await handed()).length === 3);
  assert.deepEqual(await handed(), [change, typed, typed]);

  context = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME, headless: !process.env.AGENT_TERM_E2E_WINDOW, viewport: { width: 380, height: 700 },
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: path.join(userData, 'chrome-panel', 'extension') });
  await until('the extension to say it is there', () => fs.existsSync(path.join(panelDir, 'extension-seen')));
  const panel = await context.newPage();
  panel.on('pageerror', (error) => errors.push(`panel: ${error.message}`));
  await panel.goto(`chrome-extension://${id}/panel.html`);
  const inPanel = () => panel.evaluate(() => !document.body.classList.contains('sheet'));
  await until('the panel takes the terminal the link was in', inPanel);
  assert.equal(await page.locator('.at-panel-cover').count(), 1);

  const tabs = () => panel.evaluate(async () => (await chrome.tabs.query({ currentWindow: true })).map(({ url, active }) => ({ url, active })));
  const front = async () => (await tabs()).find((tab) => tab.active).url;
  const before = (await tabs()).length;

  // In the panel, on what was printed before it had the terminal.
  if (shots) await panel.screenshot({ path: path.join(shots, 'panel-links.png') });
  await press(panel, 'CHANGE-ONE');
  await until('the change in front', async () => (await front()) === change);
  assert.equal((await tabs()).length, before + 1);

  // Again: the same tab, not loaded again.
  await panel.bringToFront();
  await press(panel, 'CHANGE-ONE');
  await until('the change in front again', async () => (await front()) === change);
  assert.equal((await tabs()).length, before + 1, 'no second tab');
  assert.deepEqual(asked, [new URL(change).pathname], 'and not loaded again');

  // The second row of a link broken over two, to a file of that change.
  await panel.bringToFront();
  await press(panel, 'FILE-TAIL');
  await until('the file in the tab of its change', async () => (await front()) === file);
  assert.equal((await tabs()).length, before + 1);

  // An address nobody marked, wrapped by the terminal.
  await panel.bringToFront();
  await press(panel, 'whole/and/wraps'.slice(-9));
  await until('the whole address', async () => (await front()) === plain);
  assert.equal((await tabs()).length, before + 2);

  // One in the CLI's prompt.
  await panel.bringToFront();
  await panel.evaluate(() => window.agentTermPanel.terminal.focus());
  const narrow = await typedRows(panel, 'b');
  assert.ok(narrow.length > 3, 'broken more than once in the panel');
  for (const row of [narrow[0], narrow[2], narrow[narrow.length - 1]]) {
    await panel.bringToFront();
    await press(panel, row);
    await until('the whole of it in front', async () => (await front()) === typedToo);
    assert.equal((await tabs()).length, before + 3);
  }

  // And one that was broken for the window's width, and wraps here.
  await panel.bringToFront();
  const shownIn = (target, texts) => target.evaluate((all) => all.find((text) => (
    [...document.querySelectorAll('.xterm-rows > div')].some((row) => row.textContent.includes(text)))), texts);
  await press(panel, await shownIn(panel, wide[wide.length - 1].split('/').filter((part) => /^part-\d+$/.test(part))));
  await until('the whole of that in front', async () => (await front()) === typed);
  assert.equal((await tabs()).length, before + 4);

  // A comment on a word, by a double click.
  await panel.bringToFront();
  const word = await panel.evaluate(() => {
    const row = [...document.querySelectorAll('.xterm-rows > div')].find((one) => one.textContent.startsWith('Posted:'));
    const box = row.getBoundingClientRect();
    return { x: box.x + 20, y: box.y + box.height / 2 };
  });
  await panel.mouse.dblclick(word.x, word.y);
  await panel.waitForSelector('.terminal-comment-selection-hint');
  await panel.keyboard.type('by whom?');
  await panel.keyboard.press('Enter');
  await until('the comment at the CLI', () => /\[selected\]Posted:\[\/selected\][\s\S]*by whom\?/.test(fs.readFileSync(heardFile, 'utf8')));
  await until('the composer gone', async () => (await panel.locator('.terminal-comment-bubble').count()) === 0);

  // From the window, with the panel open beside another page.
  assert.equal(await forward(), 0);
  await panel.click('#yield');
  await until('given back', async () => !(await inPanel()));
  await until('its window in front', async () => (await forward()) === 1);
  await until('the cover gone', async () => (await page.locator('.at-panel-cover').count()) === 0);
  await sleep(400);
  await press(page, 'CHANGE-ONE');
  await until('the terminal in the panel', inPanel);
  assert.equal(await front(), file, 'the tab of the change, where it was left');
  assert.equal((await tabs()).length, before + 4);
  assert.equal(asked.length, 5);

  // And one that was broken for the panel's width, by any row of it.
  for (const row of [narrow[0], narrow[2], narrow[narrow.length - 1]]) {
    await panel.bringToFront();
    await panel.click('#yield');
    await until('given back again', async () => !(await inPanel()) && (await page.locator('.at-panel-cover').count()) === 0);
    await sleep(400);
    if (shots && row === narrow[0]) await page.screenshot({ path: path.join(shots, 'panel-to-window.png') });
    await press(page, row);
    await until('the terminal in the panel again', inPanel);
    assert.equal(await front(), typedToo, 'the whole of it');
    assert.equal((await tabs()).length, before + 4);
  }
  assert.deepEqual(await handed(), [change, typed, typed], 'the browser is not handed it as well');

  // Not from the terminal: a link of a page's own that opens a window.
  await page.evaluate((url) => { window.open(url); }, plain);
  await until('that page beside the panel too', async () => (await front()) === plain);
  assert.equal((await tabs()).length, before + 4);
  assert.equal((await handed()).length, 3);

  // The panel closed.
  const forwards = await forward();
  await panel.close();
  await until('the terminal back', async () => (await page.locator('.at-panel-cover').count()) === 0);
  await sleep(400);
  assert.equal(await forward(), forwards, 'a panel closed leaves the reader with the page');
  await pressToBrowser('FILE-HEAD', 4);
  assert.equal((await handed())[3], file);

  // Which tells that the panel is closed, and is answered by opening it.
  await offer.waitFor({ timeout: 5000 });
  assert.match(await offer.textContent(), /Press (Cmd|Ctrl)\+Shift\+Y/);
  if (shots) await page.screenshot({ path: path.join(shots, 'panel-closed.png') });
  const again = await context.newPage();
  await again.goto(`chrome-extension://${id}/panel.html`);
  await until('the terminal in the new panel', () => again.evaluate(() => !document.body.classList.contains('sheet')));
  await until('nothing more to tell', async () => (await offer.count()) === 0);
  assert.equal(fs.existsSync(path.join(panelDir, 'reminder-closed')), false);
  assert.deepEqual(errors, [], 'no exceptions');
  console.log('PASS chrome panel links: from the window and the panel, one tab for each page');
} finally {
  if (decoy) decoy.close();
  if (context) await context.close().catch(() => {});
  if (app) await app.close().catch(() => {});
  site.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
