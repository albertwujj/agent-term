// The recap shade covers exactly the lines a page repeats, on both seams: the
// right page's top lines that the left page also shows (gutter), and the left
// page's top lines that the previous spread's right page showed (page turn).
// A line repeats when it is whole on both pages. Its shade ends between the
// last repeated line and the first fresh one, and a page that repeats nothing
// has none. A window too narrow for two pages has one, which turns by itself
// and shades what it repeats from the page before it the same way. Tables are the case at risk: their text is smaller than the body's,
// so one repeated table line is shorter than a body line.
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
const paragraphs = (from, n) => Array.from({ length: n }, (_, i) =>
  `Paragraph ${from + i} carries enough words to wrap onto a second line on either page size, so the document runs for several spreads.`).join('\n\n');
const table = (label, n) => '| Plain | AgentTerm |\n| --- | --- |\n' + Array.from({ length: n }, (_, i) =>
  `| **${label} ${i}** short label that wraps | Cell ${i} carries enough words to wrap across two or three lines in the right column of this table. |`).join('\n');
const SOURCE = ['# Recap shade', paragraphs(0, 6), table('Row', 24), paragraphs(6, 8), table('Item', 16), paragraphs(14, 6)].join('\n\n') + '\n';

const app = await launchElectron({ executablePath: ELECTRON_BIN, args: ['--no-sandbox', APP_DIR], timeout: 45_000 });
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.xterm-helper-textarea');
  await page.waitForTimeout(1200);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1500, height: 922 });
  await app.evaluate(({ ipcMain }, [doc, source]) => {
    for (const [channel, handler] of [
      ['read-markdown-file', () => ({ success: true, path: doc, content: source, mtimeMs: 1, size: source.length })],
      ['stat-markdown-file', () => ({ success: true, path: doc, mtimeMs: 1, size: source.length })],
      // A draft written as it rests stays on the page: this stub store holds none.
      ['md-sync-drafts', () => ({ success: true, ids: {} })],
      ['md-read-threads', () => ({ success: true, data: { threads: [] } })],
    ]) { ipcMain.removeHandler(channel); ipcMain.handle(channel, handler); }
  }, [DOC, SOURCE]);
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type(`echo ${DOC}`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url'));
  await showPages(app, page);
  await page.waitForFunction(() => {
    const h = document.querySelector('.vb-shell.vb-md.open .md-viewer-body h1');
    return h && h.textContent.includes('Recap shade');
  }, null, { timeout: 10_000 });
  await page.waitForTimeout(300);

  // Each page's whole lines, keyed by text node and line fragment (the two
  // article copies lay out alike), with the page's shade.
  const readSpread = () => page.evaluate(() => {
    const panes = [...document.querySelectorAll('.vb-shell.vb-md .md-spread-pane')];
    return panes.map((pane) => {
      const viewport = pane.querySelector('.md-page-viewport');
      const vp = viewport.getBoundingClientRect();
      const article = viewport.querySelector('.md-viewer-body');
      const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
      const lines = [];
      for (let node = walker.nextNode(), n = 0; node; node = walker.nextNode(), n++) {
        if (!node.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        [...range.getClientRects()].forEach((r, i) => {
          if (r.height > 0 && r.top >= vp.top - 0.5 && r.bottom <= vp.bottom + 0.5) {
            lines.push({ key: `${n}:${i}`, top: r.top, bottom: r.bottom, inTable: !!node.parentElement.closest('table'), text: node.textContent.slice(0, 24) });
          }
        });
      }
      const veil = pane.querySelector('.md-recap-veil');
      const shown = getComputedStyle(veil).display !== 'none';
      return { lines, shade: shown ? veil.getBoundingClientRect().bottom : null };
    });
  });

  // The shade covers the lines this page shares with the page before it, and
  // only those.
  function checkSeam(label, before, after) {
    const seen = new Set(before.lines.map((l) => l.key));
    const repeated = after.lines.filter((l) => seen.has(l.key));
    const fresh = after.lines.filter((l) => !seen.has(l.key));
    if (!repeated.length) {
      assert.equal(after.shade, null, `${label}: nothing repeated, so no shade`);
      return null;
    }
    const lastRepeat = Math.max(...repeated.map((l) => l.bottom));
    const firstFresh = Math.min(...fresh.map((l) => l.top));
    const detail = `${label}: repeats ${JSON.stringify(repeated.map((l) => l.text))}, shade to ${after.shade}, last repeat ends ${lastRepeat}, fresh starts ${firstFresh}`;
    assert.notEqual(after.shade, null, `${detail}: the repeat is shaded`);
    assert.ok(after.shade >= lastRepeat - 0.5, `${detail}: the shade covers the repeat`);
    assert.ok(after.shade <= firstFresh + 0.5, `${detail}: the shade stops above fresh text`);
    return repeated;
  }

  let tableRepeats = 0;
  let seams = 0;
  // Laptop heights, and a monitor's wider and taller pages.
  for (const [width, height] of [[1500, 922], [1500, 870], [1500, 990], [1500, 820], [2560, 1440]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(400);
    const box = await page.locator('.vb-shell.vb-md .md-spread-layout').boundingBox();
    // Back to the first spread.
    await page.mouse.move(box.x + box.width / 2, box.y + 100);
    for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, -400); await page.waitForTimeout(120); }
    await page.waitForTimeout(450);
    let previous = null;
    for (let s = 1; s <= 12; s++) {
      const [left, right] = await readSpread();
      if (previous) {
        const flipRepeat = checkSeam(`${width}x${height} spread ${s} left page`, previous[1], left);
        if (flipRepeat && flipRepeat.every((l) => l.inTable)) tableRepeats++;
        seams++;
      }
      const gutterRepeat = checkSeam(`${width}x${height} spread ${s} right page`, left, right);
      if (gutterRepeat && gutterRepeat.every((l) => l.inTable)) tableRepeats++;
      seams++;
      previous = [left, right];
      await page.mouse.move(box.x + box.width / 2, box.y + 100);
      await page.mouse.wheel(0, 400);
      await page.waitForTimeout(450);
      const [nextLeft] = await readSpread();
      if (nextLeft.lines[0]?.key === left.lines[0]?.key) break; // the final spread
    }
  }
  assert.ok(tableRepeats > 0, `some seam repeats table lines only (${seams} seams checked)`);
  console.log(`PASS ${seams} seams shade exactly their repeat, ${tableRepeats} of them repeating table lines`);

  // One page: a window whose two pages would each hold a line shorter than
  // the least the document is read at.
  let oneSeams = 0;
  for (const [width, height] of [[1100, 870], [1100, 700]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(500);
    const shown = await page.evaluate(() => [...document.querySelectorAll('.vb-shell.vb-md .md-spread-pane')]
      .filter((pane) => pane.getBoundingClientRect().height > 0).map((pane) => pane.className));
    assert.deepEqual(shown, ['md-spread-pane primary'], `${width}x${height}: one page`);
    const box = await page.locator('.vb-shell.vb-md .md-spread-layout').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 100);
    for (let i = 0; i < 24; i++) { await page.mouse.wheel(0, -400); await page.waitForTimeout(120); }
    await page.waitForTimeout(450);
    const tops = [];
    let previous = null;
    for (let p = 1; p <= 24; p++) {
      const [current] = await readSpread();
      tops.push(current.lines[0]?.key);
      if (previous) {
        checkSeam(`${width}x${height} page ${p}`, previous, current);
        oneSeams++;
      }
      previous = current;
      await page.mouse.move(box.x + box.width / 2, box.y + 100);
      await page.mouse.wheel(0, 400);
      await page.waitForTimeout(450);
      const [next] = await readSpread();
      if (next.lines[0]?.key === current.lines[0]?.key) break; // the last page
    }
    assert.ok(tops.length > 3, `${width}x${height}: the document runs for pages (${tops.length})`);
    // A turn back is the page before.
    for (let p = tops.length - 2; p >= Math.max(0, tops.length - 4); p--) {
      await page.mouse.wheel(0, -400);
      await page.waitForTimeout(450);
      const [current] = await readSpread();
      assert.equal(current.lines[0]?.key, tops[p], `${width}x${height}: back to page ${p + 1}`);
    }
  }
  console.log(`PASS one page: ${oneSeams} turns shade exactly their repeat, and a turn back is the page before`);
  assert.deepEqual(errors, []);
} finally {
  await app.close();
}
