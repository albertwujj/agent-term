// A thread that needs the user, longer than a page, reads whole and folds away.
// Its card had no fold (only a waiting or resolved card did), so it could not
// be put aside. And a page ended above any card its bottom edge cut, on the
// assumption that the card would be seated whole on the next page: one taller
// than a page is seated nowhere, so its first part, down to the next page's
// top, was on no page at all.
import assert from 'node:assert/strict';
import { launchElectron } from './electron.mjs';
import * as path from 'node:path';
import * as url from 'node:url';

const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const ELECTRON_BIN = process.platform === 'darwin'
  ? path.join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  : path.join(APP_DIR, 'node_modules/electron/dist/electron');
const DOC = path.join(APP_DIR, 'test/fixtures/md-viewer-test.md');
const paragraph = (i) => `Paragraph ${i} carries enough ordinary text to wrap across a couple of lines in the page.`;
const SOURCE = ['# Fold a long thread', '', paragraph(0), '', paragraph(1), '',
  '1. **The first point carries the thread.** It sits in the middle of the left page.',
  '2. The second point follows the thread.',
  '', ...Array.from({ length: 40 }, (_, i) => `${paragraph(i + 2)}\n`)].join('\n');
const answer = (paragraphs) => Array.from({ length: paragraphs }, (_, i) =>
  `Answer paragraph ${i + 1}. ${'The agent answer runs long enough to make the card taller than a page. '.repeat(5)}`).join('\n\n');
const THREADS = [{
  id: 'tall-thread',
  anchor: { snippet: 'The first point carries the thread.', context: '', wholeBlock: false, heading: 'Fold a long thread' },
  messages: [
    { author: 'user', body: 'Is this the right parameter?', ts: 1, turn: 1 },
    { author: 'agent', body: answer(3), ts: 2 },
    { author: 'user', body: 'Then should it be an argument?', ts: 3, turn: 2 },
    { author: 'agent', body: `${answer(10)}\n\nThat is how the point reads now.`, ts: 4 },
  ],
}];
// Answered, the thread rests as its line, and opens into its card.
const CARD = '.md-thread-card.resolved';
const ROW = '.md-thread-resolved-line';

const app = await launchElectron({ executablePath: ELECTRON_BIN, args: ['--no-sandbox', APP_DIR], timeout: 45_000 });
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.xterm-helper-textarea');
  await page.waitForTimeout(1200);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  await app.evaluate(({ BrowserWindow, ipcMain }, [doc, source, threads]) => {
    BrowserWindow.getAllWindows()[0].setSize(1500, 950);
    for (const [channel, handler] of [
      ['read-markdown-file', () => ({ success: true, path: doc, content: source, mtimeMs: 1, size: source.length })],
      ['stat-markdown-file', () => ({ success: true, path: doc, mtimeMs: 1, size: source.length })],
      // A draft written as it rests stays on the page: this stub store holds none.
      ['md-sync-drafts', () => ({ success: true, ids: {} })],
      ['md-read-threads', () => ({ success: true, data: { threads } })],
    ]) {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, handler);
    }
  }, [DOC, SOURCE, THREADS]);
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type(`echo ${DOC}`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url'));
  await page.waitForSelector('.vb-shell.vb-md.open .md-viewer-body h1');
  await page.waitForSelector(ROW);
  await page.waitForTimeout(500);
  const firstRow = await page.evaluate((sel) => {
    for (const el of document.querySelectorAll(sel)) {
      const rect = el.getBoundingClientRect();
      const x = rect.left + 20, y = rect.top + rect.height / 2;
      if (rect.width && el.contains(document.elementFromPoint(x, y))) return { x, y };
    }
    return null;
  }, ROW);
  assert.ok(firstRow, 'the answered thread rests as its line, on a page');
  await page.mouse.click(firstRow.x, firstRow.y);
  await page.waitForSelector(CARD);
  await page.waitForTimeout(500);

  // Both pages hold a copy of the card, each a window on it. What the left
  // page shows of the card down to its bottom edge, and where the right page
  // picks it up: a gap between the two is card text on no page.
  const seam = await page.evaluate((sel) => {
    const at = (side) => {
      const card = document.querySelector(`.${side} ${sel}`);
      const view = card.closest('.md-page-viewport').getBoundingClientRect();
      const rect = card.getBoundingClientRect();
      return { shownTo: view.bottom - rect.top, shownFrom: view.top - rect.top, height: rect.height, page: view.height };
    };
    const left = at('primary');
    const right = at('secondary');
    return { leftShowsTo: left.shownTo, rightShowsFrom: right.shownFrom, cardHeight: left.height, pageHeight: right.page };
  }, CARD);
  assert.ok(seam.cardHeight > seam.pageHeight, `the card is taller than a page: ${JSON.stringify(seam)}`);
  assert.ok(seam.leftShowsTo > 100, `the card begins under its block, on the left page: ${JSON.stringify(seam)}`);
  assert.ok(seam.rightShowsFrom <= seam.leftShowsTo + 1,
    `the right page picks the card up where the left page left it: ${JSON.stringify(seam)}`);

  // A point of the element that is really on screen, in whichever page copy
  // shows it, off its buttons; null when neither page shows it.
  const shownPoint = (selector) => page.evaluate((sel) => {
    for (const el of document.querySelectorAll(sel)) {
      const view = el.closest('.md-page-viewport')?.getBoundingClientRect();
      if (!view) continue;
      const rect = el.getBoundingClientRect();
      const top = Math.max(rect.top, view.top);
      const bottom = Math.min(rect.bottom, view.bottom);
      if (bottom - top < 8) continue;
      for (const part of [0.5, 0.25, 0.75]) {
        const x = rect.left + Math.min(120, rect.width / 2);
        const y = top + (bottom - top) * part;
        const hit = document.elementFromPoint(x, y);
        if (hit && el.contains(hit) && !hit.closest('button')) return { x, y };
      }
    }
    return null;
  }, selector);
  const clickShown = async (selector, what) => {
    const point = await shownPoint(selector);
    assert.ok(point, `${what} is on a page`);
    await page.mouse.click(point.x, point.y);
    await page.waitForTimeout(500);
  };
  const count = (selector) => page.locator(selector).count();

  await clickShown(CARD, 'the card');
  assert.equal(await count(CARD), 0, 'a click folds the card');
  assert.equal(await count(ROW), 2, 'to its row, in both page copies');
  assert.ok(await shownPoint(ROW), 'the row is on a page');

  await clickShown(ROW, 'the row');
  assert.equal(await count(CARD), 2, 'a click on the row opens the card again');
  assert.equal(await count(ROW), 0);

  // Turn until the left page begins inside the card, then fold it from there:
  // the row is where the card began, a page back.
  const center = await page.locator('.primary .md-page-viewport').evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  const leftPageBeginsInCard = () => page.evaluate((sel) => {
    const card = document.querySelector(`.primary ${sel}`);
    const view = card.closest('.md-page-viewport').getBoundingClientRect();
    const rect = card.getBoundingClientRect();
    return rect.top < view.top - 40 && rect.bottom > view.top + 40;
  }, CARD);
  for (let turns = 0; turns < 6 && !(await leftPageBeginsInCard()); turns++) {
    await page.mouse.move(center.x, center.y);
    await page.mouse.wheel(0, 120);
    await page.waitForTimeout(600);
  }
  assert.equal(await leftPageBeginsInCard(), true, 'a page turn lands inside the card');
  await clickShown(CARD, 'the card');
  assert.equal(await count(CARD), 0, 'the card folds from a later page of it');
  assert.ok(await shownPoint(ROW), 'and the spread turns to its row');

  assert.deepEqual(errors, []);
  console.log('md fold tall card: ok');
} finally {
  await app.close();
}
