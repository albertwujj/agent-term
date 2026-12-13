// End-to-end: Cmd/Ctrl+F in the markdown viewer's full-screen views.
//
// The search bar is the window's, and a full-screen view covers the window,
// so there the bar is drawn inside the view (renderer.js placeSearchBar). A
// match is scrolled to where the pages would turn to it, a table full screen
// searches the table it shows, Esc closes the search before it closes the
// view, and leaving the view closes the search. On the pages the bar is
// where it was, and its Esc closes the search alone.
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

const para = (i) => `Paragraph ${i} of the plan, with enough words in it to wrap onto a second and a third line of the page at this measure, so that a block has some height to be put in the middle of a screen.`;
const sourceWith = ({ lead = [], edit = {} } = {}) => [
  '# Reading plan',
  '',
  ...lead,
  ...Array.from({ length: 48 }, (_, k) => {
    const i = k + 1;
    const lines = [edit[i] || para(i), ''];
    if (i % 12 === 0) lines.push(`## Section ${i / 12}`, '');
    if (i === 20) lines.push('- a first item of a list', '- a second item of the list', '');
    // A table of forty rows, and a paragraph after it that names two of them.
    if (i === 4) {
      lines.push('| Service | Owner | Status |', '| --- | --- | --- |',
        ...Array.from({ length: 40 }, (_, r) => `| svc-${r + 1} | team-${r % 5} | ${r % 3 ? 'Ready' : 'Planned'} |`),
        '', 'The table above lists svc-3 and svc-30 among others.', '');
    }
    return lines;
  }).flat(),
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
  await page.setViewportSize({ width: 1500, height: 900 });
  await app.evaluate(({ ipcMain }, [doc, source]) => {
    globalThis.__doc = { source, mtimeMs: 1 };
    globalThis.__store = { version: 1, turn: 0, threads: [] };
    globalThis.__sent = [];
    const file = () => ({ success: true, path: doc, content: globalThis.__doc.source, mtimeMs: globalThis.__doc.mtimeMs, size: globalThis.__doc.source.length });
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
  }, [DOC, sourceWith()]);
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type(`echo ${DOC}`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url'));
  await showPages(app, page);
  await page.waitForSelector('.vb-shell.vb-md.open .md-viewer-body h1');
  await page.waitForTimeout(600);

  let shots = 0;
  const shot = async (name) => {
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${String(++shots).padStart(2, '0')}-${name}.png`) });
  };
  // The paragraph that starts with `words`, in the copy a page really shows:
  // its box, the page's column of text, and the page's window.
  const block = (words) => page.evaluate((words) => {
    for (const sel of ['.primary', '.secondary']) {
      const article = document.querySelector(`${sel} .md-viewer-body`);
      const vp = article.parentElement.getBoundingClientRect();
      if (!vp.height) continue;
      const el = [...article.querySelectorAll('[data-md-anchor-id]')].find((b) => b.textContent.trim().startsWith(words));
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom <= vp.top || r.top >= vp.bottom) continue;
      const a = article.getBoundingClientRect();
      const pad = parseFloat(getComputedStyle(article).paddingLeft);
      return {
        pane: sel.slice(1), top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height,
        textLeft: a.left + pad, textRight: a.right - pad, vpTop: vp.top, vpBottom: vp.bottom, vpHeight: vp.height,
        middle: (r.top + r.bottom) / 2 - (vp.top + vp.bottom) / 2,
      };
    }
    return null;
  }, words);
  const view = () => page.evaluate(() => {
    const scroll = document.querySelector('.md-viewer-scroll');
    const vp = document.querySelector('.primary .md-page-viewport');
    const article = document.querySelector('.primary .md-viewer-body');
    const a = article.getBoundingClientRect();
    const hint = document.querySelector('.md-bar-hint');
    return {
      column: scroll.classList.contains('md-column-focus'),
      table: scroll.classList.contains('md-table-focus'),
      fullscreen: (document.fullscreenElement === scroll || scroll.matches(':popover-open')),
      scrollTop: Math.round(vp.scrollTop),
      articleLeft: Math.round(a.left), articleRight: Math.round(a.right), width: window.innerWidth,
      secondaryShown: document.querySelector('.secondary .md-page-viewport').getClientRects().length > 0,
      hint: hint && hint.classList.contains('on') ? hint.textContent : '',
      hintInView: !!(hint && hint.closest('.md-full-view-bar')),
      count: (() => {
        const group = document.querySelector('.md-full-view-pending');
        return group && !group.hidden ? group.querySelector('.md-full-view-count').textContent : '';
      })(),
      composer: !!document.querySelector('.primary .md-comment-card textarea'),
      queued: [...document.querySelectorAll('.primary .md-queued-comment-mark')].map((el) => el.textContent.trim()),
      focusInView: scroll.contains(document.activeElement),
      toast: (document.querySelector('.md-full-view-toast') || {}).textContent || '',
      spread: (document.querySelector('.md-spread-count') || {}).textContent || '',
    };
  });
  const entered = () => page.waitForFunction(() => {
    const scroll = document.querySelector('.md-viewer-scroll');
    return scroll.classList.contains('md-column-focus') && (document.fullscreenElement === scroll || scroll.matches(':popover-open'));
  });
  const left = () => page.waitForFunction(() => !document.fullscreenElement
    && !document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'));
  // The window's own animation, where it has one, is over.
  const settle = () => page.waitForTimeout(1600);
  const beside = async (words, side = 'left') => {
    const b = await block(words);
    assert.ok(b, `the block "${words}" is on a page`);
    return { x: side === 'left' ? b.textLeft - 12 : b.textRight + 12, y: b.top + Math.min(b.height / 2, 14), b };
  };

  const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
  // The search as it stands: where the bar is and whether a click reaches
  // it, what is marked, and where the current match is.
  const search = () => page.evaluate(() => {
    const bar = document.getElementById('search-bar');
    const r = bar.getBoundingClientRect();
    const hit = r.width ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
    const scroll = document.querySelector('.md-viewer-scroll');
    const pane = document.querySelector('.primary .md-page-viewport');
    const vp = pane.getBoundingClientRect();
    const current = document.querySelector('.primary mark.md-search-match.current');
    const cr = current ? current.getBoundingClientRect() : null;
    const head = scroll.classList.contains('md-table-focus') ? document.querySelector('.primary table thead').getBoundingClientRect().bottom : vp.top;
    return {
      shown: bar.style.display !== 'none',
      inView: scroll.contains(bar),
      // In the window, before the terminal, which beside the column is away
      // in the view itself (src/terminal-dock.js).
      home: bar.parentElement === document.body && !bar.previousElementSibling
        && (bar.nextElementSibling?.id === 'terminal' || !!document.querySelector('.at-terminal-side #terminal')),
      reachable: !!hit && bar.contains(hit),
      onScreen: r.width > 0 && r.top >= 0 && r.right <= window.innerWidth,
      count: document.getElementById('search-count').textContent,
      marks: document.querySelectorAll('.primary mark.md-search-match').length,
      current: current ? current.closest('tr, p, li, h1, h2').textContent.trim().slice(0, 14) : '',
      // Clear of a table's header row, which stays at the top of its view.
      currentInSight: !!cr && cr.top >= head && cr.bottom <= vp.top + pane.clientHeight,
      currentOff: cr ? Math.round((cr.top + cr.bottom) / 2 - (head + vp.top + pane.clientHeight) / 2) : null,
      focus: document.activeElement.id || document.activeElement.className,
      band: !!document.querySelector('.vb-shell.vb-md.open'),
      column: scroll.classList.contains('md-column-focus'),
      table: scroll.classList.contains('md-table-focus'),
      fullscreen: (document.fullscreenElement === scroll || scroll.matches(':popover-open')),
      scrollTop: Math.round(pane.scrollTop),
    };
  });
  const find = async (query) => {
    await page.keyboard.press(`${MOD}+f`);
    await page.waitForFunction(() => document.activeElement.id === 'search-input');
    await page.keyboard.press(`${MOD}+a`);
    await page.keyboard.type(query);
    await page.waitForFunction((query) => document.getElementById('search-input').value === query
      && /\d|No results/.test(document.getElementById('search-count').textContent), query);
    await page.waitForTimeout(300);
  };

  // --- on the pages the bar is the window's, and its Esc is the search's ---
  let p = await block('Paragraph 3 ');
  await page.mouse.click(p.left + 40, p.top + 12);
  await page.keyboard.press('Escape');
  await find('Paragraph 4');
  let s = await search();
  assert.ok(s.shown && s.home && !s.inView && s.reachable, `on the pages the bar is in the window (${JSON.stringify(s)})`);
  assert.equal(s.count, '1 of 10', 'and counts the document\'s matches');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  s = await search();
  assert.ok(!s.shown && s.marks === 0, `Esc in the search field closes the search (${JSON.stringify(s)})`);
  assert.ok(s.band, 'and leaves the document up');

  // --- in the column ---
  const at = await beside('Paragraph 2 ');
  await page.mouse.dblclick(at.x, at.y);
  await entered();
  await settle();
  const before = (await search()).scrollTop;
  await find('Paragraph 4');
  s = await search();
  assert.ok(s.shown && s.inView && s.reachable && s.onScreen, `in the column the bar is drawn in the view, in reach (${JSON.stringify(s)})`);
  assert.equal(s.count, '1 of 10', 'the search counts the document\'s matches');
  assert.equal(s.focus, 'search-input', 'the keyboard stays in the field while the page is marked');
  assert.ok(s.current.startsWith('Paragraph 4 of') && s.currentInSight, `the first match from where the reader is, is in sight (${JSON.stringify(s)})`);
  await shot('column-search');
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Enter'); await page.waitForTimeout(250); }
  s = await search();
  assert.equal(s.count, '4 of 10', 'Enter steps through the matches');
  assert.ok(s.current.startsWith('Paragraph 42') && s.currentInSight, `and the column scrolls to each (${JSON.stringify(s)})`);
  assert.ok(s.scrollTop > before + 1000, 'a long way down the document');
  await shot('column-search-far');
  await page.keyboard.press('Shift+Enter');
  await page.waitForTimeout(250);
  s = await search();
  assert.ok(s.count === '3 of 10' && s.current.startsWith('Paragraph 41') && s.currentInSight, `Shift+Enter steps back (${JSON.stringify(s)})`);
  const kept = s.scrollTop;
  await page.locator('#search-next').click();
  await page.waitForTimeout(250);
  s = await search();
  assert.ok(s.count === '4 of 10' && s.scrollTop === kept, `the bar's own button steps too, to a match already in sight (${JSON.stringify(s)})`);
  // Esc from the bar's button, which is not the field.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  s = await search();
  assert.ok(!s.shown && s.home && s.marks === 0, `Esc closes the search and the bar goes back to the window (${JSON.stringify(s)})`);
  assert.ok(s.column && s.fullscreen, 'and the column is still up');
  assert.ok(s.focus.includes('md-viewer-scroll'), `with the keyboard (${s.focus})`);
  // A letter of a query is no comment: arm a block, then search.
  const armed = await page.evaluate(() => {
    const vp = document.querySelector('.primary .md-page-viewport').getBoundingClientRect();
    const el = [...document.querySelectorAll('.primary .md-viewer-body p')].find((b) => { const r = b.getBoundingClientRect(); return r.top > vp.top + 100 && r.bottom < vp.bottom - 100; });
    const r = el.getBoundingClientRect();
    return { x: r.left + 60, y: r.top + 12 };
  });
  await page.mouse.click(armed.x, armed.y);
  await page.waitForTimeout(250);
  await find('svc-3');
  s = await search();
  assert.equal(s.count.replace(/^\d+/, 'n'), 'n of 13', 'the column searches the whole document: the table\'s rows and the paragraph under it');
  assert.equal(await page.locator('.md-comment-card textarea').count(), 0, 'and typing a query over an armed block opens no comment');
  // Leaving the view closes the search.
  await page.locator('.md-full-view-pages').click();
  await left();
  await settle();
  s = await search();
  assert.ok(!s.shown && s.home && s.marks === 0 && !s.column, `leaving the column closes the search (${JSON.stringify(s)})`);

  // --- in a table full screen ---
  assert.ok(s.band, 'and the document is on its pages');
  await page.evaluate(() => { document.querySelector('.primary .md-page-viewport').scrollTop = 0; });
  await page.waitForTimeout(300);
  const header = await page.evaluate(() => {
    for (const sel of ['.primary', '.secondary']) {
      const table = document.querySelector(`${sel} .md-viewer-body table`);
      const vp = table.closest('.md-page-viewport').getBoundingClientRect();
      for (const th of table.querySelectorAll('th')) {
        const r = th.getBoundingClientRect();
        if (r.height && r.top > vp.top + 10 && r.bottom < vp.bottom - 10) return { x: r.left + r.width - 12, y: r.top + r.height / 2 };
      }
    }
    return null;
  });
  assert.ok(header, 'the table\'s header is on a page');
  await page.mouse.dblclick(header.x, header.y);
  await page.waitForFunction(() => {
    const scroll = document.querySelector('.md-viewer-scroll');
    return scroll.classList.contains('md-table-focus') && (document.fullscreenElement === scroll || scroll.matches(':popover-open'));
  });
  await settle();
  await find('svc-3');
  s = await search();
  assert.ok(s.shown && s.inView && s.reachable && s.onScreen, `in the table the bar is drawn in the view (${JSON.stringify(s)})`);
  assert.equal(s.count, '1 of 11', 'the search is of the table shown: the paragraph under it is not counted');
  assert.ok(s.current.startsWith('svc-3') && s.currentInSight, `the first match is in sight (${JSON.stringify(s)})`);
  await shot('table-search');
  for (let i = 0; i < 9; i++) { await page.keyboard.press('Enter'); await page.waitForTimeout(200); }
  s = await search();
  assert.equal(s.count, '10 of 11', 'Enter steps through the table\'s matches');
  assert.ok(s.current.startsWith('svc-38') && s.currentInSight && s.scrollTop > 300, `and the table scrolls to a row far down, clear of its header (${JSON.stringify(s)})`);
  await shot('table-search-far');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  s = await search();
  assert.ok(s.count === '1 of 11' && s.current.startsWith('svc-3') && s.currentInSight, `past the last match the search is at the first again (${JSON.stringify(s)})`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  s = await search();
  assert.ok(!s.shown && s.home && s.table && s.fullscreen, `Esc closes the search and leaves the table up (${JSON.stringify(s)})`);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'));
  await settle();
  s = await search();
  assert.ok(!s.shown && !s.table && s.fullscreen, `and the next Esc leaves the table for the three columns (${JSON.stringify(s)})`);

  assert.deepEqual(errors, [], 'no page errors');
  console.log('ALL PASS');
} finally {
  await app.close();
}
