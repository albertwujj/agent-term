// End-to-end: a table full screen takes comments and edits as the page does.
//
// Full screen used to show a copy of the table, to read only. It now shows
// the page's own table (src/full-view.js), so a click arms a cell, a
// letter comments, a gap edits in place, and what is queued or pending in one
// view is there in the other. On the page what is said about a block rests
// under the block; here the block is the screen and the unit is the cell, so
// nothing rests under the table: at rest a cell's corner mark is all that
// shows, a click on the cell opens what is on it in a gap under the cell's
// row, from the cell's column, and the bar counts what is the user's to act
// on. Only an edit's note is docked to the bottom edge, while it is typed.
import assert from 'node:assert/strict';
import { launchElectron } from './electron.mjs';
import * as path from 'node:path';
import * as url from 'node:url';

const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const ELECTRON_BIN = process.platform === 'darwin'
  ? path.join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  : path.join(APP_DIR, 'node_modules/electron/dist/electron');
const DOC = path.join(APP_DIR, 'test/fixtures/md-viewer-test.md');
const SHOTS = process.env.AT_SHOTS || '';
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

const COLUMNS = ['Service', 'Owner', 'Region', 'Tier', 'Latency', 'Errors', 'Deploys', 'Notes', 'Decision'];
const ROWS = Array.from({ length: 36 }, (_, k) => {
  const i = k + 1;
  return `| svc-${i} | team-${i % 5} | us-east-${i % 3} | tier ${i % 4} | ${40 + i} ms | 0.${i}% | ${i * 2} `
    + `| Row ${i} carries a longer note about the service | ${i % 2 ? 'Keep' : ''} |`;
});
const TABLE = [`| ${COLUMNS.join(' | ')} |`, `| ${COLUMNS.map(() => '---').join(' | ')} |`, ...ROWS];
const sourceWith = ({ lead = [], table = TABLE } = {}) => [
  '# Full screen table',
  '',
  ...lead,
  'A paragraph before the table.',
  '',
  ...table,
  '',
  'A paragraph after the table.',
  '',
  '> A quote that holds a table.',
  '>',
  '> | Key | Value |',
  '> | --- | --- |',
  '> | alpha | one |',
  '> | beta | two |',
  '',
  'The end.',
].join('\n');

const app = await launchElectron({ executablePath: ELECTRON_BIN, args: ['--no-sandbox', APP_DIR], timeout: 45_000 });
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.xterm-helper-textarea');
  await page.waitForTimeout(1200);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  // A view has the window under the session's bar and, before a CLI is
  // started, the launcher's strip: 92 px here. The window is that much
  // taller than the 900 the view is laid out in below.
  const WINDOW_H = 992;
  await page.setViewportSize({ width: 1500, height: WINDOW_H });
  await app.evaluate(({ ipcMain }, [doc, source]) => {
    globalThis.__doc = { source, mtimeMs: 1 };
    globalThis.__store = { version: 1, turn: 0, threads: [] };
    globalThis.__sent = [];
    const file = () => ({ success: true, path: doc, content: globalThis.__doc.source, mtimeMs: globalThis.__doc.mtimeMs, size: globalThis.__doc.source.length });
    for (const [channel, handler] of [
      ['read-markdown-file', file],
      ['stat-markdown-file', file],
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
  }, [DOC, sourceWith()]);
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type(`echo ${DOC}`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url'));
  await page.waitForSelector('.vb-shell.vb-md.open .md-viewer-body table');
  await page.waitForTimeout(600);

  let shots = 0;
  const shot = async (name) => {
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${String(++shots).padStart(2, '0')}-${name}.png`) });
  };
  // A point in cell (row, col) of the first table of the left page's copy
  // (the copy full screen shows): on its first word, or just after its last.
  const pointAt = (row, col, where = 'word') => page.evaluate(([row, col, where]) => {
    const cell = document.querySelector('.primary .md-viewer-body table').querySelectorAll('tr')[row].children[col];
    const box = cell.getBoundingClientRect();
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let n;
    while ((n = walker.nextNode())) if (n.data.trim()) nodes.push(n);
    if (!nodes.length) return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    const letter = (node, k) => {
      const range = document.createRange();
      range.setStart(node, k);
      range.setEnd(node, k + 1);
      return range.getBoundingClientRect();
    };
    if (where === 'word') {
      const first = letter(nodes[0], nodes[0].data.search(/\S/) + 1);
      return { x: first.left + first.width / 2, y: first.top + first.height / 2 };
    }
    const lastNode = nodes[nodes.length - 1];
    const last = letter(lastNode, lastNode.data.search(/\S\s*$/));
    return { x: last.right + 4, y: last.top + last.height / 2 };
  }, [row, col, where]);
  // A table alone has the view's upper half: a row under the foot of it is
  // scrolled up to it first, as the reader would.
  const reach = (row, col) => page.evaluate(([row, col]) => {
    if (!document.querySelector('.md-viewer-scroll').classList.contains('md-table-focus')) return;
    const pane = document.querySelector('.primary .md-page-viewport');
    const table = document.querySelector('.primary .md-viewer-body table');
    const box = table.querySelectorAll('tr')[row].children[col].getBoundingClientRect();
    const clip = pane.getBoundingClientRect();
    const head = table.tHead ? table.tHead.getBoundingClientRect().height : 0;
    // An open edit's note is docked on the foot of the half, over its rows.
    const strip = document.querySelector('.md-editing-strip');
    const foot = Math.min(clip.bottom, strip && strip.getClientRects().length ? strip.getBoundingClientRect().top : clip.bottom) - 4;
    if (box.bottom > foot) pane.scrollTop += box.bottom - foot;
    else if (row > 0 && box.top < clip.top + head) pane.scrollTop -= clip.top + head - box.top;
  }, [row, col]);
  const point = async (row, col, where) => {
    await reach(row, col);
    return pointAt(row, col, where);
  };
  const click = async (row, col, where) => {
    const p = await point(row, col, where);
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(300);
  };
  const view = () => page.evaluate(() => {
    const scroll = document.querySelector('.md-viewer-scroll');
    const vp = document.querySelector('.primary .md-page-viewport');
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom) };
    };
    const shown = (el) => el.getClientRects().length > 0;
    const copy = (pane) => ({
      queued: [...document.querySelectorAll(`${pane} .md-queued-comment-mark`)].map((el) => el.textContent.trim()),
      notes: document.querySelectorAll(`${pane} .md-pending-note-mark`).length,
      inserted: [...document.querySelectorAll(`${pane} table ins.md-pending-ins`)].map((el) => el.textContent),
    });
    const card = document.querySelector('.md-comment-card');
    const strip = document.querySelector('.md-editing-strip');
    const hint = document.querySelector('.md-bar-hint');
    return {
      focus: scroll.classList.contains('md-table-focus'),
      fullscreen: (document.fullscreenElement === scroll || scroll.matches(':popover-open')),
      anyFullscreen: !!document.fullscreenElement || !!document.querySelector(':popover-open'),
      window: { width: innerWidth, height: innerHeight },
      viewport: box(vp),
      scroll: { left: vp.scrollLeft, top: vp.scrollTop, width: vp.scrollWidth, clientWidth: vp.clientWidth },
      // The gap layer holds only what is placed over the table's own rows.
      shownBlocks: [...document.querySelectorAll('.primary .md-viewer-body > *')].filter(shown)
        .filter((el) => !el.matches('.md-cell-gap-layer, .md-in-gap'))
        .map((el) => el.tagName.toLowerCase() + (el.classList.contains('md-anchor') ? '' : `.${el.classList[0]}`)),
      // What lies in a gap under a row, as kind@row,col with its box.
      gap: [...document.querySelectorAll('.primary .md-in-gap')].map((el) => ({
        kind: ['md-comment-card', 'md-queued-comment-mark', 'md-pending-note-mark', 'md-thread-waiting-line', 'md-thread-card']
          .find((name) => el.classList.contains(name)).replace(/^md-/, ''),
        cell: el.getAttribute('data-md-cell'),
        ...box(el),
      })),
      parted: [...document.querySelectorAll('.primary tr.md-row-gap')].map((tr) => [...tr.closest('table').querySelectorAll('tr')].indexOf(tr)),
      closes: document.querySelectorAll('.primary .md-cell-gap-close').length,
      sendShown: (() => { const el = document.querySelector('.md-full-view-send'); return !!el && !el.hidden && el.getClientRects().length > 0; })(),
      head: box(document.querySelector('.primary .md-viewer-body table thead')),
      washed: [...document.querySelectorAll('.primary .md-comment-target-active')].map((el) => `${el.tagName}:${el.textContent.trim()}`),
      hint: hint.classList.contains('on') ? hint.textContent : '',
      hintInTable: !!hint.closest('.md-full-view-bar'),
      card: box(card),
      cardText: card ? card.querySelector('textarea').value : null,
      strip: box(strip),
      editing: !!document.querySelector('.primary .md-rendered-editing'),
      left: copy('.primary'),
      right: copy('.secondary'),
      waiting: [...document.querySelectorAll('.primary .md-thread-waiting-line')].filter(shown).length,
      sealed: !!document.querySelector('.primary table.md-sealed'),
      sealedCells: [...document.querySelectorAll('.primary :is(td, th).md-sealed')].map((el) => el.textContent.trim()),
      toast: (document.querySelector('.md-full-view-toast') || {}).textContent || '',
      // What the queued comments' highlight covers, one range per page copy.
      highlighted: CSS.highlights.has('md-comment-selection')
        ? [...CSS.highlights.get('md-comment-selection')].map((range) => range.toString()) : [],
      waitingLabel: (() => {
        const group = document.querySelector('.md-full-view-pending');
        return group && !group.hidden ? group.querySelector('.md-full-view-count').textContent : '';
      })(),
      activeIn: document.activeElement === scroll ? 'table view'
        : (document.activeElement && document.activeElement.closest('.md-comment-card, .md-editing-strip') ? 'composer'
          : (document.activeElement && document.activeElement.classList.contains('md-expand-table') ? 'expand button'
            : (document.activeElement && document.activeElement.className) || document.activeElement.tagName)),
      expandShown: !document.querySelector('.md-expand-table').hidden,
    };
  });
  const entered = () => page.waitForFunction(() => {
    const scroll = document.querySelector('.md-viewer-scroll');
    return scroll.classList.contains('md-table-focus') && (document.fullscreenElement === scroll || scroll.matches(':popover-open'));
  });
  const left = () => page.waitForFunction(() => !document.fullscreenElement
    && !document.querySelector('.md-viewer-scroll').classList.contains('md-table-focus'));
  // A table is left for the three columns, whichever view it was opened
  // from; the two columns are one press from there.
  const inColumn = () => page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'));
  const toPages = async () => {
    await inColumn();
    await page.waitForTimeout(500);
    await page.getByRole('button', { name: 'Two columns', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.md-viewer-scroll').classList.contains('md-full-view'));
    await page.waitForTimeout(500);
  };
  // The table has the view's upper half, the terminal the lower.
  const halves = () => page.evaluate(() => {
    const view = document.querySelector('.md-viewer-scroll').getBoundingClientRect();
    const pane = document.querySelector('.primary .md-page-viewport').getBoundingClientRect();
    const bar = document.querySelector('.md-full-view-bar').getBoundingClientRect();
    const sides = [...document.querySelectorAll('.md-full-view-terminal .at-terminal-side')];
    const side = sides[0] ? sides[0].getBoundingClientRect() : null;
    return {
      sides: sides.length, under: !!sides[0] && sides[0].classList.contains('under'),
      terminalIn: !!sides[0] && sides[0].contains(document.getElementById('terminal')),
      across: !!side && Math.abs(side.width - view.width) <= 1,
      tableShare: Math.round(100 * (pane.bottom - view.top) / (bar.top - view.top)) / 100,
      gap: side ? Math.round(side.top - pane.bottom) : null,
      toBar: !!side && Math.abs(side.bottom - bar.top) <= 1,
      out: ((out) => `${out.textContent}${out.getAttribute('aria-label')}`)(document.querySelector('.md-full-view-close')),
      pagesButton: !document.querySelector('.md-full-view-pages').hidden,
    };
  });
  // The window's own key path: Playwright's keys skip the browser's handling
  // of Esc in full screen, which is the thing to test here.
  const windowKey = (keyCode) => app.evaluate(({ BrowserWindow }, keyCode) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    contents.sendInputEvent({ type: 'keyDown', keyCode });
    contents.sendInputEvent({ type: 'keyUp', keyCode });
  }, keyCode);
  const expand = page.getByRole('button', { name: 'Table only', exact: true });

  // --- the page's own table, alone, with nothing armed ---
  await click(2, 0);
  const pageTop = (await view()).scroll.top;
  await page.evaluate(() => {
    window.addEventListener('at-window-fullscreen', (event) => { window.__windowSaid = event.detail.fullscreen; });
  });
  await expand.click();
  await entered();
  await page.waitForTimeout(700);
  // The view paces itself by the end of the window's animation, which only
  // main knows: its word reaches the page. Where a view fills the window
  // (preload.js, viewsFillWindow) the window is not moved, and says nothing.
  const fillsWindow = await page.evaluate(() => !!window.pty.viewsFillWindow);
  if (process.platform === 'darwin' && !fillsWindow) await page.waitForFunction(() => window.__windowSaid === true, null, { timeout: 5000 });
  let v = await view();
  await shot('entered');
  assert.deepEqual(v.shownBlocks, ['table'], 'only the table is on screen');
  // The view begins where the band does, under the session's bar.
  const bandTop = await page.evaluate(() => Math.round(document.querySelector('.vb-shell.vb-md').getBoundingClientRect().top));
  assert.ok(bandTop > 0, `the session's bar is over the view: ${bandTop}`);
  assert.deepEqual([v.viewport.left, v.viewport.top, v.viewport.right], [0, bandTop, v.window.width]);
  let half = await halves();
  assert.ok(half.sides === 1 && half.under && half.terminalIn && half.across && half.toBar,
    `the terminal is under the table: one side, as wide as the view, down to the view's bar (${JSON.stringify(half)})`);
  assert.ok(half.tableShare > 0.44 && half.tableShare < 0.56 && half.gap >= 0 && half.gap < 12, `each has half of the view (${JSON.stringify(half)})`);
  assert.deepEqual([half.out, half.pagesButton], ['\u2190Three columns', false], 'and the view has one way out: to the three columns');
  assert.deepEqual(v.washed, [], 'it opens with nothing armed');
  assert.equal(v.hint, '');
  assert.equal(v.activeIn, 'table view', 'the keyboard is the view\'s: the window under it is inert');
  console.log('PASS full screen shows the page\'s own table, alone, with nothing armed');

  // --- the keys that turn a page scroll, and the header stays ---
  await page.keyboard.press('PageDown');
  await page.waitForTimeout(200);
  v = await view();
  assert.ok(v.scroll.top > (v.viewport.bottom - v.viewport.top) * 0.6 && v.scroll.top < v.viewport.bottom - v.viewport.top,
    `PageDown scrolls a screenful of the table's half (${v.scroll.top} of ${v.viewport.bottom - v.viewport.top})`);
  assert.equal(v.head.top, bandTop, 'the header row stays at the top of the view');
  const paged = v.scroll.top;
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(200);
  v = await view();
  assert.ok(v.scroll.top > paged && v.scroll.top < paged + 120, 'an arrow scrolls a line');
  await page.keyboard.press('Shift+Space');
  await page.keyboard.press('PageUp');
  await page.waitForTimeout(200);
  assert.equal((await view()).scroll.top, 0);
  console.log('PASS the page keys scroll the table under its header row');

  // --- a click arms the cell, a letter comments, and the composer is beside the cell ---
  const cellBox = (row, col) => page.evaluate(([row, col]) => {
    const el = document.querySelector('.primary .md-viewer-body table').querySelectorAll('tr')[row].children[col];
    const r = el.getBoundingClientRect();
    return {
      left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom),
      marked: el.classList.contains('md-cell-waiting'), says: el.title,
      sent: el.classList.contains('md-cell-sent'),
      // The corner mark's colour as drawn, and any box around the cell.
      corner: (getComputedStyle(el).backgroundImage.match(/rgba?\([^)]*\)/) || [''])[0],
      box: getComputedStyle(el).boxShadow,
    };
  }, [row, col]);
  // In the gap under its cell's row: inside the row's own box (the row is
  // padded by the gap), below the cell's words, and from the cell's left
  // edge; `flipped`, to the cell's right edge instead, less the gutter its
  // close sits in.
  const GUTTER = 26;
  const under = (card, cell, { flipped = false } = {}) => !!card && card.top > cell.top + 20 && card.bottom <= cell.bottom
    && (flipped ? Math.abs(card.right + GUTTER - cell.right) <= 1 && card.left < cell.left : Math.abs(card.left - cell.left) <= 1);
  const rowTop = (row) => page.evaluate((row) => Math.round(document.querySelector('.primary .md-viewer-body table')
    .querySelectorAll('tr')[row].getBoundingClientRect().top), row);
  await click(5, 4);
  v = await view();
  assert.deepEqual(v.washed, ['TD:45 ms']);
  assert.equal(v.hint, 'type to comment');
  assert.equal(v.hintInTable, true, 'the key guide is in the view, not under it');
  await page.keyboard.type('check this note');
  await page.waitForTimeout(300);
  v = await view();
  await shot('composer');
  let cell = await cellBox(5, 4);
  assert.equal(v.cardText, 'check this note');
  assert.equal(v.activeIn, 'composer');
  assert.ok(under(v.card, cell), `the composer opens under its cell's row, from the cell's column (${JSON.stringify(v.card)} by ${JSON.stringify(cell)})`);
  assert.ok(v.card.right - v.card.left <= 480, 'as a box, not a page-wide card');
  assert.deepEqual(v.parted, [5], 'the row parts from the next one');
  assert.ok(await rowTop(6) >= v.card.bottom, 'so the box covers no row: the next one starts under it');
  assert.equal(v.closes, 1, 'and the gap has a close of its own');
  assert.deepEqual(v.washed, ['TD:45 ms'], 'the cell keeps its wash');
  // It belongs to the cell: the table scrolls, and it goes along.
  const over = await point(3, 1);
  await page.mouse.move(over.x, over.y);
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(400);
  const scrolled = await view();
  cell = await cellBox(5, 4);
  assert.ok(scrolled.scroll.top > 100, 'the wheel scrolls the table');
  assert.equal(scrolled.cardText, 'check this note', 'scrolling does not put the composer away');
  assert.ok(under(scrolled.card, cell), 'and it stays with its cell');
  await page.mouse.wheel(0, -2000);
  await page.waitForTimeout(400);
  // The gap is as tall as what is typed: a second line moves the rows below.
  const nextTop = (await rowTop(6)) - (await rowTop(5));
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('and this one');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('and a third line');
  await page.waitForTimeout(400);
  const grown = await view();
  // In the table's half the box may already rest on the foot of it: the
  // table scrolls for what is typed, and the box is taller where it is.
  assert.ok(grown.card.bottom - grown.card.top > v.card.bottom - v.card.top, 'the box grows with its text');
  assert.ok((await rowTop(6)) - (await rowTop(5)) > nextTop && await rowTop(6) >= grown.card.bottom, 'and the rows below move with it');
  assert.equal(grown.activeIn, 'composer', 'the keyboard stays in it');
  assert.equal(await page.locator('.md-comment-card .md-card-grip').isVisible(), false, 'a box that covers nothing has no grip');
  for (let i = 0; i < '\nand this one\nand a third line'.length; i++) await page.keyboard.press('Backspace');
  await page.waitForTimeout(300);
  console.log('PASS a letter comments on the clicked cell in a gap under the cell\'s row, which grows with what is typed');

  // --- a click elsewhere queues it; the cell is marked; the mark and the bar open it again ---
  await click(3, 2);
  v = await view();
  cell = await cellBox(5, 4);
  assert.equal(v.card, null);
  assert.deepEqual(v.left.queued, ['check this note']);
  assert.deepEqual(v.washed, ['TD:us-east-0']);
  assert.deepEqual([v.shownBlocks, v.gap, v.parted], [['table'], [], []], 'at rest nothing of it shows but its cell\'s mark: the table is whole, and nothing is under it');
  assert.equal(v.waitingLabel, '1 comment', 'the bar counts what waits');
  assert.deepEqual([cell.marked, cell.says], [true, 'check this note'], 'its cell wears the mark, and says the comment');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  v = await view();
  assert.deepEqual(v.washed, [], 'Esc disarms the cell');
  assert.equal(v.focus, true, 'and leaves the table up');
  await click(5, 4);
  v = await view();
  assert.equal(v.cardText, 'check this note', 'a click on the marked cell opens its comment again');
  assert.ok(under(v.card, await cellBox(5, 4)), 'under its row');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  await page.locator('.md-full-view-count').click();
  await page.waitForTimeout(300);
  v = await view();
  assert.equal(v.cardText, 'check this note', 'and so does the bar\'s count');
  assert.ok(under(v.card, await cellBox(5, 4)));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  v = await view();
  assert.deepEqual(v.left.queued, ['check this note']);
  console.log('PASS a queued comment marks its cell, and the cell and the bar\'s count open it again');

  // --- where the table ends too soon on the right, and at the foot of the screen ---
  await click(5, 8); // the last column
  await page.keyboard.type('edge');
  await page.waitForTimeout(300);
  v = await view();
  cell = await cellBox(5, 8);
  await shot('composer-flipped');
  assert.ok(under(v.card, cell, { flipped: true }), `no room to the right: from the cell's right edge leftward (${JSON.stringify(v.card)} by ${JSON.stringify(cell)})`);
  await page.locator('.md-comment-card').getByRole('button', { name: 'Discard' }).click();
  await page.waitForTimeout(200);
  assert.deepEqual((await view()).parted, [], 'a discarded comment closes its gap');
  // A row resting on the foot of the screen: its gap opens below the screen's edge.
  const low = 10;
  await page.evaluate((low) => {
    const pane = document.querySelector('.primary .md-page-viewport');
    const row = document.querySelector('.primary .md-viewer-body table').querySelectorAll('tr')[low];
    pane.scrollTop += row.getBoundingClientRect().bottom - (pane.getBoundingClientRect().top + pane.clientHeight - 8);
  }, low);
  await page.waitForTimeout(200);
  await click(low, 2);
  await page.keyboard.type('low');
  await page.waitForTimeout(300);
  v = await view();
  cell = await cellBox(low, 2);
  await shot('composer-low');
  assert.ok(under(v.card, cell), `under its row (${JSON.stringify(v.card)} by ${JSON.stringify(cell)})`);
  assert.ok(v.card.bottom <= v.viewport.bottom && cell.top >= v.head.bottom,
    `the table scrolls to show the box whole, with its cell (${JSON.stringify(v.card)} by ${JSON.stringify(cell)})`);
  await page.locator('.md-comment-card').getByRole('button', { name: 'Discard' }).click();
  await page.evaluate(() => { document.querySelector('.primary .md-page-viewport').scrollTop = 0; });
  await page.waitForTimeout(200);
  console.log('PASS the box runs leftward from the last column, and the table scrolls to show one opened at the foot of the screen');

  // --- a gap opens the edit in place; its note is docked; Esc reverts ---
  await click(4, 1, 'after');
  await page.keyboard.type(' lead');
  await page.waitForTimeout(300);
  v = await view();
  await shot('editing');
  assert.equal(v.editing, true);
  assert.deepEqual(v.left.inserted, [' lead']);
  assert.equal(v.hint, 'typing edits · Esc reverts');
  assert.ok(v.strip.bottom <= v.viewport.bottom && v.strip.bottom > v.viewport.bottom - 40,
    `the edit's note is docked (${JSON.stringify(v.strip)})`);
  assert.deepEqual([(await cellBox(5, 4)).marked, (await cellBox(5, 3)).marked], [true, false],
    'words typed into a cell before it leave the queued comment\'s mark on its own cell');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  v = await view();
  assert.equal(v.editing, false);
  assert.deepEqual(v.left.inserted, [], 'Esc reverts the edit');
  assert.equal(v.focus, true);
  assert.equal(v.activeIn, 'table view', 'the keyboard stays with the view');
  console.log('PASS a click at a cell\'s end edits in place, with the note docked, and Esc reverts');

  // --- Left with an edit open: the edit and the queued comment are in the column, and on the pages ---
  await click(4, 1, 'after');
  await page.keyboard.type(' lead');
  await page.waitForTimeout(200);
  await page.locator('.md-full-view-close').click();
  await inColumn();
  await page.waitForTimeout(600);
  v = await view();
  await shot('column-after-close');
  assert.equal(v.editing, false, 'the open edit is committed, as by a click elsewhere');
  assert.deepEqual([v.left.queued, v.left.notes, v.left.inserted], [['check this note'], 1, [' lead']],
    'the table opened from the pages is left for the three columns, with the queued comment and the pending edit in it');
  const inMiddle = await page.evaluate(() => {
    const pane = document.querySelector('.primary .md-page-viewport').getBoundingClientRect();
    const table = document.querySelector('.primary .md-viewer-body table').getBoundingClientRect();
    return { top: Math.round(table.top - pane.top), bottom: Math.round(table.bottom - pane.top), height: Math.round(pane.height) };
  });
  assert.ok(inMiddle.top < inMiddle.height / 2 && inMiddle.bottom > inMiddle.height / 2, `with the table across the middle of the column's screen (${JSON.stringify(inMiddle)})`);
  await toPages();
  v = await view();
  await shot('page-after-close');
  for (const copy of [v.left, v.right]) {
    assert.deepEqual(copy.queued, ['check this note'], 'the queued comment is on both pages');
    assert.equal(copy.notes, 1, 'the pending edit rests on both pages');
    assert.deepEqual(copy.inserted, [' lead']);
  }
  // The edit put five characters into the table before the comment's cell.
  assert.deepEqual(v.highlighted, ['45 ms', '45 ms'], 'the queued comment is still marked on its own words');
  assert.equal(v.scroll.top, pageTop, 'the spread is where it was');
  assert.ok(v.shownBlocks.includes('h1') && v.shownBlocks.includes('p'), 'the page is back');
  console.log('PASS closing with an edit open keeps the edit and the queued comment on the page');

  // --- and they are in the table when it opens again ---
  const header = await point(0, 1);
  await page.mouse.dblclick(header.x, header.y);
  await entered();
  await page.waitForTimeout(700);
  v = await view();
  assert.deepEqual(v.left.queued, ['check this note']);
  assert.equal(v.left.notes, 1);
  assert.deepEqual(v.left.inserted, [' lead']);
  assert.deepEqual(v.washed, []);
  // On the page they rest under the table; here only as their cells' marks.
  assert.deepEqual([v.shownBlocks, v.gap], [['table'], []], 'and nothing rests under it');
  assert.deepEqual([(await cellBox(5, 4)).marked, (await cellBox(4, 1)).marked], [true, true]);
  await click(5, 4);
  v = await view();
  cell = await cellBox(5, 4);
  assert.equal(v.cardText, 'check this note');
  assert.deepEqual(v.left.queued, []);
  assert.ok(under(v.card, cell), `a click on its cell opens it there (${JSON.stringify(v.card)} by ${JSON.stringify(cell)})`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  v = await view();
  assert.deepEqual(v.left.queued, ['check this note'], 'Esc puts the queued comment back');
  assert.equal(v.focus, true);
  await page.keyboard.press('Home');
  await page.evaluate(() => { document.querySelector('.primary .md-page-viewport').scrollTop = 0; });
  console.log('PASS what was queued and pending on the page is in the table full screen');

  // --- an edit is one cell's: its own note, and a press on another cell starts that cell's ---
  const editing = () => page.evaluate(() => {
    const strip = document.querySelector('.md-editing-strip');
    const sel = getSelection();
    const node = sel.rangeCount ? sel.focusNode : null;
    const el = node && (node.nodeType === 3 ? node.parentElement : node);
    const td = el && el.closest('.primary td, .primary th');
    return {
      where: strip && strip.querySelector('.md-editing-cell') ? strip.querySelector('.md-editing-cell').textContent : null,
      note: strip ? strip.querySelector('textarea').value : null,
      caret: td ? `${[...td.closest('table').querySelectorAll('tr')].indexOf(td.parentElement)},${[...td.parentElement.children].indexOf(td)}` : null,
    };
  });
  await click(6, 1, 'after');
  await page.keyboard.type(' ops');
  await page.waitForTimeout(200);
  assert.deepEqual(await editing(), { where: 'Owner · svc-6', note: '', caret: '6,1' }, 'the strip names the cell its note is about');
  for (const arrow of ['ArrowRight', 'ArrowRight', 'ArrowDown', 'ArrowDown']) await page.keyboard.press(arrow);
  await page.waitForTimeout(200);
  assert.equal((await editing()).caret, '6,1', 'the arrows stop at the cell\'s edge: the edit is this cell\'s');
  await page.locator('.md-editing-strip textarea').click();
  await page.keyboard.type('second owner');
  await click(7, 1, 'after');
  v = await view();
  assert.equal(v.editing, true, 'a press on another cell ends this cell\'s edit and opens that cell\'s');
  assert.deepEqual(await editing(), { where: 'Owner · svc-7', note: '', caret: '7,1' }, 'with a note of its own');
  assert.deepEqual(v.left.inserted, [' lead', ' ops'], 'the first cell\'s words rest in it');
  assert.equal(v.left.notes, 2, 'each edited cell has a note of its own');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  v = await view();
  assert.equal(v.editing, false);
  assert.equal(v.waitingLabel, '1 comment · 2 edits', 'two cells edited are two edits');
  await shot('two-edits');
  assert.deepEqual([(await cellBox(6, 1)).marked, (await cellBox(6, 1)).says], [true, 'second owner'], 'an edited cell wears the queued mark, and says its note');
  assert.deepEqual([(await cellBox(4, 1)).marked, (await cellBox(4, 1)).says], [true, ''], 'one with no note wears it too, and says nothing');
  assert.equal((await cellBox(6, 1)).corner, 'rgb(217, 119, 6)', 'what is still queued is marked in yellow');
  // A click on a cell's own change opens that cell's edit again, with its note.
  const own = await page.evaluate(() => {
    const ins = document.querySelector('.primary .md-viewer-body table').querySelectorAll('tr')[6].children[1].querySelector('ins.md-pending-ins');
    const r = ins.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.click(own.x, own.y);
  await page.waitForTimeout(300);
  assert.deepEqual([(await editing()).where, (await editing()).note], ['Owner · svc-6', 'second owner']);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  assert.deepEqual((await view()).left.inserted, [' lead', ' ops'], 'Esc leaves what rested');
  console.log('PASS each edited cell is an edit of its own, with its own note');

  // --- Esc in full screen is the page's key: a comment first, the table last ---
  await click(6, 5);
  await page.keyboard.type('second');
  await page.waitForTimeout(300);
  await windowKey('Escape');
  await page.waitForTimeout(700);
  v = await view();
  assert.equal(v.card, null, 'Esc closes the composer');
  assert.equal(v.fullscreen, true, 'and the table stays full screen');
  await click(6, 5);
  await page.keyboard.type('second');
  await click(8, 0);
  v = await view();
  assert.deepEqual(v.left.queued, ['check this note', 'second']);
  await windowKey('Escape'); // disarms
  await page.waitForTimeout(400);
  assert.equal((await view()).fullscreen, true);
  await windowKey('Escape'); // closes
  await left();
  await page.waitForTimeout(500);
  v = await view();
  for (const copy of [v.left, v.right]) {
    assert.deepEqual(copy.queued, ['check this note', 'second'], 'a comment queued full screen is on both pages');
  }
  assert.equal(v.expandShown, true, 'the table is armed again, as it was when it opened');
  assert.ok(await page.evaluate(() => document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus')), 'in the three columns, which Esc leaves the table for');
  await toPages();
  console.log('PASS Esc backs out of a comment, then the armed cell, then the table, to the three columns');

  // --- a table closed while the window is still going full screen ---
  // macOS animates the window in, and a close inside that animation used to
  // leave the page and the window disagreeing: the next table was full screen
  // to the page alone, and closed at the window's next word. The window is
  // asked directly; a screenshot is one thing that makes the two compare notes.
  const windowIs = async (fullscreen, why) => {
    if (process.platform !== 'darwin') return;
    const now = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen());
    for (let tries = 0; tries < 100 && (await now()) !== fullscreen; tries++) await page.waitForTimeout(50);
    assert.equal(await now(), fullscreen, why);
  };
  await page.mouse.dblclick(header.x, header.y);
  await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-table-focus'));
  await page.keyboard.press('Escape');
  await left();
  await inColumn();
  v = await view();
  assert.deepEqual(v.left.queued, ['check this note', 'second']);
  assert.ok(v.shownBlocks.includes('h1'), 'the document is back, in the column');
  // Opened again while the window is on its way back.
  const again = await point(0, 1);
  await page.mouse.dblclick(again.x, again.y);
  await entered();
  await page.waitForTimeout(2500); // both animations, whichever order they ran in
  // Where a view fills the window the window is not moved at all: it is as
  // the user left it, under the table.
  await windowIs(!fillsWindow, fillsWindow
    ? 'the window is left as it was under a table that fills it'
    : 'the window itself is full screen for the table opened next');
  await page.screenshot();
  await page.waitForTimeout(400);
  v = await view();
  assert.equal(v.fullscreen, true, 'and the table stays up');
  assert.deepEqual(v.shownBlocks.filter((name) => name === 'table' || name === 'h1'), ['table']);
  console.log('PASS closing and reopening inside the window\'s own animations keeps the two in step');

  // --- Send from full screen ---
  assert.equal((await view()).waitingLabel, '2 comments · 2 edits');
  await page.locator('.md-full-view-send').click();
  await page.waitForFunction(() => document.querySelectorAll('.primary .md-queued-comment-mark').length === 0);
  await page.waitForTimeout(400);
  v = await view();
  await shot('sent');
  const sent = await app.evaluate(() => globalThis.__sent.map((thread) => [
    thread.body.startsWith('[Edit]') ? thread.body.replace(/\n/g, '') : thread.body, thread.anchor.snippet.replace(/\s+/g, ' ').trim().slice(0, 24),
    thread.anchor.column || '', thread.note || '',
  ]));
  assert.deepEqual(sent, [
    ['[Edit]team-4<ins> lead</ins>[/Edit]', 'team-4', 'Owner', ''],
    ['[Edit]team-1<ins> ops</ins>[/Edit]', 'team-1', 'Owner', 'second owner'],
    ['check this note', '45 ms', 'Latency', ''],
    ['second', '0.6%', 'Errors', ''],
  ], 'each edited cell is sent as an edit of its own, as a quote from that cell is anchored, with its own note');
  assert.equal(v.focus, true, 'the table stays up after a Send');
  assert.equal(v.sealed, false, 'a sent edit seals its cell, not the table');
  assert.deepEqual(v.sealedCells, ['team-4 lead', 'team-1 ops']);
  // Sent, a cell keeps its mark and changes colour: the edits' and the comments' alike.
  for (const [row, col, says] of [[4, 1, ''], [6, 1, 'second owner'], [5, 4, 'check this note'], [6, 5, 'second']]) {
    const sentCell = await cellBox(row, col);
    assert.deepEqual([sentCell.marked, sentCell.sent, sentCell.says], [false, true, says], `cell ${row},${col} wears the sent mark`);
    assert.equal(sentCell.corner, 'rgb(100, 116, 139)', 'which is the queued mark in gray');
    assert.equal(sentCell.box, 'none', 'and no box is drawn round the cell');
  }
  assert.equal((await cellBox(7, 1)).corner, '', 'a cell with nothing waiting has no mark');
  assert.deepEqual([v.waiting, v.shownBlocks, v.gap], [0, ['table'], []], 'the sent threads rest as their cells\' marks: nothing is under the table');
  assert.equal(v.toast, 'Sent 2 edits and 2 comments', 'the Send is said in the view: the window\'s toasts are under it');
  assert.equal(v.waitingLabel, '', 'and nothing waits');
  // The table's other cells still take an edit while those two wait.
  await click(9, 1, 'after');
  assert.equal((await view()).editing, true, 'a cell beside a sealed one still edits');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  const sealedAt = await point(4, 1, 'after');
  await page.mouse.click(sealedAt.x, sealedAt.y);
  await page.waitForTimeout(300);
  v = await view();
  assert.equal(v.editing, false, 'the sealed cell does not');
  assert.deepEqual(v.gap.map((note) => `${note.kind}@${note.cell}`), ['thread-card@4,1'], 'the click opens what waits on it instead');
  await page.keyboard.press('Escape'); // disarms
  await page.waitForTimeout(300);
  await page.keyboard.press('Escape'); // closes the cell
  await page.waitForTimeout(300);
  assert.deepEqual((await view()).gap, []);
  console.log('PASS a Send from full screen hands off each cell\'s edit and both comments');

  // --- a sent cell opens its thread under its row; what the agent asks back stands there ---
  await click(5, 4);
  v = await view();
  cell = await cellBox(5, 4);
  await shot('sent-thread-open');
  assert.deepEqual(v.gap.map((note) => `${note.kind}@${note.cell}`), ['thread-card@5,4'], 'a click on a sent cell opens its thread as a card');
  assert.ok(under(v.gap[0], cell), `under its row (${JSON.stringify(v.gap[0])} by ${JSON.stringify(cell)})`);
  assert.deepEqual(v.washed, ['TD:45 ms'], 'and arms the cell, as a click on any cell does');
  await windowKey('Escape'); // disarms
  await page.waitForTimeout(300);
  await windowKey('Escape'); // closes the cell opened by hand
  await page.waitForTimeout(400);
  v = await view();
  assert.deepEqual([v.gap, v.parted, v.fullscreen], [[], [], true], 'Esc closes a cell opened by hand before it closes the table');
  // A cell with an edit and no words of its own to click: its note opens under the row.
  await click(6, 1);
  v = await view();
  assert.deepEqual(v.gap.map((note) => `${note.kind}@${note.cell}`), ['thread-card@6,1'], 'a sent edit\'s cell opens its thread too');
  await page.locator('.primary .md-cell-gap-close').click();
  await page.waitForTimeout(300);
  assert.deepEqual((await view()).gap, [], 'the gap\'s own close shuts it');
  await app.evaluate(() => {
    const s = globalThis.__store;
    const asked = s.threads.find((thread) => thread.messages[0].body === 'second');
    asked.messages.push({ author: 'agent', body: 'Is that the error budget or the observed rate?', ts: Date.now(), turn: s.turn + 1 });
    asked.status = 'asked';
    globalThis.__store = { ...s, turn: s.turn + 1 };
  });
  await page.waitForFunction(() => !!document.querySelector('.primary .md-thread-card.md-in-gap'), null, { timeout: 15_000 });
  await page.waitForTimeout(400);
  v = await view();
  cell = await cellBox(6, 5);
  await shot('agent-asks');
  assert.deepEqual(v.gap.map((note) => `${note.kind}@${note.cell}`), ['thread-card@6,5'], 'what the agent asks back stands open, without a click');
  assert.ok(under(v.gap[0], cell), `under the row of the cell it is about (${JSON.stringify(v.gap[0])} by ${JSON.stringify(cell)})`);
  assert.equal(cell.corner, 'rgb(217, 119, 6)', 'whose corner is the yellowish one again: the move is the user\'s');
  assert.deepEqual([v.waitingLabel, v.sendShown], ['1 needs you', false], 'and the bar counts it, with nothing to send');
  // A reply is typed in the card, and the gap is as tall as the card.
  await page.locator('.primary .md-thread-card.md-in-gap').getByRole('button', { name: 'Reply' }).click();
  await page.keyboard.type('the observed rate');
  await page.waitForTimeout(400);
  v = await view();
  assert.ok(await rowTop(7) >= v.gap[0].bottom, 'the rows below make room for the reply being typed');
  await windowKey('Escape');
  await page.waitForTimeout(300);
  await page.locator('.primary .md-cell-gap-close').click();
  await page.waitForTimeout(300);
  v = await view();
  assert.deepEqual([v.gap, v.waitingLabel], [[], '1 needs you'], 'folded by hand, it is its cell\'s corner and the bar\'s count');
  await page.locator('.md-full-view-count').click();
  await page.waitForTimeout(400);
  v = await view();
  assert.deepEqual(v.gap.map((note) => `${note.kind}@${note.cell}`), ['thread-card@6,5'], 'and the count opens it again');
  await page.locator('.primary .md-cell-gap-close').click();
  await page.waitForTimeout(300);
  console.log('PASS a sent cell opens its thread under its row, and what the agent asks back stands open there');

  // --- the agent's write lands in the table, which keeps its place in the document ---
  const anchorBefore = await page.evaluate(() => document.querySelector('.primary .md-viewer-body table').getAttribute('data-md-anchor-id'));
  const rewritten = TABLE.map((line) => line.replace('| svc-2 |', '| svc-two |'));
  await app.evaluate((_electron, source) => { globalThis.__doc = { source, mtimeMs: 2 }; },
    sourceWith({ lead: ['A paragraph the agent added above.', ''], table: rewritten }));
  await page.waitForFunction(() => /svc-two/.test(document.querySelector('.primary .md-viewer-body table').textContent), null, { timeout: 15_000 });
  await page.waitForTimeout(400);
  v = await view();
  const anchorAfter = await page.evaluate(() => document.querySelector('.primary .md-viewer-body table').getAttribute('data-md-anchor-id'));
  assert.notEqual(anchorAfter, anchorBefore, 'a block added above renumbers the table');
  assert.equal(v.focus, true, 'the table stays full screen across the refresh');
  assert.deepEqual(v.shownBlocks.filter((name) => name === 'table' || name === 'p' || name === 'h1'), ['table'], 'and is still the one thing shown');
  console.log('PASS a refresh that renumbers and rewrites the table keeps it full screen');

  // --- the agent deletes the table: the document comes back, in the column ---
  await app.evaluate((_electron, source) => { globalThis.__doc = { source, mtimeMs: 3 }; },
    sourceWith({ table: ['The table is gone.'] }));
  await left();
  await inColumn();
  await page.waitForTimeout(500);
  v = await view();
  assert.ok(v.shownBlocks.includes('h1') && v.shownBlocks.includes('p'), 'the document is back when the table is gone');
  await toPages();
  await windowIs(false, 'and the window has left full screen');
  console.log('PASS a table deleted under full screen gives the document back');

  // --- a wide table scrolls sideways; what is docked stays on screen ---
  await app.evaluate((_electron, source) => { globalThis.__doc = { source, mtimeMs: 4 }; globalThis.__store = { version: 1, turn: 9, threads: [] }; }, sourceWith());
  await page.waitForFunction(() => /svc-36/.test(document.querySelector('.primary .md-viewer-body').textContent), null, { timeout: 15_000 });
  await page.setViewportSize({ width: 900, height: 700 });
  await page.waitForTimeout(700);
  const narrowHeader = await point(0, 1);
  await page.mouse.dblclick(narrowHeader.x, narrowHeader.y);
  await entered();
  await page.waitForTimeout(700);
  v = await view();
  assert.ok(v.scroll.width > v.scroll.clientWidth, 'nine columns do not fit: the table scrolls sideways');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(200);
  v = await view();
  assert.ok(v.scroll.left > 100, 'an arrow scrolls it sideways');
  await click(3, 8);
  await page.keyboard.type('far column');
  await page.waitForTimeout(300);
  v = await view();
  await shot('narrow-composer');
  assert.ok(v.scroll.left > 100);
  assert.ok(v.card.left >= 0 && v.card.right <= v.window.width, `the composer stays on screen (${JSON.stringify(v.card)})`);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await left();
  await toPages();
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.waitForTimeout(700);
  console.log('PASS a table wider than the screen scrolls sideways under a composer that stays put');

  // --- a table nested in a quote ---
  const quoted = async () => page.evaluate(() => {
    for (const pane of ['.primary', '.secondary']) {
      const cell = document.querySelector(`${pane} .md-viewer-body blockquote thead th`);
      const clip = document.querySelector(`${pane} .md-page-viewport`).getBoundingClientRect();
      const box = cell.getBoundingClientRect();
      if (box.height > 0 && box.top > clip.top && box.bottom < clip.bottom) return { x: box.left + 12, y: box.top + box.height / 2 };
    }
    return null;
  });
  await page.locator('.vb-shell.vb-md').focus();
  for (let turn = 0; turn < 12 && !(await quoted()); turn++) {
    await page.keyboard.press('PageDown');
    await page.waitForTimeout(250);
  }
  const quotedHeader = await quoted();
  assert.ok(quotedHeader, 'the quoted table is on a page');
  await page.mouse.dblclick(quotedHeader.x, quotedHeader.y);
  await entered();
  await page.waitForTimeout(700);
  const nested = await page.evaluate(() => {
    const quote = document.querySelector('.primary .md-viewer-body blockquote');
    const table = quote.querySelector('table');
    const shown = [...document.querySelectorAll('.primary .md-viewer-body *')]
      .filter((el) => el.getClientRects().length > 0 && !table.contains(el) && !el.contains(table));
    const box = table.getBoundingClientRect();
    return { stray: shown.map((el) => el.tagName), top: Math.round(box.top), left: Math.round(box.left), quoteText: quote.getBoundingClientRect().height - box.height };
  });
  await shot('nested');
  assert.deepEqual(nested.stray, [], 'the quote\'s own paragraph is not shown');
  assert.deepEqual([nested.top, nested.left], [bandTop, 16], 'the table sits where any table does');
  const nestedCell = await page.evaluate(() => {
    const box = document.querySelector('.primary .md-viewer-body blockquote table').rows[1].cells[1].getBoundingClientRect();
    return { x: box.left + 16, y: box.top + box.height / 2 };
  });
  await page.mouse.click(nestedCell.x, nestedCell.y);
  await page.keyboard.type('nested');
  await page.waitForTimeout(300);
  v = await view();
  await shot('nested-composer');
  assert.equal(v.cardText, 'nested');
  const composerFont = await page.evaluate(() => getComputedStyle(document.querySelector('.md-comment-card textarea')).fontSize);
  assert.equal(composerFont, '12px', 'the composer keeps its type size inside a quote');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await left();
  console.log('PASS a table nested in a quote opens alone and takes a comment');

  assert.deepEqual(errors, []);
  console.log('ALL PASS');
} finally {
  await app.close();
}
