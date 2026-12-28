// Comments on the output that wait to be sent go with the terminal, end to end:
// two written in the window, one of them still in its composer, are in Chrome's
// panel on the same words at its width; what is changed and added there is in
// the window when the panel is gone, and goes to the CLI in one message.
//
// Set up as chrome-panel.mjs is: Chrome on a profile of its own, the panel's
// page in a tab as wide as a side panel.
// Run after npm run build: node test/e2e/chrome-panel-comments.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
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
if (!CHROME || !fs.existsSync(CHROME)) { console.log('SKIP chrome panel comments: no Google Chrome here'); process.exit(0); }

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-notes-')));
const userData = path.join(tmp, 'app');
const profile = path.join(tmp, 'chrome');
const shots = process.env.AGENT_TERM_SHOTS;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, check, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(50);
  }
}

// Breaks its lines for the width by itself, and prints its screen again for
// another one, as Claude Code does.
const heardFile = path.join(tmp, 'heard');
const cli = path.join(tmp, 'cli.js');
fs.writeFileSync(heardFile, '');
fs.writeFileSync(cli, `
const fs = require('fs');
const said = Array.from({ length: 12 }, (_, i) => 'Point ' + (i + 1) + ': the parser reads each byte twice before word' + (i + 1) + 'end is known, which is slow for a long file and no use for a short one.');
const wrap = (text) => {
  const rows = [''];
  for (const word of text.split(' ')) {
    const last = rows.length - 1;
    if ((rows[last] + ' ' + word).length > process.stdout.columns - 4) rows.push('  ' + word);
    else rows[last] += (rows[last] ? ' ' : '') + word;
  }
  return rows;
};
const screen = () => [...said.flatMap(wrap), '> '].join('\\r\\n');
process.stdout.write('\\x1b[2J\\x1b[3J\\x1b[H' + screen());
process.stdout.on('resize', () => process.stdout.write('\\x1b[2J\\x1b[3J\\x1b[H' + screen()));
process.stdin.setRawMode(true);
process.stdin.on('data', (data) => fs.appendFileSync(${JSON.stringify(heardFile)}, data));
`);

let app;
let context;
try {
  app = await launchElectron({
    executablePath: require('electron'),
    args: ['--no-sandbox', '--disable-gpu', `--user-data-dir=${userData}`, CHECKOUT_DIR],
    env: { ...process.env, AGENT_TERM_CHROME_PANEL: '1', AGENT_TERM_CHROME_HOSTS_DIR: path.join(profile, 'NativeMessagingHosts') },
    timeout: 45_000,
  });
  const log = await followMainLog(app);
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(`window: ${error.message}`));
  page.setDefaultTimeout(10_000);
  await page.waitForSelector('.xterm-helper-textarea', { timeout: 30_000 });
  await until('panel server', () => /\[panel\] ready/.test(log.text));
  await app.evaluate(({ app: electron, BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.show = () => {};
    win.focus = () => {};
    electron.focus = () => {};
  });
  await sleep(1200);
  await page.keyboard.press('Escape');
  await page.keyboard.type(asClaude(tmp, cli));

  // The middle of a word that is on a page, in either kind of row.
  const find = (target, word) => target.evaluate((wanted) => {
    for (const row of document.querySelectorAll('#above > div, .xterm-rows > div')) {
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      let left = nodes.map((node) => node.data).join('').indexOf(wanted);
      if (left < 0) continue;
      left += 2;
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
  }, word);
  const write = async (target, word, text) => {
    const at = await until(`${word} on the screen`, () => find(target, word));
    await target.mouse.dblclick(at.x, at.y);
    await target.waitForSelector('.terminal-comment-selection-hint');
    await target.keyboard.type(text);
    await target.waitForSelector('.terminal-comment-bubble textarea');
  };
  // A press beside the text; a box over the next word would take the one on it.
  const setAside = async (target) => {
    const { y } = await until('a row to press on', () => find(target, 'Point 1:'));
    await target.mouse.click(300, y);
    await target.waitForSelector('.terminal-comment-bubble', { state: 'detached' });
  };
  const count = (target) => target.evaluate(() => (document.querySelector('.terminal-comment-footer-count') || {}).textContent || '');
  // The rows the marks are on, of the terminal's own.
  const markedIn = (target) => target.evaluate(() => {
    const rows = [...document.querySelectorAll('.xterm-rows > div')];
    return [...document.querySelectorAll('.terminal-comment-mark')].map((mark) => {
      const box = mark.getBoundingClientRect();
      const row = rows.find((one) => Math.abs(one.getBoundingClientRect().top - box.top) < 3);
      return row && row.textContent.replace(/\u00a0/g, ' ').trim();
    }).filter(Boolean);
  });

  // ---- two in the window, one of them still being written ----

  await write(page, 'word11end', 'the first');
  await setAside(page);
  await until('it waits', async () => (await count(page)) === '1 comment');
  await write(page, 'word12end', 'the second');

  // ---- they go along ----

  context = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME, headless: !process.env.AGENT_TERM_E2E_WINDOW, viewport: { width: 380, height: 900 },
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: path.join(userData, 'chrome-panel', 'extension') });
  const openPanel = async () => {
    const panel = await context.newPage();
    panel.on('pageerror', (error) => errors.push(`panel: ${error.message}`));
    panel.setDefaultTimeout(10_000);
    await panel.setViewportSize({ width: 380, height: 900 });
    await panel.goto(`chrome-extension://${id}/panel.html`);
    await panel.evaluate(haveSession());
    await until('the panel has the terminal', () => panel.evaluate(() => !document.body.classList.contains('sheet')));
    return panel;
  };
  const panel = await openPanel();
  await until('both in the panel', async () => (await count(panel)) === '2 comments');
  assert.equal(await count(page), '', 'and not in the window');
  assert.equal(await page.locator('.terminal-comment-bubble').count(), 0);
  const inPanel = await until('their marks', async () => { const rows = await markedIn(panel); return rows.length >= 2 && rows; });
  for (const word of ['word11end', 'word12end']) assert.ok(inPanel.some((row) => row.includes(word)), `${word}: ${JSON.stringify(inPanel)}`);
  if (shots) await panel.screenshot({ path: path.join(shots, 'notes-panel.png') });

  // One is changed, a third is written and left in its composer.
  await panel.click('.terminal-comment-footer-count');
  await panel.waitForSelector('.terminal-comment-bubble textarea');
  assert.equal(await panel.inputValue('.terminal-comment-bubble textarea'), 'the first');
  await panel.keyboard.type(' and changed');
  await setAside(panel);
  await write(panel, 'word10end', 'the third');
  await until('three', async () => (await count(panel)) === '3 comments');
  await sleep(200);
  await panel.close(); // as good as a crash: nothing is given back

  // ---- and back ----

  await until('the window has the terminal', async () => (await page.locator('.at-panel-cover').count()) === 0);
  await until('all three in the window', async () => (await count(page)) === '3 comments');
  const inWindow = await until('their marks', async () => { const rows = await markedIn(page); return rows.length >= 3 && rows; });
  for (const word of ['word10end', 'word11end', 'word12end']) assert.ok(inWindow.some((row) => row.includes(word)), `${word}: ${JSON.stringify(inWindow)}`);
  if (shots) await page.screenshot({ path: path.join(shots, 'notes-window.png') });
  assert.doesNotMatch(fs.readFileSync(heardFile, 'utf8'), /first|second|third/, 'nothing has gone to the CLI');

  // Quickly to the panel and back, with none lost on the way.
  const again = await openPanel();
  await again.close();
  await until('all three again', async () => (await count(page)) === '3 comments');
  await page.click('.terminal-comment-footer-send');
  const message = await until('the message', () => { const text = fs.readFileSync(heardFile, 'utf8'); return /third/.test(text) && text; });
  for (const [word, text] of [['word11end', 'the first and changed'], ['word12end', 'the second'], ['word10end', 'the third']]) {
    assert.match(message, new RegExp(`\\[selected \\d\\]${word}\\[/selected \\d\\]`), word);
    assert.equal(message.split(text).length, 2, `${text}, once`);
  }
  await until('none left', async () => (await count(page)) === '');
  assert.deepEqual(errors, [], 'no exceptions');
  console.log('PASS chrome panel comments: two to the panel, three back, sent as one message');
} finally {
  if (context) await context.close().catch(() => {});
  if (app) await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
