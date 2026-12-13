// The bar's spread count follows the turns: each turn forward adds one to the
// current spread and leaves the total alone, the final spread reads N / N and a
// turn past it changes nothing, turning back returns to 1. The total is per page
// size (golden holds less than full), and a document that fits one spread shows
// no count.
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
const LONG = '# Spread count\n\n' + Array.from({ length: 90 }, (_, i) =>
  `Paragraph ${i} carries enough words to wrap onto a second line on either page size, so the document runs for several spreads.`).join('\n\n');
const SHORT = '# Short\n\nOne paragraph, well inside a single spread.';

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

  const first = await readCount();
  assert.equal(first.hidden, false, 'a document longer than a spread shows its count');
  assert.equal(first.current, 1);
  assert.ok(first.total >= 3, `the long document takes several spreads: ${JSON.stringify(first)}`);

  for (let i = 1; i < first.total; i++) {
    const { after } = await turn(1);
    assert.deepEqual(after, { hidden: false, current: i + 1, total: first.total }, `turn ${i} forward`);
  }
  const past = await turn(1);
  assert.deepEqual(past.after, past.before, 'a turn past the final spread changes nothing');
  for (let i = first.total - 1; i >= 1; i--) {
    const { after } = await turn(-1);
    assert.deepEqual(after, { hidden: false, current: i, total: first.total }, `turn back to ${i}`);
  }
  console.log(`PASS golden: turns count 1 → ${first.total} and back`);

  await size(true);
  const full = await readCount();
  assert.equal(full.current, 1, 'the resize keeps the reading position');
  assert.ok(full.total < first.total, `a taller page takes fewer spreads: golden ${first.total}, full ${full.total}`);
  console.log(`PASS full: ${full.total} spreads against golden's ${first.total}`);

  await serve(SHORT, 2);
  await open('Short');
  assert.equal((await readCount()).hidden, true, 'a document that fits one spread shows no count');
  console.log('PASS a one-spread document shows no count');

  assert.deepEqual(errors, []);
} finally {
  await app.close();
}
