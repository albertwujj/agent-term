// End-to-end: the terminal beside the markdown viewer's column.
//
// The column stands between the terminal's two sides (src/terminal-dock.js),
// which fill the screen beside it from its top to the view's bar. At the
// bottom of the right side is the terminal itself, moved into the view, as
// tall as it was: what is typed there reaches the shell, whose answer is
// drawn there, and the column stays up through it; a key in it is the CLI's,
// Esc included. Over it, and down the left side, is what has scrolled out of
// it, drawn from its buffer, so the two sides read on from one another. The
// wheel over the drawn rows scrolls both, a press on them gives the terminal
// the keyboard, and what is picked out in them is the terminal's own
// selection, which its copy chord takes (commenting on it is
// md-column-terminal-comment.mjs). They are the
// terminal's rows in what else is done to them: the find chord in the docked
// terminal searches it and marks its matches in them, and a link in them is
// picked out under the pointer and opened by a press. What the window draws
// over itself (a notice, the viewer selector, the sessions picker, a chooser
// of paths) is drawn over the column.
//
// A laptop's screen keeps the column in its middle, narrowed, its margins
// with it, between the two sides at the least a CLI reads at; one with too
// little for that has the terminal at its right at that least, and the
// column at its measure as near the middle as that leaves it, the rest
// empty at its left; one with no room for both has the column alone. A table alone has the terminal under it, as
// wide as the view, each with half of it; the table is left for the column.
// The terminal's size is asked to change once on the way in and once when
// the terminal is next in sight, its height never: read here off the pty's
// own resizes and off `stty size`.
import assert from 'node:assert/strict';
import { launchElectron } from './electron.mjs';
import { showPages } from './view-switch.mjs';
import * as path from 'node:path';
import * as url from 'node:url';
import { createRequire } from 'node:module';

const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const ELECTRON_BIN = process.platform === 'darwin'
  ? path.join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  : path.join(APP_DIR, 'node_modules/electron/dist/electron');
const DOC = path.join(APP_DIR, 'test/fixtures/md-viewer-test.md');
const { MIN_COLS, PAGE_LEAST, UNDER_COLUMN, planSides } = createRequire(import.meta.url)(path.join(APP_DIR, 'src/terminal-dock.js'));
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

const app = await launchElectron({ executablePath: ELECTRON_BIN, args: ['--no-sandbox', '--disable-gpu', APP_DIR], timeout: 45_000 }); // --disable-gpu: the rows as text (electron.mjs)
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.xterm-helper-textarea');
  await page.waitForTimeout(1200);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  // A screen with too little for a column in its middle between the
  // terminal's two sides: the terminal at the right, the column beside it,
  // the rest empty at the left.
  await page.setViewportSize({ width: 1180, height: 900 });
  await app.evaluate(({ ipcMain }, [doc, source]) => {
    globalThis.__doc = { source, mtimeMs: 1 };
    globalThis.__store = { version: 1, turn: 0, threads: [] };
    globalThis.__sent = [];
    globalThis.__asked = []; // the files the viewer asked to read
    const file = (_event, asked) => {
      globalThis.__asked.push(String(asked));
      return { success: true, path: doc, content: globalThis.__doc.source, mtimeMs: globalThis.__doc.mtimeMs, size: globalThis.__doc.source.length };
    };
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
  // The document opens in the three columns, the terminal docked beside it.
  // What follows begins on the two pages, as a reader who has taken them:
  // the terminal's changes of size are counted from there.
  await showPages(app, page);
  await page.waitForTimeout(600);
  settled = (await allResizes()).length;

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
  const AIR = { over: 16, under: 10, left: 20 }; // what a side keeps clear around its rows, on its sheet
  const PAD = AIR.over + AIR.under;
  const FRAME = { over: 18, under: 22 }; // the frame over and under the document's sheet
  const LEFT_SHORT = 2; // rows the left's sheet stops short of the right's by
  const toggleChord = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('viewer-shortcut', 'toggle'));
  // The view as it is: the column, the terminal's sides, and where the
  // terminal and the keyboard are. A side's `numbers` are the "line N of the
  // output" its drawn rows show, top to bottom; `window` the ones the
  // terminal itself shows.
  const dock = () => page.evaluate(() => {
    const rect = (el) => { const b = el.getBoundingClientRect(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height }; };
    const number = (text) => { const m = /^line (\d+) of the output/.exec(text); return m ? Number(m[1]) : null; };
    const scroll = document.querySelector('.md-viewer-scroll');
    const rows = document.querySelector('.at-terminal-dock-rows');
    const terminal = document.getElementById('terminal');
    const active = document.activeElement;
    const side = (name) => {
      const el = document.querySelector(`.at-terminal-side.${name}`);
      if (!el || !el.getClientRects().length) return null;
      const text = [...el.querySelector('.at-terminal-text').children].map((row) => row.textContent);
      const latest = el.querySelector('.at-terminal-strip button');
      const carry = el.querySelector('.at-terminal-carry');
      return {
        carry: carry && carry.getClientRects().length ? { ...rect(carry), text: carry.textContent, rows: carry.children.length } : null,
        lines: text,
        over: getComputedStyle(el.querySelector('.at-terminal-body'), '::after').content, // what is laid over its rows
        box: rect(el), body: rect(el.querySelector('.at-terminal-body')), text: rect(el.querySelector('.at-terminal-text')), rows: text.length,
        strip: rect(el.querySelector('.at-terminal-strip')), surface: getComputedStyle(el.querySelector('.at-terminal-strip')).backgroundColor,
        line: getComputedStyle(el).getPropertyValue(name === 'left' ? 'border-right-color' : 'border-left-color'),
        numbers: text.map(number).filter((n) => n !== null),
        name: el.querySelector('.at-terminal-strip-name').textContent,
        note: el.querySelector('.at-terminal-strip-note').textContent,
        latest: !!latest && !latest.hidden,
        focused: el.classList.contains('focused'), ready: el.classList.contains('ready'), under: el.classList.contains('under'),
      };
    };
    const win = rows && rows.getClientRects().length ? rows.getBoundingClientRect() : null;
    return {
      column: scroll.classList.contains('md-column-focus'),
      table: scroll.classList.contains('md-table-focus'),
      band: (document.querySelector('.vb-shell.vb-md') || {}).className || '',
      left: side('left'),
      right: side('right'),
      sides: document.querySelectorAll('.at-terminal-side').length,
      rows: win ? rect(rows) : null,
      window: win ? [...document.querySelectorAll('.xterm-rows > div')].filter((row) => {
        const b = row.getBoundingClientRect();
        return b.top >= win.top - 1 && b.bottom <= win.bottom + 1;
      }).map((row) => number(row.textContent)).filter((n) => n !== null) : [],
      shown: win ? [...document.querySelectorAll('.xterm-rows > div')].filter((row) => {
        const b = row.getBoundingClientRect();
        return b.top >= win.top - 1 && b.bottom <= win.bottom + 1;
      }).map((row) => row.textContent) : [],
      terminal: rect(terminal),
      screen: rect(document.querySelector('.xterm-screen')),
      pane: rect(document.querySelector('.primary .md-page-viewport')),
      paneInner: document.querySelector('.primary .md-page-viewport').clientWidth,
      article: rect(document.querySelector('.primary .md-viewer-body')),
      margin: parseFloat(getComputedStyle(document.querySelector('.primary .md-viewer-body')).paddingLeft),
      // The column's measure, which is its serif's and so the system's (680
      // on macOS), and with its scrollbar's strips what it takes across.
      measure: parseFloat(getComputedStyle(document.querySelector('.primary .md-viewer-body')).maxWidth),
      strips: document.querySelector('.primary .md-page-viewport').offsetWidth - document.querySelector('.primary .md-page-viewport').clientWidth,
      // From the terminal's last letter to its scrollbar.
      gap: (() => {
        const bar = document.querySelector('#terminal .xterm-scrollable-element > .scrollbar.vertical');
        const screen = document.querySelector('#terminal .xterm-screen');
        return bar && screen ? bar.getBoundingClientRect().left - screen.getBoundingClientRect().right : null;
      })(),
      edges: ['::before', '::after'].map((part) => getComputedStyle(document.querySelector('.primary .md-viewer-body'), part).content),
      bar: document.querySelector('.md-full-view-bar') ? rect(document.querySelector('.md-full-view-bar')) : null,
      // Where a view begins: where the band does, under the session's bar.
      top: document.querySelector('.vb-shell.vb-md').getBoundingClientRect().top,
      sessionBar: (() => {
        const bar = document.querySelector('.at-chrome').getBoundingClientRect();
        const hit = document.elementFromPoint(bar.left + 40, bar.top + bar.height / 2);
        return { bottom: bar.bottom, seen: !!hit && !!hit.closest('.at-chrome') };
      })(),
      ground: getComputedStyle(scroll).backgroundColor,
      docked: !!rows && rows.contains(terminal),
      home: terminal.parentNode === document.body,
      keyboard: terminal.contains(active) ? 'terminal' : scroll.contains(active) ? 'view' : 'elsewhere',
      composer: !!document.querySelector('.primary .md-comment-card textarea'),
      taken: [scroll.style.getPropertyValue('--at-terminal-left'), scroll.style.getPropertyValue('--at-terminal-right')].join(),
      takenUnder: scroll.style.getPropertyValue('--at-terminal-under'),
      width: window.innerWidth,
      height: window.innerHeight,
    };
  });
  const docked = () => page.waitForFunction(() => {
    const rows = document.querySelector('.at-terminal-dock-rows');
    return !!rows && rows.contains(document.getElementById('terminal')) && !!document.querySelector('.at-terminal-side.right.ready');
  }, null, { timeout: 15_000 });
  const header = () => page.evaluate(() => {
    const r = document.querySelector('.primary .md-viewer-body thead th').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  const tableUp = () => page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-table-focus'));
  // A table alone: the table in the view's upper half, and under it the
  // terminal, one side as wide as the view, down to the view's bar.
  const underTable = (v, label) => {
    assert.ok(v.table && v.docked && !v.home && v.sides === 1 && v.right && v.right.under && !v.left && v.taken === ',' && v.takenUnder === '1fr',
      `${label}: the terminal is in the table's view, as one side under it (${JSON.stringify([v.sides, v.docked, v.taken, v.takenUnder])})`);
    assert.ok(Math.abs(v.pane.width - v.width) <= 1 && Math.abs(v.right.box.width - v.width) <= 1, `${label}: each as wide as the view: ${v.pane.width} / ${v.right.box.width}`);
    const share = (v.pane.bottom - v.top) / (v.bar.top - v.top);
    assert.ok(share > 0.44 && share < 0.56 && v.right.box.top >= v.pane.bottom - 1 && v.right.box.top < v.pane.bottom + 12 && Math.abs(v.right.box.bottom - v.bar.top) <= 1,
      `${label}: each with half of it, the terminal down to the bar: ${JSON.stringify([share, v.pane.bottom, v.right.box.top, v.right.box.bottom, v.bar.top])}`);
    assert.ok(v.rows.width > v.width - 60 && v.rows.bottom <= v.right.box.bottom + 1 && v.rows.top >= v.right.box.top, `${label}: its rows are inside its half: ${JSON.stringify(v.rows)}`);
    assert.equal(v.right.rows, 0, `${label}: with no rows drawn over it: it is one sheet`);
  };
  // The sides fill the screen beside the column, from its top to the bar,
  // and hold whole rows of the terminal's cells on a sheet each: the right
  // the terminal's own at its bottom and the drawn ones over them, the left
  // two rows fewer, drawn, with the right's first line again under its sheet.
  const plain = (text) => String(text || '').replace(/\u00a0/g, ' ').replace(/\s+$/, '');
  let column = 0; // what the document's column takes across, once one is up
  const laidOut = (v, cell, rows, label) => {
    column = Math.ceil(v.measure) + v.strips;
    const each = Math.floor((v.right.body.height - PAD) / cell);
    const shown = v.rows.height / cell;
    assert.ok(Math.abs(shown - Math.round(shown)) < 0.06, `${label}: the terminal shows whole rows: ${shown}`);
    assert.equal(Math.round(shown), Math.min(rows, each), `${label}: its own rows, or as many as the side holds`);
    assert.equal(v.right.rows + Math.round(shown), each, `${label}: with the rows above them drawn over it, the side is full`);
    assert.ok(v.sessionBar.seen && v.top >= v.sessionBar.bottom, `${label}: the view is under the session's bar, which is seen: ${JSON.stringify([v.top, v.sessionBar])}`);
    assert.ok(Math.abs(v.right.box.right - v.width) <= 1 && v.right.box.top === v.top && Math.abs(v.right.box.bottom - v.bar.top) <= 1,
      `${label}: the right side fills the view's right, from its top down to the bar: ${JSON.stringify([v.right.box, v.top, v.bar.top])}`);
    assert.ok(Math.abs(v.pane.right - v.right.box.left) <= 1, `${label}: from where the document ends: ${v.pane.right} / ${v.right.box.left}`);
    // The frame round the three sheets (src/full-view.js) is one ground:
    // the document's sheet starts level with the foot of the strip that
    // names a side, where the sides' sheets start, and stops over the bar;
    // the right's stops a row higher, and the left's two rows higher still.
    assert.equal(v.ground, v.right.surface, `${label}: the ground round the sheet is the sides' own`);
    assert.equal(v.right.line, 'rgba(0, 0, 0, 0)', `${label}: with no line between a side and the sheet`);
    assert.ok(Math.abs(v.right.strip.height - FRAME.over) <= 0.5 && Math.abs(v.pane.top - v.right.strip.bottom) <= 0.5 && Math.abs(v.right.body.top - v.pane.top) <= 0.5,
      `${label}: the sheets start level, under the strip that names a side: ${JSON.stringify([v.right.strip.height, v.pane.top, v.right.body.top])}`);
    assert.ok(Math.abs(v.bar.top - v.pane.bottom - FRAME.under) <= 0.5, `${label}: the document's stops over the bar: ${v.bar.top - v.pane.bottom}`);
    assert.ok(Math.abs(v.pane.bottom - v.right.body.bottom - cell) <= 1, `${label}: the right's a row higher: ${v.pane.bottom - v.right.body.bottom}`);
    assert.ok(Math.abs(v.right.body.bottom - v.rows.bottom - AIR.under) <= 1, `${label}: the terminal is at its foot, with air under it: ${v.right.body.bottom - v.rows.bottom}`);
    // What whole rows leave of the height is over them, with the air.
    for (const side of [v.left, v.right]) {
      if (!side) continue;
      const first = side === v.right ? Math.min(side.text.top, v.rows.top) : side.text.top;
      const over = first - side.body.top;
      assert.ok(over >= AIR.over - 0.5 && over < AIR.over + cell + 0.5, `${label}: air over the ${side.name} rows: ${over}`);
      assert.ok(Math.abs(side.text.left - side.body.left - AIR.left) <= 0.5, `${label}: and at their left: ${side.text.left - side.body.left}`);
      if (side === v.left) assert.ok(Math.abs(side.body.bottom - side.text.bottom - AIR.under) <= 1, `${label}: and under them: ${side.body.bottom - side.text.bottom}`);
    }
    assert.equal(v.right.carry, null, `${label}: nothing is carried under the right`);
    // No words are faded: nothing is laid over a side's rows, nor over the
    // document's at its sheet's edges.
    for (const side of [v.left, v.right]) if (side) assert.equal(side.over, 'none', `${label}: nothing is laid over the ${side.name} rows`);
    assert.deepEqual(v.edges, ['none', 'none'], `${label}: nor over the document's words at its sheet's edges`);
    assert.ok(v.rows.left >= v.right.box.left && v.rows.right <= v.right.box.right + 0.5, `${label}: within it: ${JSON.stringify(v.rows)}`);
    assert.ok(Math.abs(v.article.width - Math.min(v.measure, v.paneInner)) <= 1.5 && v.article.left >= v.pane.left && v.article.right <= v.pane.right,
      `${label}: the column at its measure, or all the room it is given under it: ${JSON.stringify([v.article, v.paneInner])}`);
    assert.ok(Math.abs(v.margin - Math.min(48, v.article.width * 0.0706)) <= 0.6, `${label}: its margins its own share of it: ${v.margin}`);
    assert.ok(v.gap >= 7.5 && v.gap <= 9.5, `${label}: air between the terminal's letters and its scrollbar: ${v.gap}`);
    if (v.left) {
      assert.ok(v.left.box.left === 0 && v.left.box.top === v.top && Math.abs(v.left.box.bottom - v.bar.top) <= 1 && Math.abs(v.left.box.right - v.pane.left) <= 1,
        `${label}: the left side fills the screen's left: ${JSON.stringify(v.left.box)}`);
      assert.ok(Math.abs(v.left.box.width - v.right.box.width) <= 1 && v.left.rows === each - LEFT_SHORT, `${label}: as wide as the right, and full: ${v.left.rows}`);
      assert.ok(Math.abs(v.right.body.bottom - v.left.body.bottom - LEFT_SHORT * cell) <= 1,
        `${label}: its sheet stops ${LEFT_SHORT} rows short of the right's: ${v.right.body.bottom - v.left.body.bottom}`);
      // Under it, outside the sheet and level with the right's last row,
      // the line the right begins with.
      const carry = v.left.carry;
      assert.ok(carry && carry.rows === 1, `${label}: one line is carried under the left's sheet`);
      assert.ok(Math.abs(carry.bottom - v.rows.bottom) <= 1 && Math.abs(carry.height - cell) <= 1, `${label}: level with the right's last row: ${carry.bottom} / ${v.rows.bottom}`);
      assert.ok(carry.top > v.left.body.bottom + 2 && carry.bottom < v.pane.bottom, `${label}: clear of the sheet over it and of the foot of the page: ${JSON.stringify([v.left.body.bottom, carry.top, carry.bottom, v.pane.bottom])}`);
      assert.ok(Math.abs(carry.left - v.left.text.left) <= 0.5, `${label}: on the left's own margin`);
      const first = v.right.rows ? v.right.lines[0] : v.shown[0];
      assert.equal(plain(carry.text), plain(first), `${label}: and it is the right's first line`);
      assert.ok(Math.abs((v.article.left + v.article.right) / 2 - v.width / 2) <= 1.5, `${label}: the column is in the middle of the screen`);
      assert.ok(v.pane.width >= Math.ceil((v.measure + v.strips) * PAGE_LEAST) - 1, `${label}: narrowed no further than its least: ${v.pane.width}`);
    } else {
      const empty = Math.max(0, v.width - v.right.box.width - Math.ceil(v.measure) - v.strips);
      assert.ok(Math.abs(v.pane.left - empty) <= 1, `${label}: the document as near the middle as the terminal leaves it: ${v.pane.left} / ${empty}`);
    }
  };

  // --- a table from the pages has the terminal under it, and is left for the column ---
  {
    const at = await header();
    await page.mouse.dblclick(at.x, at.y);
    await tableUp();
    await docked();
    await settle();
    let d = await dock();
    await shot('table-from-pages');
    underTable(d, 'a table from the pages');
    // The view's whole width is the terminal's own at home, less what a side
    // keeps clear: a change of a column or two at most, and none of height.
    const inTable = await resizes();
    assert.ok(inTable.length <= 1 && inTable.every((size) => size.endsWith(`x${home.rows}`)), `at most one change of width, none of height: ${inTable}`);
    const underCols = inTable.length ? Number(inTable[0].split('x')[0]) : home.cols;
    assert.ok(underCols > home.cols - 6 && underCols <= home.cols, `to the view's width: ${underCols} of ${home.cols}`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'));
    await docked();
    await settle();
    d = await dock();
    await shot('column-after-table-from-pages');
    assert.ok(d.column && !d.table && d.docked && d.right && !d.right.under, 'Esc leaves it for the three columns, the terminal beside it');
    // The two columns are one press from the column; rolled up, the
    // terminal is home at its own width, and the count starts over. Shown
    // again, the band is the three columns.
    await page.locator('.md-full-view-pages').click();
    await left();
    await settle();
    d = await dock();
    assert.ok(!d.sides && d.home && !d.column && !d.table, 'and the pages are one press from there');
    await toggleChord();
    await page.waitForTimeout(600);
    const back = await resizes();
    assert.equal(back[back.length - 1], `${home.cols}x${home.rows}`, `rolled up, the terminal is at its own width again: ${back}`);
    assert.ok(back.every((size) => size.endsWith(`x${home.rows}`)), `its height never asked to change: ${back}`);
    settled = (await allResizes()).length;
    await toggleChord();
    await page.waitForFunction(() => document.querySelector('.vb-shell.vb-md').classList.contains('open'));
    await entered();
    await docked();
    await settle();
  }

  // --- the column: the terminal beside it, at the right ---
  let at = await beside('Paragraph 3 ');
  await page.mouse.dblclick(at.x, at.y);
  await entered();
  await docked();
  await page.waitForTimeout(400);
  let d = await dock();
  await shot('column-with-terminal');
  assert.ok(d.column && d.docked && !d.home, 'the terminal is in the column\'s view');
  assert.ok(d.sides === 1 && d.right && !d.left, 'too little either side of the column: the right side alone');
  assert.equal(d.right.name, 'Terminal', 'which says what it is');
  const cell = d.screen.height / home.rows;
  laidOut(d, cell, home.rows, 'at the right');
  const sideCols = Number((await resizes())[0].split('x')[0]);
  assert.deepEqual(await resizes(), [`${sideCols}x${home.rows}`], 'one resize: narrower, and as tall');
  assert.equal(sideCols, MIN_COLS, `at its least: ${sideCols}`);
  assert.ok(Math.abs(d.screen.height - home.rows * cell) < 1 && d.screen.top <= d.rows.top + 1 && d.screen.bottom >= d.rows.bottom - 1,
    `a terminal as tall as it was, through its window: ${JSON.stringify([d.screen, d.rows])}`);
  assert.ok(Math.abs(d.screen.top - d.rows.top) <= 1, 'a screen the shell has barely begun shows from its top, where the prompt is');
  {
    // The document has the screen's whole height now, and a block this near
    // its start cannot come down to the middle of it.
    const b = await block('Paragraph 3 ');
    assert.ok(b && (Math.abs(b.middle) <= 2 || (b.middle < 0 && (await view()).scrollTop === 0)),
      `the block asked for is in the middle of the document, or the document at its top: ${b && b.middle}`);
  }
  assert.equal(d.keyboard, 'view', 'the keyboard is the document\'s');
  assert.ok(!d.right.focused, 'and the terminal is not marked');

  // --- typing in it ---
  await page.mouse.click(d.rows.left + 200, d.rows.bottom - 30);
  await page.waitForTimeout(300);
  d = await dock();
  assert.ok(d.keyboard === 'terminal' && d.right.focused, 'a click in the terminal takes the keyboard there');
  assert.ok(d.column && d.band.includes('open'), 'and the column stays up');
  const narrow = await sttySize();
  assert.deepEqual(narrow, { cols: sideCols, rows: home.rows }, 'the shell answers there, at the size the view gave it');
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
  assert.ok(d.keyboard === 'view' && !d.right.focused, 'the toggle chord gives the keyboard to the document');
  const before = (await view()).scrollTop;
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(300);
  assert.ok((await view()).scrollTop > before, 'whose keys scroll it');
  await toggleChord();
  await page.waitForTimeout(300);
  d = await dock();
  assert.ok(d.keyboard === 'terminal' && d.right.focused, 'and back to the terminal');
  {
    // The frame under the sheet is outside what scrolls, and the column's
    // for the wheel all the same.
    const from = (await view()).scrollTop;
    await page.mouse.move((d.pane.left + d.pane.right) / 2, d.pane.bottom + FRAME.under / 2);
    await page.mouse.wheel(0, 60);
    await page.waitForTimeout(300);
    assert.ok((await view()).scrollTop > from, `a wheel on the frame under the sheet scrolls the column: ${(await view()).scrollTop} from ${from}`);
    await page.evaluate((top) => { document.querySelector('.primary .md-page-viewport').scrollTop = top; }, from);
    await page.waitForTimeout(200);
  }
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
  assert.ok(d.composer && d.keyboard === 'view' && !d.right.focused, 'a click on the document takes it back: a letter starts a comment');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // --- a table over the column ---
  at = await header();
  await page.mouse.dblclick(at.x, at.y);
  await tableUp();
  await page.waitForTimeout(400);
  await docked();
  await page.waitForTimeout(400);
  d = await dock();
  await shot('table-over-column');
  underTable(d, 'a table over the column');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'));
  await docked();
  await page.waitForTimeout(400);
  d = await dock();
  await shot('column-again');
  assert.ok(d.column && d.docked && d.sides === 1 && !d.right.under, 'and the column has its terminal beside it again');
  laidOut(d, cell, home.rows, 'back from the table');
  // The table cost the terminal its width twice, and its height never: the
  // view's on the way in, the side's on the way back. The count goes on
  // without them.
  {
    const forTable = (await allResizes()).slice(-2);
    assert.equal(forTable[1], `${sideCols}x${home.rows}`, `back at the side's width: ${forTable}`);
    assert.ok(/^\d+x\d+$/.test(forTable[0]) && forTable[0].endsWith(`x${home.rows}`) && Number(forTable[0].split('x')[0]) > home.cols - 6,
      `from the view's: ${forTable}`);
    await app.evaluate(() => { globalThis.__resizes.splice(-2); });
  }
  await page.keyboard.press('Escape'); // the table it came back to, armed
  await page.waitForTimeout(300);

  // --- out to the terminal itself, and the chord back into the column ---
  {
    const place = () => page.evaluate(() => Math.round(document.querySelector('.primary .md-page-viewport').scrollTop));
    const from = await place();
    await page.keyboard.press('Escape');
    await left();
    await settle();
    d = await dock();
    await shot('terminal-only');
    assert.ok(d.home && !d.sides && d.taken === ',' && d.band.includes('hidden') && !d.band.includes('open'),
      `Esc leaves the column for the terminal: the band is rolled up (${d.band})`);
    assert.equal(d.keyboard, 'terminal', 'and the keyboard is the terminal\'s');
    assert.deepEqual(await resizes(), [`${sideCols}x${home.rows}`, `${home.cols}x${home.rows}`], 'which is at its own width again, in one change');
    assert.deepEqual(await sttySize(), home, 'as the shell agrees');
    settled = (await allResizes()).length;
    await toggleChord();
    await entered();
    await docked();
    await settle();
    d = await dock();
    await shot('column-resumed');
    assert.ok(d.column && d.docked && d.sides === 1 && d.keyboard === 'view', `the chord brings the column back, the terminal beside it (${JSON.stringify([d.column, d.docked, d.sides, d.keyboard])})`);
    assert.ok(Math.abs((await place()) - from) <= 2, `where it was left: ${await place()} / ${from}`);
    laidOut(d, cell, home.rows, 'back from the terminal');
    assert.deepEqual(await resizes(), [`${sideCols}x${home.rows}`], 'for one change of width');
  }

  // --- out to pages that cover the terminal, and in again ---
  await page.locator('.md-full-view-pages').click();
  await left();
  await settle();
  d = await dock();
  await shot('pages-after');
  assert.ok(d.home && !d.sides && d.taken === ',' && d.band.includes('open') && d.band.includes('vb-full'), 'back on the pages, the terminal is home under them');
  assert.ok(Math.abs(d.terminal.width - d.width) <= 1 && d.terminal.height > 16 * cell + 1, `in its own box: ${JSON.stringify(d.terminal)}`);
  assert.deepEqual(await resizes(), [`${sideCols}x${home.rows}`], 'at the view\'s width still: nobody sees it there');
  at = await beside('Paragraph 3 ');
  await page.mouse.dblclick(at.x, at.y);
  await entered();
  await docked();
  await settle();
  await page.locator('.md-full-view-pages').click();
  await left();
  await settle();
  assert.deepEqual(await resizes(), [`${sideCols}x${home.rows}`], 'so the column again, and out again, cost it nothing');

  // --- the terminal in sight again ---
  await toggleChord();
  await page.waitForFunction(() => !document.querySelector('.vb-shell.vb-md.open'));
  await page.waitForTimeout(800);
  await shot('terminal-at-home');
  assert.deepEqual(await resizes(), [`${sideCols}x${home.rows}`, `${home.cols}x${home.rows}`], 'rolled up, the band shows a terminal at its own width again');
  await page.locator('.xterm-helper-textarea').focus();
  assert.deepEqual(await sttySize(), home, 'which the shell agrees with');

  // --- a wide screen: a side each side of the column ---
  // The terminal at home is in a window shorter than the screen the view
  // will have, as a window that is not full screen is: the sides are taller
  // than the terminal, and what is above it is drawn over it.
  await page.setViewportSize({ width: 2400, height: 1000 });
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
  const wideCols = Number((await resizes())[0].split('x')[0]);
  await page.setViewportSize({ width: 2400, height: 1300 }); // the screen, taller than that window
  await page.waitForTimeout(900);
  let w = await dock();
  await shot('two-sides');
  assert.ok(w.sides === 2 && w.left && w.right, 'beside a column with room on both sides there are two');
  assert.ok(w.left.name === 'Scrollback' && w.right.name === 'Terminal', 'each says what it is');
  laidOut(w, cell, wideHome.rows, 'either side');
  assert.ok(w.right.rows >= 8, `the right is taller than the terminal by the rows drawn over it: ${w.right.rows}`);
  assert.deepEqual(await resizes(), [`${wideCols}x${wideHome.rows}`], 'one resize, to the width a side holds, as tall as it was: a taller view asks nothing more');
  assert.ok(wideCols >= 60 && wideCols <= 100 && wideCols < wideHome.cols, `between a CLI's least and a reading measure: ${wideCols}`);
  // Reading on: down the left, then down the right, the terminal last.
  const follows = (v, label) => {
    assert.ok(v.left.numbers.length > 5 && v.right.numbers.length > 5 && v.window.length > 5, `${label}: all three show the output`);
    for (const part of [v.left.numbers, v.right.numbers, v.window]) {
      assert.ok(part.every((n, i) => i === 0 || n === part[i - 1] + 1), `${label}: each reads down`);
    }
    assert.equal(v.right.numbers[0], v.left.numbers.at(-1) + 1, `${label}: the right goes on from the left`);
    assert.equal(v.window[0], v.right.numbers.at(-1) + 1, `${label}: the terminal goes on from what is drawn over it`);
  };
  follows(w, 'at the end');
  assert.ok(w.window.includes(400), 'the terminal is on the output\'s last lines');
  assert.ok(!w.left.focused && !w.right.focused, 'with the keyboard in the document, neither is marked');
  assert.ok(/^[\d,]+ lines above$/.test(w.left.note) && w.right.note === '' && !w.right.latest, `the left says how much is above it: ${w.left.note}`);

  // The wheel over drawn rows scrolls the terminal: both sides move.
  await page.mouse.move(w.left.box.left + 200, w.left.box.top + 200);
  await page.mouse.wheel(0, -200);
  await page.waitForTimeout(600);
  let back = await dock();
  follows(back, 'scrolled back');
  assert.ok(back.window.at(-1) < w.window.at(-1) && back.left.numbers[0] < w.left.numbers[0], `the wheel over the left scrolls both back: ${back.window.at(-1)} from ${w.window.at(-1)}`);
  assert.ok((await view()).scrollTop >= 0 && back.column, 'and not the document');
  assert.ok(back.right.latest && back.left.note !== w.left.note, `scrolled back, the right offers the latest: ${back.left.note}`);
  await shot('scrolled-back');
  await page.locator('.at-terminal-side.right .at-terminal-strip button').click();
  await page.waitForTimeout(600);
  back = await dock();
  follows(back, 'at the latest again');
  assert.ok(back.window.includes(400) && !back.right.latest && back.left.note === w.left.note, 'which is one press away');
  assert.equal(back.keyboard, 'view', 'and the press leaves the keyboard where it was');
  {
    // The frame under a side's sheet is the side's: a wheel there is the
    // terminal's, as over its rows, and not the column's.
    const from = (await view()).scrollTop;
    await page.mouse.move(back.left.box.left + 200, back.bar.top - 6);
    await page.mouse.wheel(0, -200);
    await page.waitForTimeout(600);
    const under = await dock();
    assert.ok(under.window.at(-1) < back.window.at(-1) && (await view()).scrollTop === from,
      `a wheel under a side's sheet scrolls the terminal, not the column: ${under.window.at(-1)} from ${back.window.at(-1)}`);
    assert.equal(plain(under.left.carry.text), plain(under.right.lines[0]), 'and the line under the left moves with the right');
    // Scrolled to the terminal's first row, nothing is above the left.
    await page.mouse.move(under.left.box.left + 200, under.left.box.top + 200);
    await page.mouse.wheel(0, -200000);
    await page.waitForTimeout(700);
    const top = await dock();
    await shot('scrollback-from-top');
    assert.equal(top.left.note, '', 'at the terminal\'s first row nothing is above the left');
    await page.locator('.at-terminal-side.right .at-terminal-strip button').click();
    await page.waitForTimeout(600);
    await page.mouse.move((under.pane.left + under.pane.right) / 2, under.pane.top + 200);
    await page.waitForTimeout(300);
    back = await dock();
    assert.ok(back.window.includes(400) && back.left.note === w.left.note && back.keyboard === 'view', 'and the latest is one press away again');
  }
  {
    // The middle button over the left is the middle button over the
    // terminal: to the latest, with the keyboard in the terminal.
    await page.mouse.move(back.left.box.left + 200, back.left.box.top + 200);
    await page.mouse.wheel(0, -400);
    await page.waitForTimeout(600);
    const scrolled = await dock();
    assert.ok(scrolled.right.latest && !scrolled.window.includes(400), 'scrolled back before the middle click');
    await shot('before-middle-click');
    await page.mouse.click(back.left.box.left + 200, back.left.box.top + 200, { button: 'middle' });
    await page.waitForTimeout(600);
    const middle = await dock();
    follows(middle, 'after a middle click on the left');
    assert.ok(middle.window.includes(400) && !middle.right.latest && middle.left.note === w.left.note,
      `a middle click on the left goes to the latest: ${middle.left.note}`);
    assert.ok(middle.column && middle.keyboard === 'terminal', 'with the keyboard in the terminal, and the view stays');
    await shot('after-middle-click');
    await toggleChord(); // the keyboard back to the document, as it was
    await page.waitForTimeout(300);
    assert.equal((await dock()).keyboard, 'view', 'the toggle chord gives it back');
  }

  // Its text is the terminal's: a double click picks a word out in the
  // terminal's own selection, and the terminal's copy chord takes it.
  const word = await page.evaluate(() => {
    const row = [...document.querySelectorAll('.at-terminal-side.left .at-terminal-text > div')].find((el) => /^line \d+ of the output/.test(el.textContent));
    const range = document.createRange();
    range.setStart(row.firstChild, 0);
    range.setEnd(row.firstChild, 4);
    const r = range.getBoundingClientRect();
    // What a copy would put on the clipboard, without putting it there.
    window.__copied = null;
    window.__writeText = navigator.clipboard.writeText;
    Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: (text) => { window.__copied = String(text); return Promise.resolve(); } });
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  const pickedOut = () => page.evaluate(() => [...document.querySelectorAll('.at-terminal-side .at-terminal-text mark.sel')].map((el) => el.textContent).join('|'));
  await page.mouse.dblclick(word.x, word.y);
  await page.waitForTimeout(300);
  assert.equal(await pickedOut(), 'line', 'a double click on a drawn word picks it out');
  assert.equal(await page.evaluate(() => String(window.getSelection())), '', 'in the terminal\'s selection, not the page\'s');
  d = await dock();
  assert.equal(d.keyboard, 'terminal', 'and the press gives the terminal the keyboard');
  assert.ok(d.column, 'and the view stays');
  // (The terminal has one on macOS and Windows: src/terminal-keyboard.js.)
  if (process.platform !== 'linux') {
    await page.keyboard.press(`${MOD}+c`);
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => window.__copied), 'line', 'the terminal\'s copy chord takes it');
    assert.equal(await pickedOut(), '', 'and it is let go, as a copy lets go of one in the terminal\'s own rows');
  }
  await page.evaluate(() => { Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: window.__writeText }); });

  // A press on a side is a press on the terminal, in the air over its rows
  // as on them.
  await page.mouse.click(w.left.box.left + w.left.box.width - 40, w.left.body.top + 12);
  await page.waitForTimeout(300);
  w = await dock();
  assert.ok(w.keyboard === 'terminal' && w.left.focused && w.right.focused, 'a press on the left gives the terminal the keyboard, and both sides are marked');
  await page.keyboard.type('echo margin-$((40+2))');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__out.includes('margin-42'));
  await page.waitForTimeout(400);
  w = await dock();
  await shot('two-sides-typed');
  assert.ok(w.window.at(-1) === 400 && w.window.length < wideHome.rows - 2 && w.left.numbers.at(-1) > 300,
    `what is typed scrolls the output up the sides: ${JSON.stringify([w.left.numbers.at(-1), w.window.at(-1), w.window.length])}`);

  // --- the terminal's search, from the terminal beside the column ---
  const send = (channel, ...args) => app.evaluate(({ BrowserWindow }, [channel, args]) => BrowserWindow.getAllWindows()[0].webContents.send(channel, ...args), [channel, args]);
  // An element the window draws over itself: in the top layer, and what a
  // pointer in its middle is on.
  const onTop = (selector, text) => page.evaluate(([selector, text]) => {
    const el = [...document.querySelectorAll(selector)].find((each) => !text || each.textContent.includes(text));
    if (!el) return { there: false };
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 20));
    return { there: true, open: el.matches(':popover-open'), seen: !!hit && (hit === el || el.contains(hit)), top: r.top, left: r.left, right: r.right };
  }, [selector, text || '']);
  {
    const found = () => page.evaluate(() => {
      const bar = document.getElementById('search-bar');
      const r = bar.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + 20, r.top + r.height / 2);
      const side = document.querySelector('.at-terminal-side.right').getBoundingClientRect();
      const marks = (selector) => [...document.querySelectorAll(`${selector} mark.find`)];
      return {
        shown: bar.style.display !== 'none', seen: !!hit && bar.contains(hit), inView: !!bar.closest('.md-viewer-scroll'),
        forTerminal: bar.classList.contains('for-terminal'), overTerminal: r.left >= side.left && r.right <= side.right + 1,
        count: document.getElementById('search-count').textContent,
        left: marks('.at-terminal-side.left .at-terminal-text').length, right: marks('.at-terminal-side.right .at-terminal-text').length,
        current: marks('.at-terminal-side .at-terminal-text').filter((m) => m.classList.contains('current')).length,
        words: [...new Set(marks('.at-terminal-side .at-terminal-text').map((m) => m.textContent))],
        carried: marks('.at-terminal-carry').length,
        inDocument: document.querySelectorAll('.md-viewer-body mark.md-search-match').length,
        keyboard: document.getElementById('terminal').contains(document.activeElement) ? 'terminal'
          : (bar.contains(document.activeElement) ? 'search' : (document.querySelector('.md-viewer-scroll') === document.activeElement ? 'view' : 'other')),
      };
    });
    await page.keyboard.press(`${MOD}+f`);
    await page.waitForTimeout(300);
    await page.keyboard.type('of the output');
    await page.waitForTimeout(1000);
    let f = await found();
    await shot('terminal-search');
    assert.ok(f.shown && f.seen && f.inView && f.forTerminal && f.keyboard === 'search',
      `the find chord in the docked terminal opens the terminal's search, its bar in the view (${JSON.stringify(f)})`);
    assert.ok(f.overTerminal, 'over the terminal\'s own side');
    assert.ok(/^\d+ of 4\d\d$/.test(f.count), `it finds what the terminal holds: ${f.count}`);
    assert.ok(f.left > 20 && f.right > 3 && f.carried === 1 && f.words.join() === 'of the output',
      `and its matches are marked in the rows drawn of the buffer, on both sides (${JSON.stringify([f.left, f.right, f.carried, f.words])})`);
    assert.equal(f.inDocument, 0, 'the document is not searched');
    const first = f.count;
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    f = await found();
    assert.notEqual(f.count, first, `Enter steps through them: ${first} then ${f.count}`);
    await page.keyboard.press(`${MOD}+f`);
    await page.waitForTimeout(300);
    f = await found();
    assert.ok(f.forTerminal && f.keyboard === 'search', 'asked for again from its bar, the search is the terminal\'s still');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    f = await found();
    w = await dock();
    assert.ok(!f.shown && !f.inView && f.left + f.right === 0 && f.keyboard === 'terminal' && w.column,
      `Esc closes it, unmarks the rows and gives the keyboard back to the terminal (${JSON.stringify(f)})`);
    // From the document the chord is the document's search, as before.
    await toggleChord();
    await page.waitForTimeout(300);
    await page.keyboard.press(`${MOD}+f`);
    await page.waitForTimeout(300);
    f = await found();
    assert.ok(f.shown && f.inView && !f.forTerminal && !f.overTerminal, `from the document it is the document's (${JSON.stringify(f)})`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    await toggleChord(); // the keyboard, back in the terminal
    await page.waitForTimeout(300);
  }

  // --- a link in the drawn rows ---
  {
    await page.keyboard.type('echo see README.md and docs/setup.md');
    await page.keyboard.press('Enter');
    await page.keyboard.type('seq 1 80'); // past the terminal's own rows, into the drawn ones
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /\n80\r?\n/.test(window.__out), null, { timeout: 10_000 });
    await page.waitForTimeout(600);
    const link = () => page.evaluate(() => {
      const row = [...document.querySelectorAll('.at-terminal-side .at-terminal-text > div')].find((each) => each.textContent.startsWith('see README.md and'));
      if (!row) return null;
      const r = row.getBoundingClientRect();
      const cell = parseFloat(getComputedStyle(row.parentElement).getPropertyValue('--at-cell-w'));
      const x = r.left + cell * 24.5; // on "docs/setup.md"
      const y = r.top + r.height / 2;
      const under = document.elementFromPoint(x, y);
      const pick = [...document.querySelectorAll('.at-terminal-pick')].find((el) => el.getClientRects().length);
      const p = pick ? pick.getBoundingClientRect() : null;
      return {
        x, y, html: row.innerHTML, cursor: getComputedStyle(under).cursor, plainX: r.left + cell * 1.5,
        // The cells picked out, counted along the row.
        picked: p ? [Math.round((p.left - r.left) / cell), Math.round((p.right - r.left) / cell), Math.abs(p.top - r.top) <= 1 && Math.abs(p.bottom - r.bottom) <= 1] : null,
      };
    });
    let l = await link();
    assert.ok(l && l.html === 'see README.md and docs/setup.md' && !l.picked, `the line has scrolled into the drawn rows: ${l && l.html}`);
    await page.mouse.move(l.x - 4, l.y);
    await page.mouse.move(l.x, l.y);
    await page.waitForTimeout(300);
    l = await link();
    await shot('drawn-link');
    assert.deepEqual(l.picked, [18, 31, true], 'a link under the pointer there is picked out, on its own cells');
    assert.equal(l.html, 'see README.md and docs/setup.md', 'over a row that is as it was');
    assert.equal(l.cursor, 'pointer', 'and the pointer says it can be pressed');
    await page.mouse.move(l.plainX, l.y);
    await page.waitForTimeout(300);
    assert.equal((await link()).picked, null, 'off it, nothing is picked out');
    // A press opens it: this one is a document, which the viewer is asked
    // for (the test's own file is what it is given), and it opens in the
    // column the reader is in.
    await app.evaluate(() => { globalThis.__asked = []; });
    await page.mouse.click(l.x, l.y);
    let asked = [];
    for (let i = 0; i < 40 && !asked.some((file) => /docs\/setup\.md$/.test(file)); i += 1) {
      await page.waitForTimeout(200);
      asked = await app.evaluate(() => globalThis.__asked.slice());
    }
    assert.ok(asked.some((file) => /docs\/setup\.md$/.test(file)), `a press on it opens what it names (${JSON.stringify([...new Set(asked)])})`);
    await docked();
    await page.waitForTimeout(1200);
    w = await dock();
    assert.ok(w.column && w.docked && w.sides === 2, 'and a document opened while the column is the view opens in it');
  }

  // --- what the window draws over itself is over the column ---
  {
    await send('wsl-notice', 'A notice of the window\'s, over the column');
    await page.waitForTimeout(300);
    let o = await onTop('body > div', 'A notice of the window\'s');
    await shot('notice-over-column');
    assert.ok(o.there && o.open && o.seen, `a notice the window shows is over the column (${JSON.stringify(o)})`);
    await page.evaluate(() => { [...document.querySelectorAll('body > div')].find((el) => el.textContent.includes('A notice of the window')).remove(); });
    // The viewer selector: its chord works in the column, and Esc gives the
    // keyboard back to who had it.
    for (const from of ['view', 'terminal']) {
      if ((await dock()).keyboard !== from) { await toggleChord(); await page.waitForTimeout(300); }
      assert.equal((await dock()).keyboard, from, `the keyboard is in the ${from}`);
      await send('viewer-shortcut', 'selector');
      await page.waitForSelector('.at-vsel-overlay');
      await page.waitForTimeout(400);
      o = await onTop('.at-vsel-overlay');
      if (from === 'view') await shot('selector-over-column');
      assert.ok(o.open && o.seen, `the viewer selector opens over the column (${JSON.stringify(o)})`);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
      w = await dock();
      assert.ok(!(await page.locator('.at-vsel-overlay').count()) && w.column && w.keyboard === from,
        `Esc closes it, and the keyboard is back in the ${from} (${w.keyboard})`);
    }
  }

  // The blank beside a block is the document's where it is the page's own
  // margin; out on the terminal's rows a double click is theirs, and the
  // document stays where it is.
  await page.waitForTimeout(300);
  w = await dock();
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
  await page.mouse.dblclick(w.left.box.right - 60, at.y);
  await page.waitForTimeout(700);
  assert.equal(await scrollTop(), scrolledTo, 'a double click on the terminal\'s rows leaves the document where it is');
  assert.ok((await dock()).column, 'and the view up');
  await page.evaluate(() => window.getSelection().removeAllRanges());
  await page.mouse.dblclick(at.x, at.y);
  await page.waitForTimeout(1200);
  const centred = await block(lowest);
  assert.ok(centred && Math.abs(centred.middle) <= 3, `one in the page's own margin brings its block to the middle: ${centred && centred.middle}`);
  await page.mouse.move((w.article.left + w.article.right) / 2, 300);
  await page.mouse.wheel(0, -100000);
  await page.waitForTimeout(600);

  // A table has the two sides' terminal as one, under it.
  at = await header();
  await page.mouse.dblclick(at.x, at.y);
  await tableUp();
  await docked();
  await page.waitForTimeout(400);
  d = await dock();
  await shot('wide-table');
  underTable(d, 'a table on a wide screen');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'));
  await docked();
  await page.waitForTimeout(400);
  w = await dock();
  assert.ok(w.sides === 2 && w.left.numbers.length > 5, 'and the column has its two sides back');
  assert.equal((await resizes()).length, 3, `for one change of width in and one back: ${await resizes()}`);
  await app.evaluate(() => { globalThis.__resizes.splice(-2); });
  await page.keyboard.press('Escape'); // the table it came back to, armed
  await page.waitForTimeout(300);
  await page.locator('.md-full-view-pages').click();
  await left();
  await settle();
  d = await dock();
  assert.ok(!d.sides && !d.rows && d.home && d.taken === ',', 'out of the column nothing of it is left');

  // --- every screen gets what it holds ---
  // A screen too small for a side beside the column (the terminal under
  // it), one too small for the column in the middle, a laptop's at a larger
  // text size, a laptop's own, a display at a larger text size, and a
  // display. The sides are counted in the terminal's
  // cells against the screen, and each screen is given the terminal back at
  // the size it had. Which of them a screen holds is by the column's measure
  // and the cell, both the platform's: here is macOS's, and elsewhere it is
  // counted (planSides, whose own test is test/terminal-dock.test.js).
  await toggleChord();
  await page.waitForFunction(() => !document.querySelector('.vb-shell.vb-md.open'));
  for (const [width, height, onMac] of [[940, 700, 'under'], [1180, 720, 1], [1280, 720, 1], [1366, 768, 1], [1440, 900, 2], [1600, 900, 2], [1920, 1080, 2]]) {
    const label = `${width}x${height}`;
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(1000);
    await page.locator('.xterm-helper-textarea').focus();
    const sized = await sttySize();
    const cellWidth = await page.evaluate(() => document.querySelector('.xterm-screen').getBoundingClientRect().width) / sized.cols;
    const counted = planSides({ width, page: column, cellWidth, chrome: 45 }); // 45: what a side spends that is not cells
    const sides = counted ? counted.sides : 'under';
    if (process.platform === 'darwin') assert.equal(sides, onMac, `${label}: the sides it holds`);
    settled = (await allResizes()).length;
    await toggleChord();
    await page.waitForSelector('.vb-shell.vb-md.open');
    await page.waitForTimeout(800);
    at = await beside('Paragraph 3 ');
    await page.mouse.dblclick(at.x, at.y);
    await entered();
    if (sides) await docked();
    else await page.waitForTimeout(2500);
    await page.waitForTimeout(700);
    w = await dock();
    await shot(`screen-${label}`);
    const sent = await resizes();
    if (sides === 'under') {
      assert.ok(w.column && w.sides === 1 && w.right && w.right.under && w.docked && w.taken === ',' && w.takenUnder === `${UNDER_COLUMN}fr`,
        `${label}: no room for the terminal beside the column: under it`);
      assert.ok(Math.abs(w.right.box.left) <= 1 && Math.abs(w.right.box.right - width) <= 1 && Math.abs(w.right.box.bottom - w.bar.top) <= 1,
        `${label}: across the screen, down to the bar: ${JSON.stringify(w.right.box)}`);
      const over = w.right.box.top - w.top;
      assert.ok(Math.abs(w.right.box.height / (over + w.right.box.height) - UNDER_COLUMN / (1 + UNDER_COLUMN)) <= 0.01,
        `${label}: the golden split's minor share of the height: ${w.right.box.height} under ${over}`);
      assert.ok(w.pane.bottom <= w.right.box.top + 0.5 && Math.abs(w.pane.width - width) <= 1, `${label}: the column over it, the screen's width: ${JSON.stringify(w.pane)}`);
      assert.ok(Math.abs(w.article.width - w.measure) <= 1.5 && Math.abs(w.article.left + w.article.width / 2 - width / 2) <= 12,
        `${label}: the document at its measure, in the middle: ${JSON.stringify(w.article)}`);
      const shown = w.rows.height / cell;
      assert.ok(Math.abs(shown - Math.round(shown)) < 0.06 && w.right.rows + Math.round(shown) === Math.floor((w.right.body.height - PAD) / cell),
        `${label}: whole rows, and the side full: ${shown}`);
      assert.equal(sent.length, 1, `${label}: one resize: ${sent}`);
      const cols = Number(sent[0].split('x')[0]);
      assert.equal(sent[0], `${cols}x${sized.rows}`, `${label}: as tall as it was`);
      assert.ok(cols >= MIN_COLS && Math.abs(w.rows.width - 18 - cols * (w.screen.width / cols)) <= 2 && width - w.rows.width < 60,
        `${label}: as many columns as the screen's width holds: ${cols}`);
    } else {
      assert.equal(w.sides, sides, `${label}: ${sides === 2 ? 'a side each side of the column' : 'the right side alone'}`);
      laidOut(w, cell, sized.rows, label);
      assert.equal(sent.length, 1, `${label}: one resize: ${sent}`);
      const cols = Number(sent[0].split('x')[0]);
      assert.equal(sent[0], `${cols}x${sized.rows}`, `${label}: as tall as it was`);
      assert.ok(cols >= MIN_COLS && cols <= 100 && cols < sized.cols, `${label}: at a width a CLI reads at: ${cols}`);
      if (width <= 1440) assert.equal(cols, MIN_COLS, `${label}: the terminal at its least, the column the rest`);
      assert.ok(Math.abs(w.rows.width - 18 - cols * (w.screen.width / cols)) <= 2 && w.right.box.width - w.rows.width <= 24,
        `${label}: a side is as wide as its columns need: ${JSON.stringify([w.right.box.width, w.rows.width])}`);
    }
    await page.locator('.md-full-view-pages').click();
    await left();
    await settle();
    await toggleChord();
    await page.waitForFunction(() => !document.querySelector('.vb-shell.vb-md.open'));
    await page.waitForTimeout(800);
    // One change of size back, to the very grid it had: a fit counted in
    // the view's cells lands a column short on some widths (1600 is one).
    assert.deepEqual(await resizes(), sides ? [sent[0], `${sized.cols}x${sized.rows}`] : [], `${label}: one resize in, one out`);
    await page.locator('.xterm-helper-textarea').focus();
    assert.deepEqual(await sttySize(), sized, `${label}: at home again, at the size it had`);
  }

  // --- the sessions picker, over the column ---
  // Last: it leaves the launcher's strip over the terminal at home.
  await toggleChord();
  await page.waitForSelector('.vb-shell.vb-md.open');
  await page.waitForTimeout(800);
  at = await beside('Paragraph 3 ');
  await page.mouse.dblclick(at.x, at.y);
  await entered();
  await docked();
  await settle();
  await page.mouse.click(w.rows.right - 40, w.rows.bottom - 8); // the keyboard, to the terminal
  await page.waitForTimeout(300);
  await send('front', 'show-picker', { sessions: [], activeIds: [], cwd: null });
  await page.waitForSelector('.at-picker-overlay');
  await page.waitForTimeout(400);
  const picker = await onTop('.at-picker-overlay');
  await shot('picker-over-column');
  assert.ok(picker.open && picker.seen, `the sessions picker opens over the column (${JSON.stringify(picker)})`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  d = await dock();
  assert.ok(!(await page.locator('.at-picker-overlay').count()) && d.column && d.docked && d.keyboard === 'terminal',
    `Esc closes it over a column still up, the keyboard in the terminal beside it (${JSON.stringify([d.column, d.docked, d.keyboard])})`);

  assert.deepEqual(errors, [], 'no page errors');
  console.log('ALL PASS');
} finally {
  await app.close();
}
