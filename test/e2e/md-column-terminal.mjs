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
//
// On a screen with room beside the column, what has scrolled out of those
// last rows is drawn in the margins: the rows just above them on the right,
// the rows above those on the left, so the three read on from one another.
// The wheel over a margin scrolls all three, a press on one gives the
// terminal the keyboard, and its text is selected and copied as text.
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
  // A screen with too little beside the column for the margins: the terminal
  // is under the column alone, at a reading width.
  await page.setViewportSize({ width: 1360, height: 900 });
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


  const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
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

  // --- a wide screen: the margins ---
  await page.setViewportSize({ width: 2400, height: 1300 });
  await page.waitForTimeout(1000);
  const wideHome = await sttySize();
  await page.keyboard.type('for i in $(seq 1 400); do echo "line $i of the output"; done');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /line 400 of the output\r?\n/.test(window.__out), null, { timeout: 15_000 });
  await page.waitForTimeout(500);
  settled = (await allResizes()).length;
  await toggleChord();
  await page.waitForSelector('.vb-shell.vb-md.open');
  await page.waitForTimeout(800);
  at = await beside('Paragraph 3 ');
  await page.mouse.dblclick(at.x, at.y);
  await entered();
  await docked();
  await page.waitForTimeout(600);
  // The line numbers each of the three shows, top to bottom.
  const three = () => page.evaluate(() => {
    const rect = (el) => { const b = el.getBoundingClientRect(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height }; };
    const number = (text) => { const m = /^line (\d+) of the output/.exec(text); return m ? Number(m[1]) : null; };
    const side = (name) => {
      const pane = document.querySelector(`.at-terminal-margin.${name}`);
      if (!pane || !pane.getClientRects().length) return null;
      const rows = [...pane.children].map((row) => row.textContent);
      return { box: rect(pane), rows: rows.length, numbers: rows.map(number).filter((n) => n !== null), focused: pane.classList.contains('focused') };
    };
    const win = document.querySelector('.at-terminal-dock-rows').getBoundingClientRect();
    const shown = [...document.querySelectorAll('.xterm-rows > div')].filter((row) => {
      const b = row.getBoundingClientRect();
      return b.top >= win.top - 1 && b.bottom <= win.bottom + 1;
    }).map((row) => number(row.textContent)).filter((n) => n !== null);
    return {
      left: side('left'), right: side('right'), window: shown,
      frame: rect(document.querySelector('.at-terminal-dock')),
      rowsWindow: rect(document.querySelector('.at-terminal-dock-rows')),
      article: rect(document.querySelector('.primary .md-viewer-body')),
      width: window.innerWidth,
    };
  });
  let w = await three();
  await shot('three-way');
  assert.ok(w.left && w.right, 'beside a column with room on both sides there are two margins');
  assert.ok(w.left.box.right <= w.article.left - 8 && w.right.box.left >= w.article.right + 8, `clear of the document: ${JSON.stringify([w.left.box, w.article, w.right.box])}`);
  assert.ok(w.left.box.left >= 0 && w.right.box.right <= w.width, 'and of the screen\'s edges');
  assert.ok(w.left.box.bottom <= w.frame.top - 8 && w.right.box.bottom <= w.frame.top - 8 && w.left.box.top >= 0, 'above the terminal\'s window');
  assert.ok(Math.abs(w.left.box.width - w.right.box.width) <= 1 && w.left.rows === w.right.rows && w.left.rows >= 8, `the same size: ${w.left.rows} rows`);
  const wideCols = Number((await resizes())[0].split('x')[0]);
  assert.deepEqual(await resizes(), [`${wideCols}x${wideHome.rows}`], 'one resize, to the width a margin holds, as tall as it was');
  assert.ok(wideCols >= 60 && wideCols <= 100 && wideCols < wideHome.cols, `between a CLI's least and a reading measure: ${wideCols}`);
  // Each holds the grid's columns: a margin with its padding, the window with the terminal's scrollbar strip.
  assert.ok(Math.abs((w.left.box.width - 20) - (w.rowsWindow.width - 10)) <= 2, `a margin is as wide as the grid: ${w.left.box.width} / ${w.rowsWindow.width}`);
  // Reading on: left, right, bottom.
  const follows = (v, label) => {
    assert.ok(v.left.numbers.length > 5 && v.right.numbers.length > 5 && v.window.length > 5, `${label}: all three show the output`);
    for (const part of [v.left.numbers, v.right.numbers, v.window]) {
      assert.ok(part.every((n, i) => i === 0 || n === part[i - 1] + 1), `${label}: each reads down`);
    }
    assert.equal(v.right.numbers[0], v.left.numbers.at(-1) + 1, `${label}: the right margin goes on from the left`);
    assert.equal(v.window[0], v.right.numbers.at(-1) + 1, `${label}: the window goes on from the right margin`);
  };
  follows(w, 'at the end');
  assert.ok(w.window.includes(400), 'the window is on the output\'s last lines');
  assert.ok(!w.left.focused && !w.right.focused, 'with the keyboard in the document, they recede');

  // The wheel over a margin scrolls the terminal: all three move.
  await page.mouse.move(w.left.box.left + 200, w.left.box.top + 200);
  await page.mouse.wheel(0, -200);
  await page.waitForTimeout(600);
  let back = await three();
  follows(back, 'scrolled back');
  assert.ok(back.window.at(-1) < w.window.at(-1) && back.left.numbers[0] < w.left.numbers[0], `the wheel over a margin scrolls all three back: ${back.window.at(-1)} from ${w.window.at(-1)}`);
  assert.ok((await view()).scrollTop >= 0 && (await dock()).column, 'and not the document');
  await page.mouse.wheel(0, 100000);
  await page.waitForTimeout(600);
  back = await three();
  follows(back, 'forward again');
  assert.ok(back.window.includes(400), 'and forward to the end');

  // Its text is text: a double click selects a word, and a copy takes it.
  const word = await page.evaluate(() => {
    const row = [...document.querySelectorAll('.at-terminal-margin.right > div')].find((el) => /^line \d+ of the output/.test(el.textContent));
    const range = document.createRange();
    range.setStart(row.firstChild, 0);
    range.setEnd(row.firstChild, 4);
    const r = range.getBoundingClientRect();
    // What a copy would put on the clipboard, without putting it there.
    window.addEventListener('copy', (event) => {
      window.__copied = { prevented: event.defaultPrevented, selection: String(window.getSelection()) };
      event.preventDefault();
    });
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.dblclick(word.x, word.y);
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => String(window.getSelection())), 'line', 'a double click on a margin\'s word selects it');
  d = await dock();
  assert.notEqual(d.keyboard, 'terminal', 'and the selection keeps the keyboard out of the terminal');
  await page.keyboard.press(`${MOD}+c`);
  await page.waitForTimeout(300);
  assert.deepEqual(await page.evaluate(() => window.__copied), { prevented: false, selection: 'line' }, 'a copy takes the selected text');
  await page.evaluate(() => window.getSelection().removeAllRanges());

  // A press on a margin is a press on the terminal.
  await page.mouse.click(w.right.box.left + w.right.box.width - 40, w.right.box.top + 30);
  await page.waitForTimeout(300);
  d = await dock();
  w = await three();
  assert.ok(d.keyboard === 'terminal' && d.focused && w.left.focused && w.right.focused, 'a press on a margin gives the terminal the keyboard, and the three come forward');
  await page.keyboard.type('echo margin-$((40+2))');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__out.includes('margin-42'));
  await page.waitForTimeout(400);
  w = await three();
  await shot('three-way-typed');
  assert.ok(w.window.length < 16 && w.right.numbers.at(-1) > 380, `what is typed scrolls the output up into the margins: ${JSON.stringify([w.right.numbers.at(-1), w.window])}`);

  // The blank beside a block is still the document's where it is the
  // page's own margin; out where the terminal's rows are, a double click is
  // theirs and the document stays where it is.
  await toggleChord(); // the keyboard, back to the document
  await page.waitForTimeout(300);
  w = await three();
  await page.mouse.move((w.article.left + w.article.right) / 2, 300);
  await page.mouse.wheel(0, 1900); // past the table, to the paragraphs after it
  await page.waitForTimeout(600);
  const lowest = await page.evaluate(() => {
    const article = document.querySelector('.primary .md-viewer-body');
    const vp = article.parentElement.getBoundingClientRect();
    const el = [...article.querySelectorAll('p')].filter((p) => {
      const r = p.getBoundingClientRect();
      return r.top > vp.top + vp.height * 0.6 && r.bottom < vp.bottom - 2;
    }).at(-1);
    return el.textContent.trim().split(' ').slice(0, 2).join(' ') + ' ';
  });
  at = await beside(lowest);
  assert.ok(Math.abs(at.b.middle) > 80, `a block well off the middle (${at.b.middle})`);
  const scrollTop = () => page.evaluate(() => document.querySelector('.primary .md-page-viewport').scrollTop);
  const scrolledTo = await scrollTop();
  assert.ok(scrolledTo > 1000, `the document scrolled under the pointer: ${scrolledTo}`);
  await page.mouse.dblclick(w.left.box.right - 30, at.y);
  await page.waitForTimeout(700);
  assert.equal(await scrollTop(), scrolledTo, 'a double click on the terminal\'s rows leaves the document where it is');
  await page.evaluate(() => window.getSelection().removeAllRanges());
  await page.mouse.dblclick(at.x, at.y);
  await page.waitForTimeout(1200);
  const centred = await block(lowest);
  assert.ok(centred && Math.abs(centred.middle) <= 3, `one in the page's own margin brings its block to the middle: ${centred && centred.middle}`);
  await page.mouse.move((w.article.left + w.article.right) / 2, 300);
  await page.mouse.wheel(0, -100000);
  await page.waitForTimeout(600);
  await page.mouse.click(w.frame.left + 100, w.frame.bottom - 30); // the keyboard, in the terminal again
  await page.waitForTimeout(300);

  // A table has the screen to itself, margins and all.
  await toggleChord(); // the keyboard, back to the document
  await page.waitForTimeout(300);
  at = await header();
  await page.mouse.dblclick(at.x, at.y);
  await tableUp();
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => document.querySelectorAll('.at-terminal-margin').length), 0, 'a table full screen has no margins');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'));
  await docked();
  await page.waitForTimeout(400);
  w = await three();
  assert.ok(w.left && w.right && w.left.numbers.length > 5, 'and the column has them back');
  assert.equal((await resizes()).length, 1, 'at no cost to the terminal');
  await page.keyboard.press('Escape'); // the table it came back to, armed
  await page.waitForTimeout(300);
  await page.locator('.md-full-view-close').click();
  await left();
  await settle();
  assert.equal(await page.evaluate(() => document.querySelectorAll('.at-terminal-margin, .at-terminal-dock').length), 0, 'out of the column nothing of it is left');

  // --- every screen gets what it holds ---
  // A laptop's screen at a larger text size, a laptop's own, a display at a
  // larger text size, and a display. The split is counted in the terminal's
  // cells against the screen: the rows under the column are a share of its
  // height, the margins are used where a CLI can be read in them, and each
  // screen is given the terminal back at the size it had.
  await toggleChord();
  await page.waitForFunction(() => !document.querySelector('.vb-shell.vb-md.open'));
  for (const [width, height, margins] of [[1280, 720, false], [1440, 900, false], [1600, 900, true], [1920, 1080, true]]) {
    const label = `${width}x${height}`;
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(1000);
    await page.locator('.xterm-helper-textarea').focus();
    const sized = await sttySize();
    settled = (await allResizes()).length;
    await toggleChord();
    await page.waitForSelector('.vb-shell.vb-md.open');
    await page.waitForTimeout(800);
    at = await beside('Paragraph 3 ');
    await page.mouse.dblclick(at.x, at.y);
    await entered();
    await docked();
    await page.waitForTimeout(700);
    w = await three();
    d = await dock();
    await shot(`screen-${label}`);
    assert.ok(Math.abs((w.frame.left + w.frame.right) / 2 - width / 2) <= 1.5 && w.frame.left >= 0 && w.frame.right <= width,
      `${label}: the terminal is under the column, in the middle: ${JSON.stringify(w.frame)}`);
    assert.ok(Math.abs(d.frame.bottom - d.bar.top) <= 1, `${label}: on the view's bar`);
    const shownRows = w.rowsWindow.height / cell;
    assert.ok(Math.abs(shownRows - Math.round(shownRows)) < 0.06, `${label}: whole rows: ${shownRows}`);
    assert.equal(Math.round(shownRows), Math.max(10, Math.min(16, Math.floor(height * 0.36 / cell))), `${label}: its share of the screen's height`);
    assert.ok(d.pane.height >= height * 0.5, `${label}: the document keeps the larger part: ${d.pane.height}`);
    const sent = await resizes();
    assert.equal(sent.length, 1, `${label}: one resize: ${sent}`);
    const cols = Number(sent[0].split('x')[0]);
    assert.equal(sent[0], `${cols}x${sized.rows}`, `${label}: as tall as it was`);
    if (margins) {
      assert.ok(w.left && w.right, `${label}: a margin each side`);
      assert.ok(cols >= 36 && cols <= 100 && cols < sized.cols, `${label}: at a width a CLI reads at: ${cols}`);
      assert.ok(w.left.box.left >= 0 && w.left.box.right <= w.article.left - 8 && w.right.box.left >= w.article.right + 8 && w.right.box.right <= width,
        `${label}: between the screen's edge and the document: ${JSON.stringify([w.left.box, w.article, w.right.box])}`);
      assert.ok(w.left.box.top >= 0 && w.left.box.bottom <= w.frame.top - 8 && w.left.rows === w.right.rows && w.left.rows >= 8, `${label}: above the terminal, in whole rows`);
      assert.ok(Math.abs((w.left.box.width - 20) - (w.rowsWindow.width - 10)) <= 2, `${label}: as wide as the grid`);
    } else {
      assert.ok(!w.left && !w.right, `${label}: no margins where a CLI could not be read in them`);
      assert.equal(cols, 100, `${label}: the terminal at a reading width`);
    }
    await page.locator('.md-full-view-close').click();
    await left();
    await settle();
    await toggleChord();
    await page.waitForFunction(() => !document.querySelector('.vb-shell.vb-md.open'));
    await page.waitForTimeout(800);
    // One change of size back, to the very grid it had: a fit counted in
    // the view's cells lands a column short on some widths (1600 is one).
    assert.deepEqual(await resizes(), [sent[0], `${sized.cols}x${sized.rows}`], `${label}: one resize in, one out`);
    await page.locator('.xterm-helper-textarea').focus();
    assert.deepEqual(await sttySize(), sized, `${label}: at home again, at the size it had`);
  }

  assert.deepEqual(errors, [], 'no page errors');
  console.log('ALL PASS');
} finally {
  await app.close();
}
