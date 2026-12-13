// End-to-end: an edit in a table leaves it a table, while it is being made
// and once it is sent.
//
// A table's text includes the line breaks between its cells, which sit in the
// row, outside any cell. The caret after a cell's last word rested on one, so
// the word typed there became a child of the row, which the browser draws as
// one more cell: the table grew a column as you typed. Sent, a strike ending
// at a cell's end could not be put back on the page at all, and the table
// gave way to a box of its text, a cell to a line. An edit is its cell's:
// sent, it is that cell with its marks, and the seal is the cell's. The rules
// themselves are unit-tested in test/edit-marks.test.js and
// test/markdown-table-edit.test.js.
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
const SOURCE = [
  '# Table edit',
  '',
  'A paragraph before the table.',
  '',
  '| Name | Role | Notes |',
  '| --- | --- | --- |',
  '| Alice | Engineer | Works on the renderer and the layout code |',
  '| Bob | Designer | Owns the palette and the typography |',
  '',
  'A paragraph after the table.',
].join('\n');
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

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
    globalThis.__store = { version: 1, turn: 0, threads: [] };
    globalThis.__sent = [];
    for (const [channel, handler] of [
      ['read-markdown-file', () => ({ success: true, path: doc, content: source, mtimeMs: 1, size: source.length })],
      ['stat-markdown-file', () => ({ success: true, path: doc, mtimeMs: 1, size: source.length })],
      // A draft written as it rests stays on the page: this stub store holds none.
      ['md-sync-drafts', () => ({ success: true, ids: {} })],
      ['md-read-threads', () => ({ success: true, data: globalThis.__store })],
      ['md-runbook-preflight', () => ({ runbook: '/stub/agent-threads/md/user-intent.md' })],
      ['md-add-threads', (_event, payload) => {
        globalThis.__sent.push(...payload.threads);
        const s = globalThis.__store;
        globalThis.__store = { ...s, turn: s.turn + 1, threads: s.threads.concat(payload.threads.map((t, i) => ({
          id: `t-${s.turn + 1}-${i}`, anchor: t.anchor, anchor_status: 'ok',
          messages: [{ author: 'user', body: t.body, ts: Date.now(), turn: s.turn + 1 }],
        }))) };
        return { success: true, data: globalThis.__store };
      }],
    ]) {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, handler);
    }
  }, [DOC, SOURCE]);
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type(`echo ${DOC}`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url'));
  await showPages(app, page);
  await page.waitForSelector('.vb-shell.vb-md.open .md-viewer-body table');
  await page.waitForTimeout(600);
  // The terminal was given the three columns' width as the document opened,
  // and the shell drew its prompt again: output, which reads as the agent at
  // work for a moment (renderer.js, agent-working), and a sent cell's mark
  // breathes while it does. The mark is read at rest.
  await page.waitForFunction(() => !document.body.classList.contains('agent-working'), null, { timeout: 10_000 });

  // The left page's table: where it sits, its columns, anything in a row that
  // is not a cell, and the marks in the cell that held "Designer".
  const table = () => page.evaluate(() => {
    const el = document.querySelector('.primary .md-viewer-body table');
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const rows = [...el.querySelectorAll('tr')];
    const cell = rows[2].children[1];
    return {
      left: Math.round(rect.left),
      width: Math.round(rect.width),
      columns: [...rows[0].children].map((c) => Math.round(c.getBoundingClientRect().width)),
      strays: rows.flatMap((tr) => [...tr.children]).filter((c) => !/^T[DH]$/.test(c.tagName)).map((c) => c.outerHTML),
      cell: cell.innerHTML.replace(/ class="md-(pending|sent)-(del|ins)"| data-md-gap=""/g, ''),
      sealed: el.classList.contains('md-sealed'),
      cellSealed: cell.classList.contains('md-sealed'),
      cellMark: [cell.classList.contains('md-cell-sent'), (getComputedStyle(cell).backgroundImage.match(/rgba?\([^)]*\)/) || [''])[0], getComputedStyle(cell).boxShadow],
      sealedCells: el.querySelectorAll('td.md-sealed, th.md-sealed').length,
      columnWidths: rows.map((tr) => [...tr.children].map((c) => Math.round(c.getBoundingClientRect().width)).join()),
      height: Math.round(rect.height),
    };
  });
  // The box of a word in the left page's table, in page coordinates.
  const wordBox = (word) => page.evaluate((word) => {
    const walker = document.createTreeWalker(document.querySelector('.primary .md-viewer-body table'), NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const at = node.data.indexOf(word);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + word.length);
      const r = range.getBoundingClientRect();
      return { left: r.left, right: r.right, y: r.top + r.height / 2 };
    }
    return null;
  }, word);

  const before = await table();
  assert.deepEqual(before.strays, []);

  // Select a cell's only word and type over it.
  const word = await wordBox('Designer');
  await page.mouse.move(word.left + 2, word.y);
  await page.mouse.down();
  await page.mouse.move((word.left + word.right) / 2, word.y, { steps: 5 });
  await page.mouse.move(word.right - 2, word.y, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  await page.keyboard.press('Backspace');
  await page.keyboard.type('Artist');
  await page.waitForTimeout(300);
  const editing = await table();
  assert.deepEqual(editing.strays, [], 'the row holds only its cells while the word is typed');
  assert.equal(editing.cell, '<del>Designer</del><ins> Artist</ins>', 'the typed word is in the cell, after the one it replaces');
  assert.equal(editing.columns.length, 3);
  console.log('PASS a word typed over a cell\'s word stays in the cell');

  await page.keyboard.press(`${MOD}+Enter`);
  // Its thread waits as the cell's mark: its row is not shown until the cell is clicked.
  await page.waitForSelector('.md-thread-waiting-line', { state: 'attached' });
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.md-thread-waiting-line:visible').count(), 0, 'nothing rests under the table');
  const sent = await table();
  assert.ok(sent, 'the table is still on the page');
  assert.equal(await page.locator('.md-pending-diff.sent').count(), 0, 'no box of the table\'s text stands in for it');
  assert.deepEqual([sent.sealed, sent.cellSealed, sent.sealedCells], [false, true, 1], 'the edit\'s cell wears the sent edit\'s seal, and only it');
  assert.deepEqual(sent.cellMark, [true, 'rgb(100, 116, 139)', 'none'], 'the seal shows as a gray mark in the cell\'s corner, with no box round it');
  assert.deepEqual(sent.strays, [], 'the row holds only its cells');
  assert.equal(sent.cell, '<del>Designer</del><ins> Artist</ins>', 'the marks are back in their cell');
  assert.deepEqual([sent.left, sent.width], [before.left, before.width], 'the table keeps its place and width');
  assert.deepEqual([sent.columnWidths, sent.height], [editing.columnWidths, editing.height], 'the seal moves no cell: the table is drawn as it was while edited');
  const thread = (await app.evaluate(() => globalThis.__sent)).pop();
  assert.equal(thread.body, '[Edit]\n<del>Designer</del><ins> Artist</ins>\n[/Edit]', 'the edit sent is the cell\'s');
  assert.deepEqual([thread.anchor.snippet, thread.anchor.context, thread.anchor.column],
    ['Designer', 'Bob Designer Owns the palette and the typography', 'Role'], 'anchored as a quote from that cell is');
  console.log('PASS the sent edit shows in its cell of the table, which keeps its shape');

  assert.deepEqual(errors, [], 'no renderer errors');
} finally {
  await app.close();
}
