// End-to-end: the terminal under the markdown viewer's single column.
//
// The column leaves the screen's bottom centre to the live terminal
// (src/terminal-dock.js): the terminal itself, moved into the view, at a
// reading width and its own height, its last rows showing. What is typed
// there reaches the shell, whose answer is drawn there, and the column stays
// up through it; a key in it is the CLI's, Esc included. A table full screen
// has the screen to itself. The terminal's size is asked to change once on
// the way in and once when the terminal is next in sight, its height never:
// read here off the pty's own resizes and off `stty size`.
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
  await app.evaluate(({ ipcMain }) => {
    globalThis.__resizes = [];
    ipcMain.on('pty-resize', (_event, size) => globalThis.__resizes.push(`${size.cols}x${size.rows}`));
  });
  await page.evaluate(() => {
    window.__out = '';
    window.pty.onData((chunk) => { window.__out = (window.__out + (typeof chunk === 'string' ? chunk : '')).slice(-20000); });
  });
  // The resizes the pty was sent since the terminal's size at home was read.
  let settled = 0;
  const allResizes = () => app.evaluate(() => globalThis.__resizes.slice());
  const resizes = async () => (await allResizes()).slice(settled);
  // What the shell says its terminal's size is, typed where the keyboard is.
  const sttySize = async () => {
    await page.evaluate(() => { window.__out = ''; });
    await page.keyboard.type('stty size');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /\d+ \d+\r?\n/.test(window.__out), null, { timeout: 10_000 });
    const [, rows, cols] = (await page.evaluate(() => window.__out)).match(/(\d+) (\d+)\r?\n/);
    return { cols: Number(cols), rows: Number(rows) };
  };
  await page.locator('.xterm-helper-textarea').focus();
  await page.waitForTimeout(800); // the window's new size has reached the grid
  const home = await sttySize();
  settled = (await allResizes()).length;
  assert.ok(home.cols > 100 && home.rows > 20, `the terminal at home is wide: ${home.cols}x${home.rows}`);
  await page.keyboard.type(`echo ${DOC}`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url'));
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
      fullscreen: document.fullscreenElement === scroll,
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
    return scroll.classList.contains('md-column-focus') && document.fullscreenElement === scroll;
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


  const toggleChord = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('viewer-shortcut', 'toggle'));
  const rect = (el) => { const b = el.getBoundingClientRect(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height }; };
  const dock = () => page.evaluate(`(() => {
    const rect = ${rect.toString()};
    const scroll = document.querySelector('.md-viewer-scroll');
    const frame = document.querySelector('.at-terminal-dock');
    const rows = document.querySelector('.at-terminal-dock-rows');
    const terminal = document.getElementById('terminal');
    const active = document.activeElement;
    return {
      column: scroll.classList.contains('md-column-focus'),
      table: scroll.classList.contains('md-table-focus'),
      band: (document.querySelector('.vb-shell.vb-md') || {}).className || '',
      frame: frame && frame.getClientRects().length ? rect(frame) : null,
      rows: rows && rows.getClientRects().length ? rect(rows) : null,
      terminal: rect(terminal),
      screen: rect(document.querySelector('.xterm-screen')),
      pane: rect(document.querySelector('.primary .md-page-viewport')),
      bar: document.querySelector('.md-full-view-bar') ? rect(document.querySelector('.md-full-view-bar')) : null,
      docked: !!frame && frame.contains(terminal),
      home: terminal.parentNode === document.body,
      focused: !!frame && frame.classList.contains('focused'),
      keyboard: terminal.contains(active) ? 'terminal' : scroll.contains(active) ? 'view' : 'elsewhere',
      composer: !!document.querySelector('.primary .md-comment-card textarea'),
      width: window.innerWidth,
      height: window.innerHeight,
    };
  })()`);
  const docked = () => page.waitForFunction(() => {
    const frame = document.querySelector('.at-terminal-dock');
    return !!frame && frame.contains(document.getElementById('terminal'));
  }, null, { timeout: 15_000 });
  const header = () => page.evaluate(() => {
    const r = document.querySelector('.primary .md-viewer-body thead th').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  const tableUp = () => page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-table-focus'));

  // --- a table full screen never shows the terminal, and asks nothing of it ---
  {
    const at = await header();
    await page.mouse.dblclick(at.x, at.y);
    await tableUp();
    await settle();
    const d = await dock();
    assert.ok(d.table && !d.frame && d.home, 'a table from the pages has the screen to itself');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.md-viewer-scroll').classList.contains('md-table-focus'));
    await settle();
    await page.keyboard.press('Escape'); // the table, armed on the pages
    assert.deepEqual(await resizes(), [], 'and the terminal was not resized for it');
  }

  // --- the column: the terminal under it, at the bottom centre ---
  let at = await beside('Paragraph 3 ');
  await page.mouse.dblclick(at.x, at.y);
  await entered();
  await docked();
  await page.waitForTimeout(400);
  let d = await dock();
  await shot('column-with-terminal');
  assert.ok(d.column && d.docked && !d.home, 'the terminal is in the column');
  assert.ok(Math.abs((d.frame.left + d.frame.right) / 2 - d.width / 2) <= 2, `in the centre: ${JSON.stringify(d.frame)}`);
  assert.ok(Math.abs(d.frame.bottom - d.bar.top) <= 1, `on the view's bar: ${d.frame.bottom} / ${d.bar.top}`);
  assert.ok(d.pane.bottom <= d.frame.top + 1, `the document ends where it begins: ${d.pane.bottom} / ${d.frame.top}`);
  const cell = d.screen.height / home.rows;
  assert.ok(Math.abs(d.rows.height - 16 * cell) <= 1, `sixteen whole rows of it show: ${d.rows.height} / ${cell}`);
  assert.ok(d.screen.height > d.rows.height + cell && d.screen.top <= d.rows.top + 1 && d.screen.bottom >= d.rows.bottom - 1,
    `through a window on a terminal as tall as it was: ${JSON.stringify([d.screen, d.rows])}`);
  assert.ok(Math.abs(d.screen.top - d.rows.top) <= 1, 'a screen the shell has barely begun shows from its top, where the prompt is');
  assert.deepEqual(await resizes(), [`100x${home.rows}`], 'one resize: narrower, and as tall');
  {
    const b = await block('Paragraph 3 ');
    assert.ok(b && Math.abs(b.middle) <= 2, `the block asked for is in the middle of what is left: ${b && b.middle}`);
  }
  assert.equal(d.keyboard, 'view', 'the keyboard is the document\'s');
  assert.ok(!d.focused, 'and the terminal is not marked');

  // --- typing in it ---
  await page.mouse.click(d.rows.left + 200, d.rows.bottom - 30);
  await page.waitForTimeout(300);
  d = await dock();
  assert.ok(d.keyboard === 'terminal' && d.focused, 'a click in the terminal takes the keyboard there');
  assert.ok(d.column && d.band.includes('open'), 'and the column stays up');
  const narrow = await sttySize();
  assert.deepEqual(narrow, { cols: 100, rows: home.rows }, 'the shell answers there, at the size the column gave it');
  await page.keyboard.type('echo dock-$((40+2))');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__out.includes('dock-42'));
  await page.waitForTimeout(300);
  await shot('typed-in-terminal');
  d = await dock();
  assert.ok(d.column && d.docked && d.band.includes('open'), 'typing leaves the column up');
  await page.keyboard.type('seq 1 60');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /\b60\r?\n/.test(window.__out));
  await page.waitForTimeout(400);
  d = await dock();
  await shot('terminal-filled');
  assert.ok(Math.abs(d.screen.bottom - d.rows.bottom) <= 1, `a screen that has filled shows its last rows: ${d.screen.bottom} / ${d.rows.bottom}`);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  await page.waitForTimeout(400);
  d = await dock();
  assert.ok(d.column && d.keyboard === 'terminal', 'Esc and Tab there are the CLI\'s');
  await page.keyboard.press('Control+c'); // a fresh prompt, whatever the shell made of those two
  await page.waitForTimeout(300);

  // --- the keyboard, between the two ---
  await toggleChord();
  await page.waitForTimeout(300);
  d = await dock();
  assert.ok(d.keyboard === 'view' && !d.focused, 'the toggle chord gives the keyboard to the document');
  const before = (await view()).scrollTop;
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(300);
  assert.ok((await view()).scrollTop > before, 'whose keys scroll it');
  await toggleChord();
  await page.waitForTimeout(300);
  d = await dock();
  assert.ok(d.keyboard === 'terminal' && d.focused, 'and back to the terminal');
  at = await page.evaluate(() => {
    const vp = document.querySelector('.primary .md-page-viewport').getBoundingClientRect();
    const p = [...document.querySelectorAll('.primary .md-viewer-body > p')].find((el) => { const r = el.getBoundingClientRect(); return r.top > vp.top + 20 && r.bottom < vp.bottom - 20; });
    const r = p.getBoundingClientRect();
    return { x: r.left + 60, y: r.top + 12 };
  });
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(300);
  await page.keyboard.type('n');
  await page.waitForTimeout(400);
  d = await dock();
  await shot('comment-beside-terminal');
  assert.ok(d.composer && d.keyboard === 'view' && !d.focused, 'a click on the document takes it back: a letter starts a comment');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // --- a table over the column ---
  at = await header();
  await page.mouse.dblclick(at.x, at.y);
  await tableUp();
  await page.waitForTimeout(400);
  d = await dock();
  await shot('table-over-column');
  assert.ok(d.table && !d.frame && d.home, 'a table over the column has the screen to itself');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'));
  await docked();
  await page.waitForTimeout(400);
  d = await dock();
  await shot('column-again');
  assert.ok(d.column && d.docked && d.frame && Math.abs(d.rows.height - 16 * cell) <= 1, 'and the column has its terminal back');
  await page.keyboard.press('Escape'); // the table it came back to, armed
  await page.waitForTimeout(300);

  // --- out to pages that cover the terminal, and in again ---
  await page.locator('.md-full-view-close').click();
  await left();
  await settle();
  d = await dock();
  await shot('pages-after');
  assert.ok(d.home && !d.frame && d.band.includes('open') && d.band.includes('vb-full'), 'back on the pages, the terminal is home under them');
  assert.ok(Math.abs(d.terminal.width - d.width) <= 1 && d.terminal.height > 16 * cell + 1, `in its own box: ${JSON.stringify(d.terminal)}`);
  assert.deepEqual(await resizes(), [`100x${home.rows}`], 'at the column\'s width still: nobody sees it there');
  at = await beside('Paragraph 3 ');
  await page.mouse.dblclick(at.x, at.y);
  await entered();
  await docked();
  await settle();
  await page.locator('.md-full-view-close').click();
  await left();
  await settle();
  assert.deepEqual(await resizes(), [`100x${home.rows}`], 'so the column again, and out again, cost it nothing');

  // --- the terminal in sight again ---
  await toggleChord();
  await page.waitForFunction(() => !document.querySelector('.vb-shell.vb-md.open'));
  await page.waitForTimeout(800);
  await shot('terminal-at-home');
  assert.deepEqual(await resizes(), [`100x${home.rows}`, `${home.cols}x${home.rows}`], 'rolled up, the band shows a terminal at its own width again');
  await page.locator('.xterm-helper-textarea').focus();
  assert.deepEqual(await sttySize(), home, 'which the shell agrees with');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('ALL PASS');
} finally {
  await app.close();
}
