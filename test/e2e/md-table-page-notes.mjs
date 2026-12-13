// End-to-end: on the page, what is said about a table's cell is shown at the
// cell, and the pages still break cleanly round it.
//
// A table is one block, and what is said about a block rests after it: in a
// long table that is pages from the cell. So a cell's notes (a queued
// comment, an edit's note, a sent thread, the composer) are a mark in the
// cell's corner at rest and open in a gap under the cell's row. The right
// page is the other copy of the document a page further on, so both copies
// part the same rows by the same amount; and a card in a gap is kept whole
// on a page as a card under a block is, by room left above it in the gap.
// jsdom has no layout: the rules are in test/markdown-table-fullscreen.test.js,
// and what they look like full screen in test/e2e/md-table-fullscreen.mjs.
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
const SHOTS = process.env.AT_SHOTS || '';
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

// A table three pages long, then prose.
const SOURCE = [
  '# Rollout plan', '', 'Who owns what, and where each service stands.', '',
  '| Service | Owner | Region | Status | Decision |',
  '| --- | --- | --- | --- | --- |',
  ...Array.from({ length: 46 }, (_, i) => `| svc-${i + 1} | team-${'abc'[i % 3]} | us-west-${(i % 2) + 1} | ${i % 3 ? 'Ready' : 'Planned'} | ${i % 2 ? 'Ship' : 'Hold'} |`),
  '', 'Next steps follow the table.', '',
  ...Array.from({ length: 30 }, (_, i) => [`Paragraph ${i + 1} after the table, with enough words to wrap onto a second line of the page at this measure.`, '']).flat(),
].join('\n');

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
    const file = () => ({ success: true, path: doc, content: source, mtimeMs: 1, size: source.length });
    for (const [channel, handler] of [
      ['read-markdown-file', file],
      ['stat-markdown-file', file],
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

  let shots = 0;
  const shot = async (name) => {
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${String(++shots).padStart(2, '0')}-${name}.png`) });
  };
  // A point on the first word of cell (row, col), in whichever page shows that cell.
  const point = (row, col) => page.evaluate(([row, col]) => {
    for (const pane of ['.primary', '.secondary']) {
      const cell = document.querySelector(`${pane} .md-viewer-body table`).querySelectorAll('tr')[row].children[col];
      const clip = document.querySelector(`${pane} .md-page-viewport`).getBoundingClientRect();
      const node = cell.firstChild;
      const range = document.createRange();
      range.setStart(node, 1);
      range.setEnd(node, 2);
      const r = range.getBoundingClientRect();
      const p = { x: r.left + r.width / 2, y: r.top + r.height / 2, pane: pane === '.primary' ? 'left' : 'right' };
      const hit = p.y > clip.top + 2 && p.y < clip.bottom - 2 ? document.elementFromPoint(p.x, p.y) : null;
      if (hit && cell.contains(hit)) return p;
    }
    return null;
  }, [row, col]);
  const click = async (row, col) => {
    const p = await point(row, col);
    assert.ok(p, `cell ${row},${col} is on a page`);
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(300);
    return p.pane;
  };
  // Each page: its height, what lies in a gap on it (kind@row,col with its
  // top and bottom from the page's top), and what of the table's notes shows
  // outside a gap. Both copies: the rows parted and by how much, and the
  // article's height.
  const view = () => page.evaluate(() => {
    const KINDS = ['md-comment-card-spacer', 'md-comment-card', 'md-queued-comment-mark', 'md-pending-note-mark', 'md-thread-waiting-line', 'md-thread-card'];
    const pane = (sel) => {
      const clip = document.querySelector(`${sel} .md-page-viewport`).getBoundingClientRect();
      const article = document.querySelector(`${sel} .md-viewer-body`);
      const table = article.querySelector('table');
      const rows = [...table.querySelectorAll('tr')];
      return {
        height: Math.round(clip.height),
        notes: [...article.querySelectorAll('.md-in-gap')].map((el) => {
          const r = el.getBoundingClientRect();
          const [row, col] = el.getAttribute('data-md-cell').split(',').map(Number);
          const cell = rows[row].children[col].getBoundingClientRect();
          return {
            what: `${KINDS.find((name) => el.classList.contains(name)).replace(/^md-/, '')}@${row},${col}`,
            top: Math.round(r.top - clip.top), bottom: Math.round(r.bottom - clip.top),
            // From its cell's left edge, or ending inside the cell's column where the table is too narrow for that.
            column: Math.abs(r.left - cell.left) <= 1 || (r.right <= cell.right && r.right > cell.left),
            underRow: r.top > cell.top + 20 && r.bottom <= cell.bottom + 1,
          };
        }),
        rest: [...article.querySelectorAll(':is(.md-thread-waiting-line, .md-thread-card, .md-queued-comment-mark, .md-pending-note-mark):not(.md-in-gap)')]
          .filter((el) => el.getClientRects().length > 0).length,
        parted: rows.map((tr, i) => (tr.classList.contains('md-row-gap') ? `${i}:${tr.style.getPropertyValue('--md-row-gap')}` : null)).filter(Boolean),
        article: Math.round(article.getBoundingClientRect().height),
        corners: rows.flatMap((tr, i) => [...tr.children].map((c, k) => (c.matches('.md-cell-waiting') ? `${i},${k}:yours`
          : (c.matches('.md-cell-sent') ? `${i},${k}:sent` : null)))).filter(Boolean),
      };
    };
    const card = document.querySelector('.md-comment-card');
    return {
      left: pane('.primary'), right: pane('.secondary'),
      cardIn: card ? (card.closest('.primary') ? 'left' : 'right') : null,
      cardText: card ? card.querySelector('textarea').value : null,
      washed: [...document.querySelectorAll('.md-comment-target-active')].filter((el) => el.getClientRects().length).map((el) => el.textContent.trim()),
    };
  });
  const alike = (v) => v.left.article === v.right.article && v.left.parted.join() === v.right.parted.join();
  const on = (v, side, what) => v[side].notes.find((note) => note.what === what);
  const whole = (note, pageHeight) => !!note && note.top >= 0 && note.bottom <= pageHeight;

  const base = await view();
  assert.deepEqual([base.left.parted, base.left.notes, base.left.corners], [[], [], []]);

  // --- a comment is written under its cell's row, on the page the cell is on ---
  assert.equal(await click(4, 3), 'left');
  await page.keyboard.type('is this still planned?');
  await page.waitForTimeout(400);
  let v = await view();
  await shot('composer');
  let note = on(v, 'left', 'comment-card@4,3');
  assert.ok(note && note.underRow && note.column, `the composer lies under its cell's row, in the cell's column (${JSON.stringify(v.left.notes)})`);
  assert.ok(on(v, 'right', 'comment-card-spacer@4,3'), 'the other copy keeps the same room in the same gap');
  assert.ok(alike(v) && v.left.parted.length === 1, `both copies of the table part alike (${JSON.stringify([v.left.parted, v.right.parted])})`);
  assert.ok(v.left.article > base.left.article, 'the rows below move down: nothing is covered');
  assert.ok(v.washed.includes('Planned'), `the cell keeps its wash (${JSON.stringify(v.washed)})`);
  // A click elsewhere queues it: its cell's mark is all that shows.
  await click(8, 1);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  v = await view();
  await shot('queued');
  assert.deepEqual([v.left.parted, v.left.notes, v.left.rest, v.right.rest], [[], [], 0, 0], 'queued, nothing of it rests under the table or its row');
  assert.deepEqual([v.left.corners, v.left.article], [['4,3:yours'], base.left.article], 'its cell wears the mark, and the table is as it was');
  // A click on the marked cell opens it again.
  await click(4, 3);
  v = await view();
  assert.equal(v.cardText, 'is this still planned?', 'a click on the marked cell opens its comment for typing');
  assert.ok(on(v, 'left', 'comment-card@4,3'));
  await click(8, 1);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  console.log('PASS a comment on a cell is written under the cell\'s row, and rests as the cell\'s mark');

  // --- at the foot of a page the composer is fitted onto it ---
  const last = await page.evaluate(() => {
    const clip = document.querySelector('.primary .md-page-viewport').getBoundingClientRect();
    const rows = [...document.querySelector('.primary .md-viewer-body table').querySelectorAll('tr')];
    return rows.findLastIndex((tr) => tr.getBoundingClientRect().bottom <= clip.bottom);
  });
  assert.equal(await click(last, 1), 'left');
  await page.keyboard.type('low on the page');
  await page.waitForTimeout(400);
  v = await view();
  await shot('composer-at-foot');
  note = on(v, 'left', `comment-card@${last},1`);
  assert.ok(whole(note, v.left.height) && note.underRow, `the composer under the page's last row is whole on that page (${JSON.stringify([note, v.left.height])})`);
  assert.ok(alike(v));
  await page.keyboard.press(`${MOD}+Shift+Enter`); // sends both
  await page.waitForFunction(() => document.querySelectorAll('.primary .md-thread-waiting-line').length === 2);
  await page.waitForTimeout(400);
  v = await view();
  await shot('sent');
  assert.deepEqual([v.left.notes, v.left.rest, v.left.corners], [[], 0, ['4,3:sent', `${last},1:sent`]], 'sent, each is a gray mark on its cell and nothing more');
  console.log('PASS a composer at the foot of a page is fitted onto the page');

  // --- a sent cell opens its thread; a card is whole on a page ---
  await click(4, 3);
  v = await view();
  note = on(v, 'left', 'thread-card@4,3');
  assert.ok(note && note.underRow && whole(note, v.left.height), 'a click on a sent cell opens its thread as a card under its row');
  assert.ok(on(v, 'right', 'thread-card@4,3') && alike(v), 'in both copies');
  await page.locator('.primary .md-cell-gap-close').click();
  await page.waitForTimeout(300);
  v = await view();
  assert.deepEqual([v.left.notes, v.left.article], [[], base.left.article], 'its close shuts it');
  // One opened by hand under the page's last row is turned to, as a composer is.
  await click(last, 1);
  v = await view();
  await shot('sent-open-at-foot');
  note = on(v, 'left', `thread-card@${last},1`);
  assert.ok(whole(note, v.left.height) && note.underRow, `a thread opened under the page's last row is whole on that page (${JSON.stringify([note, v.left.height])})`);
  await page.keyboard.press('Escape'); // disarms; on the page the cell stays open
  await page.waitForTimeout(200);
  assert.ok(on(await view(), 'left', `thread-card@${last},1`), 'Esc disarms the cell and leaves it open');
  await page.locator('.primary .md-cell-gap-close').click();
  await page.waitForTimeout(300);
  assert.deepEqual((await view()).left.notes, []);
  // The agent answers the thread at the page's last row at length, and the
  // user's follow-up sends it again: opened, the card cannot fit under that
  // row on the page.
  await app.evaluate(() => {
    const s = globalThis.__store;
    const thread = s.threads.find((t) => t.messages[0].body === 'low on the page');
    thread.messages.push({ author: 'agent', ts: Date.now(), turn: s.turn,
      body: 'An answer from the agent that is long enough to wrap onto more lines of its card than there is room for under the last row of the page, so that the card has to begin on the next page.' });
    thread.messages.push({ author: 'user', ts: Date.now() + 1, turn: s.turn + 1, body: 'Which team?' });
    globalThis.__store = { ...s, turn: s.turn + 1 };
  });
  await page.waitForTimeout(2000); // the store's poll
  assert.equal(await click(last, 1), 'left');
  await page.waitForFunction(() => !!document.querySelector('.primary .md-thread-card.md-in-gap'), null, { timeout: 15_000 });
  await page.waitForTimeout(500);
  v = await view();
  await shot('long-card-at-foot');
  const what = `thread-card@${last},1`;
  assert.ok(on(v, 'left', what) && on(v, 'right', what), 'a click on its cell opens the long thread under its row');
  assert.ok(v.left.corners.includes(`${last},1:sent`), 'its cell\'s corner says it waits on the agent');
  assert.ok(alike(v));
  const sides = ['left', 'right'].filter((side) => whole(on(v, side, what), v[side].height));
  assert.equal(sides.length, 1, `the card is whole on one page, and cut by neither (${JSON.stringify([on(v, 'left', what), v.left.height, on(v, 'right', what), v.right.height])})`);
  const other = sides[0] === 'left' ? 'right' : 'left';
  const cut = on(v, other, what);
  assert.ok(cut.bottom <= 8 || cut.top >= v[other].height, `the other page shows none of it but the line the two pages share (${JSON.stringify([cut, v[other].height])})`);
  // A reply typed in it: both copies make the same room, and it stays whole on its page.
  const pane = sides[0] === 'left' ? '.primary' : '.secondary';
  await page.locator(`${pane} .md-thread-card.md-in-gap`).getByRole('button', { name: 'Reply' }).click();
  await page.keyboard.type('From the first of next month.');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('Team b takes it.');
  await page.waitForTimeout(500);
  const replying = await view();
  await shot('reply-in-gap');
  const typed = on(replying, sides[0], what);
  assert.ok(typed.bottom - typed.top > on(v, sides[0], what).bottom - on(v, sides[0], what).top, 'the card grows with the reply');
  assert.ok(alike(replying), `both copies part by the reply's height (${JSON.stringify([replying.left.parted, replying.right.parted])})`);
  assert.ok(whole(typed, replying[sides[0]].height), `and the card is whole on its page while it is typed in (${JSON.stringify([typed, replying[sides[0]].height])})`);
  await page.keyboard.press('Escape'); // the reply rests as a draft in its card
  await page.waitForTimeout(400);
  v = await view();
  assert.ok(alike(v));
  // Turning the page and back leaves it so.
  await page.keyboard.press('PageDown');
  await page.waitForTimeout(500);
  await page.keyboard.press('PageUp');
  await page.waitForTimeout(500);
  const back = await view();
  assert.deepEqual([back.left.notes, back.right.notes, back.left.parted], [v.left.notes, v.right.notes, v.left.parted], 'a page turned and turned back is laid as it was');
  console.log('PASS a sent cell opens its thread under its row, and a card too tall for the page\'s foot is whole on the next page');

  assert.deepEqual(errors, []);
  console.log('ALL PASS');
} finally {
  await app.close();
}
