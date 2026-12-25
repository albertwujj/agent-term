// End-to-end: in a review, the block caret shows over a code span of a
// markdown file's card, as it does in a document (md-code-caret.mjs).
// Chromium paints a block caret under the backgrounds of the inline boxes
// on its line, so on the card's code grey (review.py's --code-bg) the
// native block cannot be seen; there the block is drawn over the character
// (markGapCaret in src/edit-marks.js, the review's rule in
// src/web-viewer-preload.js). Checked on the window's own pixels, which
// main composites with the review's page.
//
// Run: npm run build && node test/e2e/review-code-caret.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchElectron } from './electron.mjs';

const require = createRequire(import.meta.url);
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-rvcodecaret-')));
const repo = path.join(tmp, 'r');
fs.mkdirSync(repo);
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'e2e');
git('config', 'user.email', 'e2e@example.invalid');
const plan = (verb) => ['# Plan', '', `Run \`npm run build\` before the push, then ${verb} the log.`, ''].join('\n');
fs.writeFileSync(path.join(repo, 'plan.md'), plan('check'));
git('add', '.');
git('commit', '-qm', 'Base');
const base = git('rev-parse', 'HEAD');
fs.writeFileSync(path.join(repo, 'plan.md'), plan('read'));
git('commit', '-qam', 'Read the log');
const dir = path.join(repo, '.git', 'review', 'main');
fs.mkdirSync(dir, { recursive: true });
const pkg = path.join(dir, 'main.md');
fs.writeFileSync(pkg, `---\nrange: ${base}..${git('rev-parse', 'HEAD')}\n---\n\n## The plan\n\nThe plan reads the log.\n\n:::diff plan.md L1-3\n`);
fs.writeFileSync(path.join(dir, 'main-comments.json'), JSON.stringify({ version: 1, turn: 1, threads: [] }));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(fn, message, timeout = 20_000) {
  const until = Date.now() + timeout;
  let last;
  while (Date.now() < until) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(100);
  }
  throw new Error(`${message}: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}

const app = await launchElectron({
  executablePath: require('electron'),
  args: ['--no-sandbox', `--user-data-dir=${path.join(tmp, 'userdata')}`, APP_DIR],
  env: { ...process.env, AGENT_TERM_START_CWD: repo, AGENT_STREAM_HUB_URL: '/', TMUX: '', STY: '', ZELLIJ: '' },
  timeout: 45_000,
});
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.xterm-helper-textarea');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1600, 900));
  await sleep(1000);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  const GUEST = String.raw`[/\\]review[/\\]main[/\\]main\.html(?:$|[?#])`;
  const inReview = (code) => app.evaluate(({ webContents }, [code, guestUrl]) => {
    const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview' && new RegExp(guestUrl).test(w.getURL()));
    return guest ? guest.executeJavaScript(code) : null;
  }, [code, GUEST]);

  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type(`echo review://${pkg}`);
  await page.keyboard.press('Enter');
  await sleep(700);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url'));
  await page.waitForSelector('.vb-shell.vb-web.open', { timeout: 30_000 });
  const PARA = 'section.file[data-path="plan.md"] .md-render p';
  await waitFor(() => inReview(`!!document.querySelector(${JSON.stringify(PARA)} + ' code')`), 'the review did not draw the card', 30_000);
  await sleep(1200);
  // A caret is painted only in a focused page; a test window need not have
  // the desktop's focus.
  await app.evaluate(async ({ webContents }, guestUrl) => {
    const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview' && new RegExp(guestUrl).test(w.getURL()));
    if (!guest.debugger.isAttached()) guest.debugger.attach(); // the app may hold it already
    await guest.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  }, GUEST);

  // The box of character `index` of `needle` in the card's paragraph, in
  // the page's coordinates and the window's.
  const charBox = async (needle, index) => {
    const box = await inReview(`(() => {
      const p = document.querySelector(${JSON.stringify(PARA)});
      const walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const i = n.data.indexOf(${JSON.stringify(needle)});
        if (i === -1) continue;
        const range = document.createRange();
        range.setStart(n, i + ${index});
        range.setEnd(n, i + ${index} + 1);
        const r = range.getBoundingClientRect();
        return { left: r.left, top: r.top, width: r.width, height: r.height };
      }
      return null;
    })()`);
    assert.ok(box, `"${needle}" is on the card`);
    const view = await page.evaluate(() => {
      const r = document.querySelector('.vb-shell.vb-web webview').getBoundingClientRect();
      return { left: r.left, top: r.top };
    });
    return { ...box, x: view.left + box.left + box.width / 2, y: view.top + box.top + box.height / 2, win: { left: view.left + box.left, top: view.top + box.top } };
  };
  const press = async (at) => {
    await page.mouse.move(at.x - 30, at.y);
    await sleep(120);
    await page.mouse.move(at.x, at.y);
    await sleep(120);
    await page.mouse.click(at.x, at.y);
    await sleep(400);
  };
  const caret = () => inReview(`(() => {
    const el = document.querySelector('.md-rendered-editing');
    if (!el) return null;
    const after = getComputedStyle(el, '::after');
    const box = el.getBoundingClientRect();
    return {
      block: el.classList.contains('md-gap-caret'),
      drawn: el.classList.contains('md-gap-caret-drawn'),
      native: getComputedStyle(el).caretColor,
      after: after.content === 'none' ? null : {
        left: box.left + el.clientLeft + parseFloat(after.left),
        top: box.top + el.clientTop + parseFloat(after.top),
        width: parseFloat(after.width),
        height: parseFloat(after.height),
      },
    };
  })()`);
  // How much of a character's box the caret's amber covers, at most, over a
  // second of frames: the caret blinks.
  const amberAround = (box) => app.evaluate(async ({ BrowserWindow }, box) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents;
    const rect = { x: Math.round(box.win.left - 4), y: Math.round(box.win.top - 4), width: Math.round(box.width + 8), height: Math.round(box.height + 8) };
    let most = 0;
    for (let i = 0; i < 10; i++) {
      const bmp = (await wc.capturePage(rect)).toBitmap(); // BGRA
      const whole = (box.width * box.height * bmp.length) / (4 * rect.width * rect.height);
      let n = 0;
      for (let p = 0; p < bmp.length; p += 4) {
        const b = bmp[p]; const g = bmp[p + 1]; const r = bmp[p + 2];
        if (r > 120 && r - g > 50 && g - b > 20) n++;
      }
      most = Math.max(most, n / whole);
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    return most;
  }, box);

  // A click on the space inside the card's code span: the gap caret, drawn.
  const space = await charBox('npm run', 3);
  await press(space);
  const inCode = await waitFor(() => caret(), 'a click on a space in the card\'s code span did not open the editor');
  assert.ok(await amberAround(space) > 0.6, 'the caret shows on the screen');
  assert.deepEqual([inCode.block, inCode.drawn, inCode.native], [true, true, 'rgba(0, 0, 0, 0)'],
    'the gap caret over the code\'s grey is drawn, the native one hidden');
  assert.ok(inCode.after, 'the drawn block is there');
  for (const side of ['left', 'top', 'width', 'height']) {
    assert.ok(Math.abs(inCode.after[side] - space[side]) <= 1,
      `the drawn block covers the space (${side}: ${inCode.after[side]} vs ${space[side]})`);
  }
  console.log('PASS a click on a space in a review card\'s code span shows the block caret over the code\'s grey');

  // On the space just after the span too: the native one starts under it.
  const next = await charBox(' before', 0);
  await press(next);
  const after = await waitFor(async () => { const c = await caret(); return c && c.after && Math.abs(c.after.left - next.left) <= 1 ? c : null; },
    'a click just after the code span did not draw the caret there');
  assert.deepEqual([after.block, after.drawn], [true, true], 'just after the code span the block is drawn');
  assert.ok(await amberAround(next) > 0.6, 'and it shows on the screen');
  console.log('PASS so does one on the space just after the code span');

  assert.deepEqual(errors, [], 'no renderer errors');
} finally {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
