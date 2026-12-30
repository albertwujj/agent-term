// End-to-end: in a table, a click points at one cell.
//
// A table is one block, and every click in it used to take the whole table:
// a word armed all of it for a comment that quoted all of it, the start of a
// cell's first word opened an edit in the cell before, only the table's last
// cell had an end to add a word at (drawn as a strip under the table), and an
// empty cell could not be entered. Now a comment is about the clicked cell, a
// caret opens at the end of any cell and in an empty one, and words typed
// into an empty cell are still in it once the edit is sent. The edit is the
// cell's too: each edited cell has its own note and is sent as its own
// thread, sealing only that cell. What is said about a cell is shown at the
// cell: its corner mark at rest, and under its row when the cell is clicked.
// The rules are unit-tested in test/click-gap.test.js,
// test/markdown-table-cells.test.js and test/markdown-table-edit.test.js.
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
  '# Table cells',
  '',
  'A paragraph before the table.',
  '',
  '| Name | Role | Notes | Decision |',
  '| --- | --- | --- | --- |',
  '| Alice | Engineer | Works on the renderer and the layout code | Yes |',
  '| Bob | Designer | Owns the palette and the typography |  |',
  '| Carol |  | Keeps the schedule and the budget | Yes |',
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
          // An edit's note is the thread's second message, as the store keeps it.
          messages: [{ author: 'user', body: t.body, ts: Date.now(), turn: s.turn + 1 }]
            .concat(t.note ? [{ author: 'user', body: t.note, ts: Date.now(), turn: s.turn + 1 }] : []),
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

  // A point in cell (row, col) of the left page's table: on the near or far
  // half ('start', 'word') of its first letter, on the near half of its last
  // ('end'), just after its text, or at its middle
  // (an empty cell has only a middle).
  const point = (row, col, where) => page.evaluate(([row, col, where]) => {
    const cell = document.querySelector('.primary .md-viewer-body table').querySelectorAll('tr')[row].children[col];
    const box = cell.getBoundingClientRect();
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let n;
    while ((n = walker.nextNode())) if (n.data.trim()) nodes.push(n);
    if (where === 'middle' || !nodes.length) return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    const letter = (node, k) => {
      const range = document.createRange();
      range.setStart(node, k);
      range.setEnd(node, k + 1);
      return range.getBoundingClientRect();
    };
    const first = letter(nodes[0], nodes[0].data.search(/\S/));
    const lastNode = nodes[nodes.length - 1];
    const last = letter(lastNode, lastNode.data.search(/\S\s*$/));
    const y = last.top + last.height / 2;
    if (where === 'start') return { x: first.left + first.width * 0.25, y: first.top + first.height / 2 };
    if (where === 'word') return { x: first.left + first.width * 0.75, y: first.top + first.height / 2 };
    if (where === 'end') return { x: last.left + last.width * 0.75, y };
    if (where === 'after') return { x: last.right + 4, y };
    if (where === 'blank') return { x: box.right - 5, y };
    throw new Error(where);
  }, [row, col, where]);
  const hover = async (row, col, where) => {
    const p = await point(row, col, where);
    await page.mouse.move(p.x, p.y);
    await page.waitForTimeout(150);
    return page.evaluate(() => !!document.querySelector('.md-spread-layout.md-gap-hover'));
  };
  const click = async (row, col, where) => {
    const p = await point(row, col, where);
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(300);
  };
  // The left page's table: where the caret is, what wears the comment wash,
  // each cell's marks, and anything in a row that is not a cell.
  const table = () => page.evaluate(() => {
    const el = document.querySelector('.primary .md-viewer-body table');
    const rows = [...el.querySelectorAll('tr')];
    const place = (cell) => (cell ? `${rows.indexOf(cell.parentElement)},${[...cell.parentElement.children].indexOf(cell)}` : null);
    const sel = getSelection();
    const node = sel.rangeCount ? sel.getRangeAt(0).startContainer : null;
    const caretEl = node && (node.nodeType === 3 ? node.parentElement : node);
    const rect = el.getBoundingClientRect();
    const after = getComputedStyle(el, '::after');
    const caretBox = after.content !== 'none' && after.position === 'absolute'
      ? { x: rect.left + el.clientLeft + parseFloat(after.left), y: rect.top + el.clientTop + parseFloat(after.top), w: parseFloat(after.width), h: parseFloat(after.height) }
      : null;
    const cellAtCaretBox = caretBox && rows.flatMap((tr) => [...tr.children]).find((c) => {
      const b = c.getBoundingClientRect();
      return caretBox.x >= b.left && caretBox.x + caretBox.w <= b.right + 1 && caretBox.y >= b.top && caretBox.y + caretBox.h <= b.bottom + 1;
    });
    return {
      editing: el.classList.contains('md-rendered-editing'),
      sealed: el.classList.contains('md-sealed'),
      sealedCells: [...el.querySelectorAll('td.md-sealed, th.md-sealed')].map(place),
      // The cells that wear a corner mark: which, queued or sent, its colour as
      // drawn, what it says, and any box round the cell.
      marks: [...el.querySelectorAll('.md-cell-waiting, .md-cell-sent')].map((c) => [
        place(c), c.classList.contains('md-cell-waiting') ? 'queued' : 'sent',
        (getComputedStyle(c).backgroundImage.match(/rgba?\([^)]*\)/) || [''])[0], c.title, getComputedStyle(c).boxShadow,
      ]),
      notes: [...document.querySelectorAll('.primary .md-pending-note-mark')]
        .map((row) => [(row.querySelector('.md-anno-cell') || {}).textContent || '', row.querySelector('.md-anno-text').textContent]),
      strip: (() => {
        const strip = document.querySelector('.md-editing-strip');
        return strip ? [strip.querySelector('.md-editing-cell') ? strip.querySelector('.md-editing-cell').textContent : '', strip.querySelector('textarea').value] : null;
      })(),
      height: Math.round(rect.height),
      caret: el.classList.contains('md-rendered-editing') && caretEl ? place(caretEl.closest('td, th')) : null,
      drawnCaret: place(cellAtCaretBox),
      washed: [...document.querySelectorAll('.primary .md-viewer-body .md-comment-target-active')].map((w) => (w.tagName === 'TABLE' ? 'table' : place(w))),
      cells: rows.map((tr) => [...tr.children].map((c) => c.innerHTML.replace(/ class="md-(pending|sent)-(del|ins)"| data-md-gap=""/g, ''))),
      strays: rows.flatMap((tr) => [...tr.children]).filter((c) => !/^T[DH]$/.test(c.tagName)).map((c) => c.outerHTML),
    };
  });

  const before = await table();

  // --- a word, a cell's blank part, a header: each arms its own cell ---
  assert.equal(await hover(2, 1, 'word'), false, 'no edit caret shows over a cell\'s first word');
  await click(2, 1, 'word');
  let now = await table();
  assert.deepEqual([now.editing, now.washed], [false, ['2,1']], 'a click on a cell\'s first word arms that cell');
  await click(1, 1, 'blank');
  assert.deepEqual((await table()).washed, ['1,1'], 'the blank part of a cell arms it');
  await click(0, 3, 'word');
  assert.deepEqual((await table()).washed, ['0,3'], 'a header cell is armed the same way');
  console.log('PASS a click arms the one cell it is in');

  // --- the start of a cell is its own, never the end of the cell before it ---
  assert.equal(await hover(2, 1, 'start'), true, 'the edit caret shows over the start of a cell');
  await click(2, 1, 'start');
  now = await table();
  assert.deepEqual([now.editing, now.caret], [true, '2,1'], 'a click there opens the edit in that cell');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  assert.deepEqual((await table()).cells, before.cells, 'and Esc leaves the table as it was');
  console.log('PASS a click on the start of a cell opens that cell');

  // --- the comment is about that cell ---
  await click(3, 3, 'word'); // the second "Yes" of the Decision column
  await page.keyboard.type('should be No');
  await page.waitForTimeout(300);
  now = await table();
  assert.deepEqual(now.washed, ['3,3'], 'the cell keeps its wash while its comment is written');
  // What lies under a row of the left page's table: each note's kind and
  // cell, and whether it is inside its cell's row, below the cell's words,
  // and no wider than the table.
  const underRows = () => page.evaluate(() => {
    const el = document.querySelector('.primary .md-viewer-body table');
    const within = el.getBoundingClientRect();
    return [...document.querySelectorAll('.primary .md-in-gap')].map((note) => {
      const [row, col] = note.getAttribute('data-md-cell').split(',').map(Number);
      const cell = el.querySelectorAll('tr')[row].children[col].getBoundingClientRect();
      const box = note.getBoundingClientRect();
      const kind = ['md-comment-card', 'md-queued-comment-mark', 'md-pending-note-mark', 'md-thread-waiting-line', 'md-thread-card']
        .find((name) => note.classList.contains(name)).replace(/^md-/, '');
      const placed = box.height > 0 && box.top > cell.top + 20 && box.bottom <= cell.bottom
        && box.left >= within.left - 1 && box.right <= within.right + 1
        && (Math.abs(box.left - cell.left) <= 1 || box.right <= cell.right);
      return `${kind}@${row},${col}${placed ? '' : ' misplaced'}`;
    });
  });
  // Both pages lay the document alike: the right page is the other copy, a page on.
  const copiesAlike = () => page.evaluate(() => {
    const [a, b] = ['.primary', '.secondary'].map((pane) => document.querySelector(`${pane} .md-viewer-body`));
    const gaps = (article) => [...article.querySelectorAll('tr.md-row-gap')].map((tr) => tr.style.getPropertyValue('--md-row-gap')).join();
    return Math.abs(a.getBoundingClientRect().height - b.getBoundingClientRect().height) < 0.5 && gaps(a) === gaps(b);
  });
  const shownUnder = () => page.locator('.primary :is(.md-thread-waiting-line, .md-queued-comment-mark, .md-pending-note-mark):not(.md-in-gap):visible').count();
  assert.deepEqual(await underRows(), ['comment-card@3,3'], 'the comment is written under its cell\'s row, not under the table');
  assert.equal(now.height > before.height, true, 'the row parts from the next to make room');
  assert.equal(await copiesAlike(), true, 'and the other page\'s copy of the table is parted the same');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.md-thread-waiting-line', { state: 'attached' });
  await page.waitForTimeout(300);
  now = await table();
  assert.deepEqual([await underRows(), await shownUnder(), now.height], [[], 0, before.height],
    'sent, it is its cell\'s mark: the table is whole again and nothing rests under it');
  assert.deepEqual(now.marks, [['3,3', 'sent', 'rgb(100, 116, 139)', 'should be No', 'none']]);
  // A click on the marked cell opens it under the cell's row, and arms the cell.
  await click(3, 3, 'word');
  now = await table();
  assert.deepEqual([await underRows(), now.washed], [['thread-card@3,3'], ['3,3']], 'a click on the marked cell opens its thread under its row');
  assert.equal(await copiesAlike(), true);
  await page.locator('.primary .md-cell-gap-close').click();
  await page.waitForTimeout(300);
  assert.deepEqual([await underRows(), (await table()).height], [[], before.height], 'and its close shuts it');
  const comment = (await app.evaluate(() => globalThis.__sent)).pop();
  assert.deepEqual(comment.anchor, {
    snippet: 'Yes',
    context: 'Carol Keeps the schedule and the budget Yes',
    wholeBlock: false,
    heading: 'Table cells',
    column: 'Decision',
  }, 'the comment quotes the cell, with its row and its column');
  assert.equal((await table()).sealed, false, 'a comment seals nothing');
  console.log('PASS a comment quotes the clicked cell, with its row and column');

  // --- every cell has an end, and its caret is drawn in the cell ---
  for (const [row, col, where] of [[2, 1, 'end'], [2, 1, 'after'], [1, 3, 'after'], [2, 2, 'end']]) {
    assert.equal(await hover(row, col, where), true, `the edit caret shows at the end of cell ${row},${col} (${where})`);
    await click(row, col, where);
    now = await table();
    assert.deepEqual([now.editing, now.caret, now.drawnCaret], [true, `${row},${col}`, `${row},${col}`],
      `a click at the end of cell ${row},${col} (${where}) opens the caret there, drawn inside the cell`);
    assert.equal(now.height, before.height, 'the table keeps its height: the caret takes no row of its own');
    assert.equal(await hover(row, col, 'word'), true, `with cell ${row},${col}'s edit open, the pointer is amber over its words`);
    assert.equal(await hover(1, 0, 'word'), false, 'and plain over another cell\'s, where a click ends the edit');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
  }
  await click(2, 1, 'end');
  await page.keyboard.type('lead');
  now = await table();
  assert.equal(now.cells[2][1], 'Designer<ins> lead</ins>', 'a word typed at a cell\'s end stays in the cell');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  console.log('PASS a caret opens at the end of any cell and is drawn inside it');

  // --- an empty cell is entered, filled, and still filled once sent ---
  assert.equal(await hover(2, 3, 'middle'), true, 'the edit caret shows over an empty cell');
  await click(2, 3, 'middle');
  now = await table();
  assert.deepEqual([now.editing, now.caret, now.drawnCaret], [true, '2,3', '2,3'], 'a click on an empty cell opens the caret in it');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Delete');
  await page.waitForTimeout(150);
  assert.deepEqual((await table()).cells, before.cells, '⌫ and Delete in an empty cell strike nothing in the cells beside it');
  await page.keyboard.type('Maybe');
  now = await table();
  assert.deepEqual(now.strip, ['Decision · Bob', ''], 'the strip under the table says which cell its note is about');
  await page.locator('.md-editing-strip textarea').click();
  await page.keyboard.type('not sure yet');
  // The other empty cell is another edit: the press ends this one, which
  // rests with its note, and opens that cell's with a note of its own.
  await click(3, 1, 'middle');
  now = await table();
  assert.deepEqual([now.editing, now.caret], [true, '3,1'], 'a click in another empty cell opens that cell\'s edit');
  assert.deepEqual(now.strip, ['Role · Carol', ''], 'with its own, empty note');
  assert.deepEqual(now.notes, [['Decision · Bob', 'not sure yet']], 'the first cell\'s edit rests with its note');
  assert.equal(await shownUnder(), 0, 'which is its cell\'s mark, not a row under the table');
  assert.deepEqual(now.marks.filter((mark) => mark[1] === 'queued'), [['2,3', 'queued', 'rgb(217, 119, 6)', 'not sure yet', 'none']],
    'and its cell wears the queued mark, in yellow, on the page as full screen');
  await page.keyboard.type('Manager');
  for (const arrow of ['ArrowRight', 'ArrowRight', 'ArrowDown']) await page.keyboard.press(arrow);
  await page.waitForTimeout(200);
  now = await table();
  assert.equal(now.caret, '3,1', 'the arrows stop at the cell\'s edge');
  assert.deepEqual([now.cells[2][3], now.cells[3][1], now.strays], ['<ins>Maybe</ins>', '<ins>Manager</ins>', []], 'each word is in the cell it was typed in');
  assert.equal(await page.locator('.md-editing-strip').count(), 1, 'one strip is up: the open cell\'s');

  await page.keyboard.press(`${MOD}+Shift+Enter`);
  await page.waitForFunction(() => document.querySelectorAll('.primary .md-thread-waiting-line').length === 3);
  await page.waitForTimeout(300);
  now = await table();
  assert.equal(now.sealed, false, 'a sent edit seals its cell, not the table');
  assert.deepEqual(now.sealedCells, ['2,3', '3,1']);
  assert.deepEqual(now.marks, [
    ['2,3', 'sent', 'rgb(100, 116, 139)', 'not sure yet', 'none'],
    ['3,1', 'sent', 'rgb(100, 116, 139)', '', 'none'],
    ['3,3', 'sent', 'rgb(100, 116, 139)', 'should be No', 'none'],
  ], 'sent, each cell keeps its mark in gray and no box is drawn round it: the edits\' and the comment\'s alike');
  assert.equal(await page.locator('.md-pending-diff.sent').count(), 0, 'no box of the table\'s text stands in for it');
  assert.deepEqual([now.cells[2][3], now.cells[3][1], now.strays], ['<ins>Maybe</ins>', '<ins>Manager</ins>', []],
    'sent, the words are still in the empty cells they were typed in');
  const edits = (await app.evaluate(() => globalThis.__sent)).slice(-2);
  assert.deepEqual(edits.map((edit) => [edit.body, edit.note || '', edit.anchor.column]), [
    ['[Edit]\n<ins>Maybe</ins>\n[/Edit]', 'not sure yet', 'Decision'],
    ['[Edit]\n<ins>Manager</ins>\n[/Edit]', '', 'Role'],
  ], 'each cell is sent as an edit of its own, with its own note and its column');
  assert.ok(edits.every((edit) => edit.anchor.snippet === edit.anchor.context && edit.anchor.context.length > 0),
    'an empty cell is anchored by its row');
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.primary .md-thread-waiting-line .md-anno-text')].map((el) => el.innerHTML)),
    ['should be No', 'not sure yet', '<ins>Manager</ins>'],
    'the comment waits as its words, an edit as its note, and one with no note as the words it changed, not as its raw message');
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.primary .md-thread-waiting-line .md-anno-cell')].map((el) => el.textContent)),
    ['Decision · Bob', 'Role · Carol'], 'a sent cell edit\'s row still names its cell');
  // A cell beside the sealed ones still takes an edit.
  await click(1, 1, 'after');
  assert.equal((await table()).editing, true, 'the table\'s other cells stay open to edits');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  console.log('PASS an empty cell is filled by a click, as an edit of its own, and stays filled once sent');

  assert.deepEqual(errors, [], 'no renderer errors');
} finally {
  await app.close();
}
