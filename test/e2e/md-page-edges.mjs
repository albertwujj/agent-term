// A page ends cleanly: nothing that crosses its bottom edge shows there
// without its text. An inline code chip's background rises above its letters,
// and a code block, table row or quote has a box of its own above its first
// line; a page that ended at the letters of the line leaving it kept a sliver
// of that chip, or the empty top of that box, under its last line.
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
const chunk = (i) => [
  `Paragraph ${i} names \`inline-code-${i}\` and \`another.chip\` and wraps onto a second line with \`more\` code chips in it so they land on page edges.`,
  '```\nnpm run build\nnpm run test:all\nnpm run test:e2e\n```',
  `| Key | Meaning |\n| --- | --- |\n| \`a${i}\` | A cell that wraps across two lines in the right column of a small table. |\n| \`b${i}\` | Another row. |`,
  `> A quote ${i} that runs long enough to wrap onto a second line in the column.`,
].join('\n\n');
const SOURCE = '# Page edges\n\n' + Array.from({ length: 14 }, (_, i) => chunk(i)).join('\n\n') + '\n';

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
    return h && h.textContent.includes('Page edges');
  }, null, { timeout: 10_000 });
  await page.waitForTimeout(300);

  // Every chip, code block, table row and quote crossing a page's bottom edge,
  // with whether any of its text shows on that page.
  const readEdges = () => page.evaluate(() => {
    const crossing = [];
    for (const [side, pane] of [...document.querySelectorAll('.vb-shell.vb-md .md-spread-pane')].entries()) {
      const vp = pane.querySelector('.md-page-viewport').getBoundingClientRect();
      const textShows = (el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!node.textContent.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const r of range.getClientRects()) {
            if (r.height && r.top >= vp.top - 0.5 && r.bottom <= vp.bottom + 0.5) return true;
          }
        }
        return false;
      };
      for (const el of pane.querySelectorAll('.md-viewer-body :is(pre, tr, blockquote, :not(pre) > code)')) {
        for (const r of el.getClientRects()) {
          if (r.top < vp.bottom - 0.5 && r.bottom > vp.bottom + 0.5) {
            crossing.push({ page: side ? 'right' : 'left', tag: el.tagName, text: el.textContent.trim().slice(0, 20), shows: +(vp.bottom - r.top).toFixed(1), textShows: textShows(el) });
          }
        }
      }
    }
    return crossing;
  });

  let edges = 0;
  for (const [width, height] of [[1500, 922], [1500, 870], [1500, 990], [1280, 828], [2560, 1440]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(400);
    const box = await page.locator('.vb-shell.vb-md .md-spread-layout').boundingBox();
    // Back to the first spread.
    await page.mouse.move(box.x + box.width / 2, box.y + 100);
    for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, -400); await page.waitForTimeout(100); }
    await page.waitForTimeout(450);
    let previousCount = null;
    for (let s = 1; s <= 12; s++) {
      const crossing = await readEdges();
      const empty = crossing.filter((c) => !c.textShows);
      assert.deepEqual(empty, [], `${width}x${height} spread ${s}: a box shows at the page bottom without its text`);
      edges += 2;
      const count = await page.locator('.vb-shell.vb-md .md-spread-count').textContent();
      if (count === previousCount || /^(\d+) \/ \1$/.test(count)) break; // the final spread
      previousCount = count;
      await page.mouse.wheel(0, 400);
      await page.waitForTimeout(450);
    }
  }
  console.log(`PASS ${edges} page bottoms end cleanly`);
  assert.deepEqual(errors, []);
} finally {
  await app.close();
}
