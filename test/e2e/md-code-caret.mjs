// End-to-end: the block caret shows over a code span.
//
// Chromium paints a block caret (caret-shape: block) under the backgrounds
// of the inline boxes on its line, so on a code span's grey the native block
// cannot be seen: a click on a space inside `npm run build` left no caret
// at all, and one on the space after the span only the caret's corners.
// There the block is drawn over the character instead
// (markGapCaret in src/edit-marks.js). jsdom has no painting, so this is
// checked on the window's own pixels.
import assert from 'node:assert/strict';
import { launchElectron } from './electron.mjs';
import * as path from 'node:path';
import * as url from 'node:url';

const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const ELECTRON_BIN = process.platform === 'darwin'
  ? path.join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  : path.join(APP_DIR, 'node_modules/electron/dist/electron');
const DOC = path.join(APP_DIR, 'test/fixtures/md-viewer-test.md');
const LINE = 'Run `npm run build` before the push, then read the log.';
const SOURCE = ['# Code caret', '', LINE].join('\n');

const app = await launchElectron({ executablePath: ELECTRON_BIN, args: ['--no-sandbox', APP_DIR], timeout: 45_000 });
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.xterm-helper-textarea');
  await page.waitForTimeout(1200);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1500, height: 900 });
  await app.evaluate(({ ipcMain }, [doc, source]) => {
    for (const [channel, handler] of [
      ['read-markdown-file', () => ({ success: true, path: doc, content: source, mtimeMs: 1, size: source.length })],
      ['stat-markdown-file', () => ({ success: true, path: doc, mtimeMs: 1, size: source.length })],
      // A draft written as it rests stays on the page: this stub store holds none.
      ['md-sync-drafts', () => ({ success: true, ids: {} })],
      ['md-read-threads', () => ({ success: true, data: { threads: [] } })],
    ]) {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, handler);
    }
  }, [DOC, SOURCE]);
  // A caret is painted only in a focused page; a test window need not have
  // the desktop's focus.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type(`echo ${DOC}`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url'));
  await page.waitForSelector('.vb-shell.vb-md.open .md-viewer-body h1');
  await page.waitForTimeout(500);

  // The centre and box of the character `index` of `needle` in the line, on
  // the copy really shown.
  const charBox = (needle, index) => page.evaluate(([needle, index]) => {
    for (const p of document.querySelectorAll('.md-viewer-body p')) {
      if (!p.textContent.startsWith('Run ')) continue;
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const at = node.data.indexOf(needle);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at + index);
        range.setEnd(node, at + index + 1);
        const r = range.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        const hit = document.elementFromPoint(x, y);
        if (hit && p.contains(hit)) return { x, y, left: r.left, top: r.top, width: r.width, height: r.height };
      }
    }
    return null;
  }, [needle, index]);
  const caret = () => page.evaluate(() => {
    const el = document.querySelector('.md-rendered-editing');
    if (!el) return null;
    const after = getComputedStyle(el, '::after');
    const box = el.getBoundingClientRect();
    return {
      drawn: el.classList.contains('md-gap-caret-drawn'),
      block: el.classList.contains('md-gap-caret'),
      focused: document.activeElement === el,
      native: getComputedStyle(el).caretColor,
      after: after.content === 'none' ? null : {
        left: box.left + el.clientLeft + parseFloat(after.left),
        top: box.top + el.clientTop + parseFloat(after.top),
        width: parseFloat(after.width),
        height: parseFloat(after.height),
      },
    };
  });
  // How much of a character's box the caret's amber covers, at most, over a
  // second of frames: the caret blinks.
  const amberAround = (box) => app.evaluate(async ({ BrowserWindow }, box) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents;
    const rect = { x: Math.round(box.left - 4), y: Math.round(box.top - 4), width: Math.round(box.width + 8), height: Math.round(box.height + 8) };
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

  // A click on the space inside the code span: the gap caret, drawn.
  const space = await charBox('npm run', 3);
  assert.ok(space, 'the code span is on the page');
  await page.mouse.click(space.x, space.y);
  await page.waitForTimeout(300);
  const inCode = await caret();
  assert.ok(inCode && inCode.focused, 'a click on a space in a code span opens the edit there');
  assert.ok(await amberAround(space) > 0.6, 'the caret shows on the screen');
  assert.deepEqual([inCode.block, inCode.drawn, inCode.native], [true, true, 'rgba(0, 0, 0, 0)'],
    'the gap caret over the code\'s grey is drawn, the native one hidden');
  assert.ok(inCode.after, 'the drawn block is there');
  for (const side of ['left', 'top', 'width', 'height']) {
    assert.ok(Math.abs(inCode.after[side] - space[side]) <= 1,
      `the drawn block covers the space (${side}: ${inCode.after[side]} vs ${space[side]})`);
  }
  console.log('PASS a click on a space in a code span shows the block caret over the code\'s grey');

  await page.keyboard.type('x');
  await page.waitForTimeout(150);
  const typed = await caret();
  assert.deepEqual([typed.block, typed.drawn], [false, false], 'the first key returns the bar');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);

  // On the space just after the span too: the native one starts under it.
  const next = await charBox(' before', 0);
  await page.mouse.click(next.x, next.y);
  await page.waitForTimeout(300);
  const after = await caret();
  assert.deepEqual([after.block, after.drawn], [true, true], 'just after the code span the block is drawn');
  for (const side of ['left', 'top', 'width', 'height']) {
    assert.ok(Math.abs(after.after[side] - next[side]) <= 1, `over the space there (${side}: ${after.after[side]} vs ${next[side]})`);
  }
  assert.ok(await amberAround(next) > 0.6, 'and it shows on the screen');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  console.log('PASS so does one on the space just after the code span');

  // On the page's own space the native block stays.
  const plain = await charBox(' push', 0);
  await page.mouse.click(plain.x, plain.y);
  await page.waitForTimeout(300);
  const onPage = await caret();
  assert.deepEqual([onPage.block, onPage.drawn], [true, false], 'on a plain space the block is the native one');
  assert.ok(await amberAround(plain) > 0.6, 'and it shows on the screen');
  await page.keyboard.press('Escape');
  console.log('PASS on the page\'s own space the block caret is the native one');

  assert.deepEqual(errors, [], 'no renderer errors');
} finally {
  await app.close();
}
