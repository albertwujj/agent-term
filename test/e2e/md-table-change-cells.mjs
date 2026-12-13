// End-to-end: what the agent changes in a table is marked on the cells that
// changed, and a jump into a table lands on its row.
//
// A block the agent changed pulses and then wears a bar, and a jump to a
// line tints the block it lands on. A table is one block: marked whole, a
// table pages long says only that something in it changed or that the line
// is somewhere in it, and the page turned to is the table's first. So in a
// table the pulse and the mark are the changed cells' (an outline, one for
// cells changed side by side), a row or a cell that went leaves a blue line
// along the seam, a jump tints the row, and the page turned to is the cell's
// or the row's. Drives the real app; main's file read is stubbed so
// the test plays the agent by changing what it returns. The rules are in
// test/markdown-table-changes.test.js and test/markdown-viewer-landing.test.js.
import assert from 'node:assert/strict';
import { launchElectron } from './electron.mjs';
import { showPages } from './view-switch.mjs';
import fs from 'node:fs';
import os from 'node:os';
import * as path from 'node:path';
import * as url from 'node:url';

const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const ELECTRON_BIN = process.platform === 'darwin'
  ? path.join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  : path.join(APP_DIR, 'node_modules/electron/dist/electron');
const DOC = path.join(APP_DIR, 'test/fixtures/md-viewer-test.md');
const SHOTS = process.env.AT_SHOTS || '';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-table-change-'));

// A table three pages long, then prose. Row n of the table is svc-n, on
// source line n + 6.
const row = (n) => `| svc-${n} | team-${'abc'[(n - 1) % 3]} | us-west-${((n - 1) % 2) + 1} | ${(n - 1) % 3 ? 'Ready' : 'Planned'} | ${(n - 1) % 2 ? 'Ship' : 'Hold'} |`;
const source = (rows) => [
  '# Rollout plan', '', 'Who owns what, and where each service stands.', '',
  '| Service | Owner | Region | Status | Decision |',
  '| --- | --- | --- | --- | --- |',
  ...rows,
  '', 'Next steps follow the table.', '',
  ...Array.from({ length: 30 }, (_, i) => [`Paragraph ${i + 1} after the table, with enough words to wrap onto a second line of the page at this measure.`, '']).flat(),
].join('\n');
const ROWS = Array.from({ length: 46 }, (_, i) => row(i + 1));

const app = await launchElectron({
  executablePath: ELECTRON_BIN,
  args: ['--no-sandbox', `--user-data-dir=${path.join(tmp, 'userdata')}`, APP_DIR],
  timeout: 45_000,
});
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.xterm-helper-textarea');
  await page.waitForTimeout(1200);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  let version = 1;
  // The doc main serves, which the test rewrites to play the agent.
  const serve = (rows) => app.evaluate((_, [doc, content, mtimeMs]) => {
    globalThis.__tableDoc = { doc, content, mtimeMs };
  }, [DOC, source(rows), version++]);
  await serve(ROWS);
  await app.evaluate(({ BrowserWindow, ipcMain }) => {
    BrowserWindow.getAllWindows()[0].setSize(1500, 950);
    const d = () => globalThis.__tableDoc;
    const file = () => ({ success: true, path: d().doc, content: d().content, mtimeMs: d().mtimeMs, size: d().content.length });
    for (const [channel, handler] of [
      ['read-markdown-file', file],
      ['stat-markdown-file', file],
      // A draft written as it rests stays on the page: this stub store holds none.
      ['md-sync-drafts', () => ({ success: true, ids: {} })],
      ['md-read-threads', () => ({ success: true, data: { version: 1, turn: 1, threads: [] } })],
      ['md-runbook-preflight', () => ({ runbook: '/stub/agent-threads/md/user-intent.md' })],
    ]) { ipcMain.removeHandler(channel); ipcMain.handle(channel, handler); }
  });
  const terminal = page.locator('.xterm-helper-textarea');
  const openFromTerminal = async (ref) => {
    await terminal.focus();
    await page.keyboard.type(`echo ${ref}`);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(700);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url'));
    await showPages(app, page);
  };
  await openFromTerminal(DOC);
  await page.waitForSelector('.vb-shell.vb-md.open .secondary .md-viewer-body table');
  await page.waitForTimeout(600);

  let shots = 0;
  const shot = async (name) => {
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${String(++shots).padStart(2, '0')}-${name}.png`) });
  };
  const band = () => page.evaluate(() => {
    const s = document.querySelector('.vb-shell.vb-md');
    if (s.classList.contains('open')) return s.classList.contains('vb-full') ? 'full' : 'golden';
    return s.classList.contains('hidden') ? 'hidden' : 'closed';
  });
  const waitBand = async (want, ms) => {
    const until = Date.now() + ms;
    let got = await band();
    while (got !== want && Date.now() < until) { await page.waitForTimeout(100); got = await band(); }
    return got;
  };
  // What is marked: in each copy the cells wearing each mark, as the first
  // cell's text and its column ("svc-5:3"), and the blocks wearing one. What
  // a mark is drawn with: the table's own shadow and animation, and a cell's.
  const marks = () => page.evaluate(() => {
    const cellsWith = (article, cls) => [...article.querySelectorAll(`td.${cls}, th.${cls}`)]
      .map((cell) => `${cell.parentElement.children[0].textContent.trim()}:${[...cell.parentElement.children].indexOf(cell)}`).join(' ');
    const copy = (sel) => {
      const article = document.querySelector(`${sel} .md-viewer-body`);
      const table = article.querySelector('table');
      return {
        bar: cellsWith(article, 'md-change-bar'),
        pulse: cellsWith(article, 'md-change-pulse'),
        cut: cellsWith(article, 'md-change-cut'),
        cutPulse: cellsWith(article, 'md-change-cut-pulse'),
        landed: cellsWith(article, 'md-landing-target'),
        blocks: [...article.querySelectorAll(':is(.md-change-bar, .md-change-pulse, .md-landing-target, .md-landing-pulse):not(td, th)')]
          .map((el) => el.tagName.toLowerCase()).join(' '),
        table: `${getComputedStyle(table).boxShadow} ${getComputedStyle(table).animationName} ${getComputedStyle(table).backgroundColor}`,
      };
    };
    return { left: copy('.primary'), right: copy('.secondary') };
  });
  // How cell (first cell's text, column) is drawn, and whether a page shows it.
  const cellAt = (name, col) => page.evaluate(([name, col]) => {
    let seen = null;
    for (const sel of ['.primary', '.secondary']) {
      const tr = [...document.querySelectorAll(`${sel} .md-viewer-body table tr`)].find((r) => r.children[0].textContent.trim() === name);
      if (!tr) continue;
      const cell = tr.children[col];
      const r = cell.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const style = getComputedStyle(cell);
      seen = seen || { shadow: style.boxShadow, animation: style.animationName, background: style.backgroundColor, radius: style.borderTopLeftRadius, classes: cell.className, shown: false };
      if (hit && cell.contains(hit)) seen.shown = true;
    }
    return seen;
  }, [name, col]);
  const scrollTop = () => page.locator('.primary .md-page-viewport').evaluate((pane) => pane.scrollTop);
  const GREEN = 'rgb(27, 141, 76)';
  // The sides of its outline a cell draws (top, right, bottom, left), read from how it is drawn.
  const outline = (drawn) => [['t', '0px 1.5px'], ['r', '-1.5px 0px'], ['b', '0px -1.5px'], ['l', '1.5px 0px']]
    .filter(([, offset]) => drawn.shadow.includes(`${GREEN} ${offset} 0px 0px inset`)).map(([side]) => side).join('');
  const BLUE = 'rgb(37, 99, 235)'; // where something was taken out
  const NONE = 'none none rgba(0, 0, 0, 0)';
  const edit = (rows, changes) => rows.map((line) => changes.reduce((text, [from, to]) => (text === from ? to : text), line));

  // --- a cell changes on the page being read, and one two pages on ---
  const before = await marks();
  assert.deepEqual([before.left.bar, before.left.blocks, before.left.table], ['', '', NONE], 'opened, nothing is marked');
  const top = await scrollTop();
  let rows = edit(ROWS, [
    [row(5), row(5).replace('| Ready |', '| Shipped |')],
    [row(40), row(40).replace('| Planned |', '| Blocked on review |')],
  ]);
  await serve(rows);
  await page.waitForTimeout(2500);
  let m = await marks();
  await shot('cells-pulse');
  assert.deepEqual([m.left.bar, m.right.bar], ['svc-5:3 svc-40:3', 'svc-5:3 svc-40:3'], 'the cells that changed wear the bar, in both copies');
  assert.deepEqual([m.left.pulse, m.right.pulse], ['svc-5:3 svc-40:3', 'svc-5:3 svc-40:3'], 'and they are what pulses');
  assert.deepEqual([m.left.blocks, m.left.table, m.right.blocks, m.right.table], ['', NONE, '', NONE], 'the table is not marked, and is drawn as it was');
  let cell = await cellAt('svc-5', 3);
  assert.ok(cell.shown && cell.animation === 'md-cell-change-pulse-kf' && cell.radius === '0px', `the changed cell on the page pulses, square to the cell (${JSON.stringify(cell)})`);
  assert.equal((await cellAt('svc-5', 2)).animation, 'none', 'the cell beside it does not');
  assert.equal(await scrollTop(), top, 'a page being read stays where it is');
  assert.equal((await cellAt('svc-40', 3)).shown, false, 'which leaves the other change pages below');

  // The pulse over, the cell's outline is what is left.
  await page.waitForTimeout(9500);
  cell = await cellAt('svc-5', 3);
  await shot('cell-outline');
  assert.ok(cell.animation === 'none' && outline(cell) === 'trbl', `the cell is outlined on all four sides (${JSON.stringify(cell)})`);
  assert.equal((await cellAt('svc-5', 2)).shadow, 'none', 'and the cell beside it none');
  m = await marks();
  assert.deepEqual([m.left.bar, m.left.pulse, m.left.table], ['svc-5:3 svc-40:3', '', NONE]);
  // Resting on the cell lights the words that changed in it.
  const p = await page.evaluate(() => {
    const tr = [...document.querySelectorAll('.primary .md-viewer-body table tr')].find((r) => r.children[0].textContent.trim() === 'svc-5');
    const r = tr.children[3].getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.move(p.x, p.y);
  await page.waitForTimeout(200);
  const lit = await page.evaluate(() => {
    const h = CSS.highlights.get('md-change-hover-exact');
    return h ? [...h].map((range) => range.toString()).join(' | ') : '';
  });
  await shot('cell-hover');
  assert.equal(lit, 'Shipped', 'resting on the cell lights what changed in it');
  await page.mouse.move(p.x, 40);

  // --- a row goes, and a row comes ---
  rows = rows.filter((line) => line !== row(8));
  rows.splice(rows.indexOf(row(11)), 0, '| svc-new | team-z | us-east-1 | Planned | Hold |');
  await serve(rows);
  await page.waitForTimeout(2500);
  m = await marks();
  await shot('row-out-row-in');
  assert.deepEqual([m.left.cut, m.right.cut], ['svc-7:0 svc-7:1 svc-7:2 svc-7:3 svc-7:4', 'svc-7:0 svc-7:1 svc-7:2 svc-7:3 svc-7:4'],
    'a row that went leaves a seam under the row above it');
  assert.equal(m.left.cutPulse, m.left.cut, 'which pulses');
  assert.equal(m.left.bar, 'svc-5:3 svc-new:0 svc-new:1 svc-new:2 svc-new:3 svc-new:4 svc-40:3', 'a new row is marked cell by cell, and the earlier marks keep their cells');
  assert.equal(m.left.pulse, 'svc-new:0 svc-new:1 svc-new:2 svc-new:3 svc-new:4', 'the new row is what pulses now');
  assert.deepEqual([m.left.blocks, m.left.table], ['', NONE], 'and still not the table');
  cell = await cellAt('svc-7', 1);
  assert.ok(cell.shown && cell.animation === 'md-cell-change-pulse-kf', `the seam pulses along the row (${JSON.stringify(cell)})`);
  await page.waitForTimeout(9500);
  cell = await cellAt('svc-7', 1);
  await shot('seam');
  assert.ok(cell.animation === 'none' && cell.shadow.includes(`${BLUE} 0px -2px 0px 0px inset`), `and stays as a line under it, in the blue of a deletion (${JSON.stringify(cell)})`);
  assert.equal(outline(cell), '', 'a seam is a line, and outlines nothing');
  // The new row is one box: its cells draw no edge between them.
  assert.deepEqual([outline(await cellAt('svc-new', 0)), outline(await cellAt('svc-new', 2)), outline(await cellAt('svc-new', 4))],
    ['tbl', 'tb', 'trb'], 'a new row is outlined as one box');

  // --- full screen shows the same marks on the same cells ---
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: 'Table only', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-table-focus') && document.querySelector('.md-viewer-scroll:is(:fullscreen, :popover-open)'));
  await page.waitForTimeout(1200);
  m = await marks();
  cell = await cellAt('svc-5', 3);
  await shot('full-screen');
  assert.equal(m.left.bar, 'svc-5:3 svc-new:0 svc-new:1 svc-new:2 svc-new:3 svc-new:4 svc-40:3', 'full screen the same cells wear the bar');
  assert.ok(cell.shown && outline(cell) === 'trbl', `drawn the same (${JSON.stringify(cell)})`);
  // A change while it is up pulses its cell there.
  rows = edit(rows, [[row(3), row(3).replace('| Hold |', '| Ship |')]]);
  await serve(rows);
  await page.waitForTimeout(2500);
  m = await marks();
  cell = await cellAt('svc-3', 4);
  await shot('full-screen-change');
  assert.ok(await page.evaluate(() => !!document.querySelector('.md-viewer-scroll:is(:fullscreen, :popover-open)')), 'the table stays full screen through the change');
  assert.equal(m.left.pulse, 'svc-3:4', 'a change full screen pulses its cell');
  assert.ok(cell.shown && cell.animation === 'md-cell-change-pulse-kf', `in the cell (${JSON.stringify(cell)})`);
  // The table is left for the three columns, and the two columns are one
  // press from there.
  await page.locator('.md-full-view-close').click();
  await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'));
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'Two columns', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.md-viewer-scroll:is(:fullscreen, :popover-open)') && !document.querySelector('.md-viewer-scroll').classList.contains('md-full-view'));
  await page.waitForTimeout(800);
  await page.keyboard.press('Escape'); // the cell clicked to expand the table is armed no longer
  await page.waitForTimeout(300);

  // --- out of a roll-up, the three columns come up on the changed cell ---
  await page.locator('.primary .md-page-viewport').evaluate((pane) => { pane.scrollTop = 0; });
  await terminal.focus();
  await page.keyboard.type('x');
  await page.keyboard.press('Control+U');
  assert.equal(await waitBand('hidden', 2000), 'hidden', 'typing rolls the band up');
  rows = edit(rows, [[row(44), row(44).replace('| Ship |', '| Hold |')]]);
  await serve(rows);
  assert.equal(await waitBand('full', 6000), 'full', 'the change brings the band up');
  await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'), null, { timeout: 6000 });
  await page.waitForTimeout(2600); // the column has settled on its place
  cell = await cellAt('svc-44', 4);
  await shot('landed-on-changed-cell');
  assert.ok(cell.shown, 'in the three columns, where the changed cell is on the screen');
  assert.equal((await cellAt('svc-1', 0)).shown, false, 'which is not the table\'s first');
  m = await marks();
  assert.equal(m.left.pulse, 'svc-44:4', 'and the cell is what pulses');

  // --- a jump to a line of the table lands on its row ---
  // The doc is closed, and its path with the row's line, as an agent prints
  // it in the terminal, is clicked.
  const line = source(rows).split('\n').indexOf(row(30)) + 1;
  await page.evaluate(() => document.querySelector('.vb-shell.vb-md.open .vb-close').click());
  await page.waitForTimeout(500);
  await app.evaluate(({ BrowserWindow }, data) => BrowserWindow.getAllWindows()[0].webContents
    .send('pty-output', data), `\x1b[2J\x1b[HSee ${DOC}:${line}\r\n\r\n`);
  await page.waitForTimeout(1500);
  const link = await page.evaluate(() => Array.from(document.querySelectorAll('.xterm-decoration'))
    .map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0)
    .map((r) => ({ x: r.left + r.width - 6, y: r.top + r.height / 2 }))[0] || null);
  assert.ok(link, 'the path and its line are a link in the terminal');
  await page.mouse.move(link.x, link.y);
  await page.waitForTimeout(150);
  await page.mouse.click(link.x, link.y);
  await page.waitForSelector('.vb-shell.vb-md.open .md-landing-target', { timeout: 10_000 });
  await page.waitForTimeout(700);
  m = await marks();
  cell = await cellAt('svc-30', 2);
  await shot('landed-on-row');
  const landed = 'svc-30:0 svc-30:1 svc-30:2 svc-30:3 svc-30:4';
  assert.deepEqual([m.left.landed, m.right.landed], [landed, landed], 'a jump to a line of the table marks that row, in both copies');
  assert.equal(m.left.blocks, '', 'and not the table');
  assert.ok(cell.shown && cell.background !== 'rgba(0, 0, 0, 0)', `the row is on the page and tinted (${JSON.stringify(cell)})`);
  assert.equal((await cellAt('svc-1', 0)).shown, false, 'the page turned to is the row\'s');
  assert.equal((await cellAt('svc-29', 2)).background, 'rgba(0, 0, 0, 0)', 'the row above is not tinted');

  // --- a column goes: a seam down the cells that closed up ---
  rows = rows.map((line) => line.replace(/^(\|[^|]*\|[^|]*\|)[^|]*\|/, '$1'));
  await app.evaluate((_, [doc, content, mtimeMs]) => { globalThis.__tableDoc = { doc, content, mtimeMs }; },
    [DOC, source(rows).replace('| Service | Owner | Region |', '| Service | Owner |').replace('| --- | --- | --- | --- | --- |', '| --- | --- | --- | --- |'), version++]);
  await page.waitForTimeout(2500);
  cell = await cellAt('svc-31', 2);
  await shot('column-out');
  assert.ok(cell.shown && cell.animation === 'md-cell-change-pulse-kf', `the cell that closed up pulses along its left edge (${JSON.stringify(cell)})`);
  cell = await cellAt('svc-30', 2);
  assert.ok(cell.animation === 'md-cell-change-pulse-kf' && cell.shadow.includes(`${BLUE} 2px 0px 0px 0px inset`), `and so does the one on the row landed on, its line drawn through the flash (${JSON.stringify(cell)})`);
  await page.waitForTimeout(9500);
  cell = await cellAt('svc-31', 2);
  await shot('column-seam');
  assert.ok(cell.shown && cell.animation === 'none' && cell.shadow.includes(`${BLUE} 2px 0px 0px 0px inset`), `and keeps a blue line down it (${JSON.stringify(cell)})`);
  assert.equal((await cellAt('svc-31', 1)).shadow, 'none', 'the cell before it wears nothing');
  // The row landed on is tinted still, and the line runs through it unbroken.
  cell = await cellAt('svc-30', 2);
  assert.ok(cell.shadow.includes(`${BLUE} 2px 0px 0px 0px inset`), `the landed row keeps the line (${JSON.stringify(cell)})`);
  m = await marks();
  assert.deepEqual([m.left.bar, m.left.blocks], ['', ''], 'nothing is marked as changed');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('ALL PASS');
} finally {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
