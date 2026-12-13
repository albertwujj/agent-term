// Wheel input turns spreads the way each device means it, in the real app: a
// mouse-wheel notch turns one spread however slowly the wheel rolls (macOS
// sends 4px for a slow notch; Windows 100px, 33px at one line per notch, or a
// page with "one screen at a time"); a trackpad swipe with its momentum turns
// once; a resting finger's 1px twitches turn nothing. Turns are read off the
// bar's spread count.
import assert from 'node:assert/strict';
import { launchElectron } from './electron.mjs';
import { showPages } from './view-switch.mjs';
import * as path from 'node:path';
import * as url from 'node:url';

const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const ELECTRON_BIN = process.platform === 'darwin'
  ? path.join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  : path.join(APP_DIR, 'node_modules/electron/dist/electron');
const DOC = path.join(APP_DIR, 'test/fixtures/md-viewer-test.md');
const LONG = '# Spread count\n\n' + Array.from({ length: 300 }, (_, i) =>
  `Paragraph ${i} carries enough words to wrap onto a second line on either page size, so the document runs for several spreads.`).join('\n\n');

const app = await launchElectron({ executablePath: ELECTRON_BIN, args: ['--no-sandbox', APP_DIR], timeout: 45_000 });
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.xterm-helper-textarea');
  await page.waitForTimeout(1200);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1500, height: 922 });

  async function serve(source, mtimeMs) {
    await app.evaluate(({ ipcMain }, [doc, source, mtimeMs]) => {
      for (const [channel, handler] of [
        ['read-markdown-file', () => ({ success: true, path: doc, content: source, mtimeMs, size: source.length })],
        ['stat-markdown-file', () => ({ success: true, path: doc, mtimeMs, size: source.length })],
        // A draft written as it rests stays on the page: this stub store holds none.
        ['md-sync-drafts', () => ({ success: true, ids: {} })],
        ['md-read-threads', () => ({ success: true, data: { threads: [] } })],
      ]) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, handler);
      }
    }, [DOC, source, mtimeMs]);
  }
  async function open(heading) {
    if (await page.locator('.vb-shell.vb-md.open .vb-close').count()) {
      await page.locator('.vb-shell.vb-md .vb-close').dispatchEvent('click');
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url'));
    await showPages(app, page);
    await page.waitForFunction((heading) => {
      const h = document.querySelector('.vb-shell.vb-md.open .md-viewer-body h1');
      return h && h.textContent.includes(heading);
    }, heading, { timeout: 10_000 });
    await page.waitForTimeout(300);
  }
  async function size(full) {
    if (await page.locator('.vb-shell.vb-md').evaluate((el) => el.classList.contains('vb-full')) !== full) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('viewer-shortcut', 'size'));
    }
    await page.waitForFunction((full) => {
      const band = document.querySelector('.vb-shell.vb-md.open');
      if (!band || band.classList.contains('vb-full') !== full) return false;
      const target = parseFloat(band.style.getPropertyValue('--vb-open-h'));
      return target > 0 && Math.abs(band.getBoundingClientRect().height - target) < 0.5;
    }, full, { polling: 50, timeout: 5000 });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  }
  const readCount = () => page.locator('.vb-shell.vb-md .md-spread-count').evaluate((el) => {
    const m = /^(\d+) \/ (\d+)$/.exec(el.textContent);
    return { hidden: el.hidden, current: m ? Number(m[1]) : null, total: m ? Number(m[2]) : null };
  });
  // One wheel push is one turn; the gap after it outlasts the wheel's gesture window.
  async function turn(direction) {
    const before = await readCount();
    const box = await page.locator('.vb-shell.vb-md .md-spread-layout').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 400 * direction);
    await page.waitForTimeout(450);
    return { before, after: await readCount() };
  }

  await serve(LONG, 1);
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type(`echo ${DOC}`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  await open('Spread count');
  await size(false);
  assert.ok((await readCount()).total >= 14, 'the document has room for every case below');

  // Dispatch exact deltas at real timing: [delayBeforeMs, deltaY, deltaMode].
  async function wheelSeries(series) {
    const before = (await readCount()).current;
    await page.evaluate(async (series) => {
      const el = document.querySelector('.vb-shell.vb-md .md-spread-layout');
      for (const [wait, deltaY, deltaMode] of series) {
        if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
        el.dispatchEvent(new WheelEvent('wheel', { deltaY, deltaMode: deltaMode || 0, bubbles: true, cancelable: true }));
      }
    }, series);
    await page.waitForTimeout(400);
    return (await readCount()).current - before;
  }
  const MAC_SLOW_NOTCH = 4.000244140625;
  const notches = (n, gap, delta, mode = 0) => Array.from({ length: n }, (_, i) => [i ? gap : 0, delta, mode]);

  assert.equal(await wheelSeries(notches(3, 400, MAC_SLOW_NOTCH)), 3, 'macOS slow notches: one spread each');
  console.log('PASS macOS slow notches turn one spread each');
  assert.equal(await wheelSeries(notches(3, 150, MAC_SLOW_NOTCH)), 3, 'macOS steady roll: one spread each');
  console.log('PASS a steady roll turns one spread per notch');
  assert.equal(await wheelSeries(notches(2, 400, -MAC_SLOW_NOTCH)), -2, 'notches back turn back');
  console.log('PASS notches back turn back');
  assert.equal(await wheelSeries(notches(2, 400, 100)), 2, 'Windows notch (100px): one spread each');
  assert.equal(await wheelSeries(notches(2, 400, 100 / 3)), 2, 'Windows one-line notch (33px): one spread each');
  assert.equal(await wheelSeries([[0, 1, 2], [400, 1, 2], [400, -1, 2]]), 1, 'Windows page-mode notches: +1 +1 -1');
  console.log('PASS Windows notches (100px, 33px, page mode) turn one spread each');
  const swipe = [2, 4, 8, 14, 22, 30, 34, ...Array.from({ length: 40 }, (_, i) => Math.max(1, Math.round(32 * 0.93 ** i)))];
  assert.equal(await wheelSeries(swipe.map((d, i) => [i ? 12 : 0, d])), 1, 'a trackpad swipe with momentum turns once');
  console.log('PASS a trackpad swipe with its momentum turns once');
  assert.equal(await wheelSeries(notches(3, 400, 1)), 0, 'resting-finger twitches turn nothing');
  console.log('PASS 1px twitches turn nothing');

  // Real input through Chromium's own wheel pipeline, slow notches.
  const box = await page.locator('.vb-shell.vb-md .md-spread-layout').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const before = (await readCount()).current;
  for (let i = 0; i < 2; i++) { await page.mouse.wheel(0, 4); await page.waitForTimeout(400); }
  assert.equal((await readCount()).current - before, 2, 'real slow wheel notches turn one spread each');
  console.log('PASS real slow wheel input turns one spread per notch');

  assert.deepEqual(errors, []);
} finally {
  await app.close();
}
