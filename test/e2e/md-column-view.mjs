// End-to-end: the document in one column, full screen.
//
// A spread's pages are as wide as the window makes them and turn. The column
// is the left page's own article, scrolling, at a page's measure in the
// middle of the screen (src/full-view.js): a double click in the blank
// beside a block opens it with that block in the middle of the screen, the
// wheel scrolls it where it turned the pages, a comment and an edit are made
// as on a page, the agent's write keeps the reader's place by its block, and
// leaving puts the spread on the block the reader was at. A table, which the
// column's measure is too narrow for, opens over the column on the screen
// the column has, and gives it back.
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
    return lines;
  }).flat(),
  'The end.',
  '',
  // A table, for opening over the column.
  '| Service | Owner | Status |', '| --- | --- | --- |',
  ...Array.from({ length: 8 }, (_, r) => `| svc-${r + 1} | team-${r % 3} | ${r % 2 ? 'Ready' : 'Planned'} |`),
].join('\n');

const app = await launchElectron({ executablePath: ELECTRON_BIN, args: ['--no-sandbox', APP_DIR], timeout: 45_000 });
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.xterm-helper-textarea');
  await page.waitForTimeout(1200);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  // A screen with room for the terminal either side of the column
  // (test/e2e/md-column-terminal.mjs is about the terminal, and has the
  // narrower ones): the column is in the middle of it.
  await page.setViewportSize({ width: 1600, height: 900 });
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

  // A press on the view's bar off its buttons: on the blank between the
  // document's name and the buttons. modifier: with Cmd (Ctrl off macOS).
  const viewBarPoint = () => page.evaluate(() => {
    const r = document.querySelector('.md-full-view-bar .md-full-view-space').getBoundingClientRect();
    const bar = document.querySelector('.md-full-view-bar').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: bar.top + bar.height / 2 };
  });
  const pressViewBar = async ({ modifier = false } = {}) => {
    const at = await viewBarPoint();
    if (modifier) await page.keyboard.down('ControlOrMeta');
    await page.mouse.click(at.x, at.y);
    if (modifier) await page.keyboard.up('ControlOrMeta');
    await page.mouse.move(at.x, 300);
  };

  // --- a document opens in the three columns, and their bar is pressed ---
  await entered();
  await settle();
  {
    const opened = await view();
    assert.ok(opened.column && opened.fullscreen, `a document opened from the terminal is in the three columns (${JSON.stringify(opened)})`);
    assert.equal(await page.locator('.md-full-view-bar .md-full-view-close:visible').count(), 0,
      'whose bar has no button out to the terminal');
    const at = await viewBarPoint();
    await page.mouse.move(at.x - 20, at.y);
    await page.mouse.move(at.x, at.y);
    await page.waitForTimeout(450);
    const says = await page.evaluate(() => {
      const hover = document.querySelector('.md-full-view-hover.on');
      return [document.querySelector('.md-full-view-bar').classList.contains('md-bar-hot'), hover ? hover.textContent : ''];
    });
    assert.ok(says[0] && /^Click: terminal only \u00b7 (\u2318|Ctrl)-click: split view$/.test(says[1]),
      `under the pointer the bar lightens and says what each press does (${JSON.stringify(says)})`);
    await pressViewBar({ modifier: true });
    await left();
    await settle();
    const bandIs = () => page.evaluate(() => {
      const shell = document.querySelector('.vb-shell.vb-md');
      return shell.classList.contains('open') ? (shell.classList.contains('vb-full') ? 'full' : 'split') : 'hidden';
    });
    const split = await view();
    assert.ok(!split.column && !split.fullscreen && split.secondaryShown && await bandIs() === 'split',
      `a modifier-press on the bar leaves the three columns for the split, the two pages over the terminal (${JSON.stringify(split)}, ${await bandIs()})`);
    // The modifier on the split's own bar is the two pages, as tall as the
    // window: what the column's button to them does in one press.
    await page.waitForTimeout(450); // a step swallows clicks off the bar for a beat
    await page.locator('.vb-shell.vb-md .vb-bar').click({ position: { x: 300, y: 10 }, modifiers: ['ControlOrMeta'] });
    await page.mouse.move(300, 300);
    await page.waitForFunction(() => document.querySelector('.vb-shell.vb-md').classList.contains('vb-full'));
    await settle();
    const pages = await view();
    assert.ok(!pages.column && !pages.fullscreen && pages.secondaryShown,
      `and a modifier-press on the split's bar is the two pages at full (${JSON.stringify(pages)})`);
  }

  // --- a double click on the text is still a word's, and opens nothing ---
  let b = await block('Paragraph 3 ');
  await page.mouse.dblclick(b.left + 40, b.top + 12);
  await page.waitForTimeout(400);
  let v = await view();
  assert.ok(!v.column && !v.fullscreen, `a double click on a word opens no column (${JSON.stringify(v)})`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);

  // --- a double click beside a block of the right page opens the column on it ---
  await shot('pages');
  // The session's bar is the one thing that is the same in every view of
  // the window: as it is drawn over the pages here, so over the column, a
  // table alone and the terminal.
  const barOverPages = await page.evaluate(() => [getComputedStyle(document.querySelector('.at-chrome')).backgroundColor, getComputedStyle(document.querySelector('.at-chrome-text')).color].join(' / '));
  // The band's button for the three columns wears the view's sign where it
  // wore its name: drawn inside the button, before any view has been opened,
  // at the full views' bar's size, which the band's bar at full is.
  const bandSign = await page.evaluate(() => {
    const button = document.querySelector('.vb-bar .md-three-columns');
    const sign = button.querySelector('svg.at-view-sign');
    const r = sign.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    return {
      name: button.getAttribute('aria-label'), words: button.textContent, size: `${Math.round(r.width)}x${Math.round(r.height)}`,
      inside: r.top >= box.top + 1 && r.bottom <= box.bottom - 1 && r.left >= box.left + 1 && r.right <= box.right - 1,
    };
  });
  assert.deepEqual(bandSign, { name: 'Three columns', words: '', size: '15x15', inside: true }, 'the band\'s button for the three columns is the view\'s sign, inside the button');
  // At full the band's bar has no button out: a click on it rolls the band
  // up, as Esc does. Its three columns are its last button, in the corner
  // where the columns' bar has the way back to the pages.
  const placeOf = (selector) => page.evaluate((selector) => {
    const button = document.querySelector(selector);
    const bar = button.closest('.vb-bar, .md-full-view-bar');
    const r = button.getBoundingClientRect();
    const shown = [...bar.querySelectorAll('button')].filter((b) => !b.hidden && b.getClientRects().length);
    const last = shown[shown.length - 1];
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), last: last.getAttribute('aria-label') || last.textContent };
  }, selector);
  const toColumns = await placeOf('.vb-bar .md-three-columns');
  const copyInBand = await placeOf('.vb-bar .md-copy-body');
  assert.equal(toColumns.last, 'Three columns', 'the band\'s bar at full ends with the way to the columns: no button out');
  const onRight = await page.evaluate(() => {
    const article = document.querySelector('.secondary .md-viewer-body');
    const vp = article.parentElement.getBoundingClientRect();
    const el = [...article.querySelectorAll('p')].filter((p) => {
      const r = p.getBoundingClientRect();
      return r.top > vp.top + 120 && r.bottom < vp.bottom - 40;
    })[1];
    return el.textContent.trim().split(' ').slice(0, 2).join(' ') + ' ';
  });
  let at = await beside(onRight, 'right');
  assert.equal(at.b.pane, 'secondary', 'the block is on the right page');
  await page.mouse.dblclick(at.x, at.y);
  await entered();
  await settle();
  v = await view();
  b = await block(onRight);
  await shot('column-opened');
  assert.ok(v.column && v.fullscreen && !v.table, `the column has the screen (${JSON.stringify(v)})`);
  assert.ok(!v.secondaryShown, 'one page of text, not two');
  assert.ok(Math.abs((v.articleLeft + v.articleRight) / 2 - v.width / 2) <= 2, `in the middle of the screen (${JSON.stringify(v)})`);
  assert.ok(v.articleRight - v.articleLeft < 820, `at a page's measure, not the screen's (${v.articleRight - v.articleLeft}px)`);
  assert.ok(b && Math.abs(b.middle) <= 3, `the block asked for is in the middle of the screen (${JSON.stringify(b)})`);
  assert.equal(await page.evaluate(() => window.getSelection().toString()), '', 'and no word of it was selected');
  assert.ok(v.focusInView, 'the keyboard is with the column');

  // --- the wheel scrolls it, by the wheel's own measure ---
  const before = v.scrollTop;
  await page.mouse.move(v.width / 2, 400);
  await page.mouse.wheel(0, 130);
  await page.waitForTimeout(300);
  v = await view();
  assert.equal(v.scrollTop - before, 130, `a wheel notch scrolls the column by its own length, not by a page (${v.scrollTop - before})`);
  // The keys that turn a page scroll: a line for an arrow, a screen for Space.
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(200);
  const afterArrow = (await view()).scrollTop;
  assert.ok(afterArrow - v.scrollTop > 20 && afterArrow - v.scrollTop < 120, `an arrow scrolls a line or so (${afterArrow - v.scrollTop})`);
  await page.keyboard.press('Space');
  await page.waitForTimeout(200);
  const afterSpace = (await view()).scrollTop;
  // A screen is the column's own window's height.
  const screenful = await page.evaluate(() => document.querySelector('.primary .md-page-viewport').clientHeight);
  assert.ok(afterSpace - afterArrow > screenful * 0.75 && afterSpace - afterArrow <= screenful,
    `Space scrolls a screen (${afterSpace - afterArrow} of ${screenful})`);

  // --- a double click beside another block brings it to the middle ---
  const lower = await page.evaluate(() => {
    const article = document.querySelector('.primary .md-viewer-body');
    const vp = article.parentElement.getBoundingClientRect();
    // The lowest paragraph shown whole.
    const el = [...article.querySelectorAll('p')].filter((p) => {
      const r = p.getBoundingClientRect();
      return r.top > vp.top + vp.height * 0.5 && r.bottom < vp.bottom - 2;
    }).at(-1);
    return el.textContent.trim().split(' ').slice(0, 2).join(' ') + ' ';
  });
  at = await beside(lower, 'left');
  assert.ok(Math.abs(at.b.middle) > 80, `it is well off the middle (${at.b.middle})`);
  // In the page's own margin: past it the screen is the terminal's.
  await page.mouse.dblclick(at.x - 30, at.y);
  await page.waitForTimeout(1200);
  b = await block(lower);
  await shot('column-recentred');
  assert.ok(b && Math.abs(b.middle) <= 3, `the block beside the double click came to the middle (${JSON.stringify(b)})`);
  v = await view();
  assert.ok(v.column && v.fullscreen, 'and the column is still up');

  // --- a comment is made as on a page ---
  await page.mouse.click(b.left + 40, b.top + 12);
  await page.waitForTimeout(300);
  v = await view();
  assert.ok(v.hint.includes('type to comment') && v.hintInView, `a click arms the block, and the guide is in the column's bar (${JSON.stringify(v)})`);
  await page.keyboard.type('tighten this');
  await page.waitForTimeout(300);
  v = await view();
  await shot('column-comment');
  assert.ok(v.composer, 'a letter opens the composer under the block');
  const card = await page.evaluate(() => {
    const el = document.querySelector('.primary .md-comment-card');
    const vp = document.querySelector('.primary .md-page-viewport').getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, vpTop: vp.top, vpBottom: vp.bottom };
  });
  assert.ok(card.top >= card.vpTop && card.bottom <= card.vpBottom, `and it is on screen (${JSON.stringify(card)})`);
  // A click elsewhere rests it as a queued row, and the bar counts it.
  const other = await block(lower.replace(/\d+/, (n) => String(Number(n) - 2)));
  await page.mouse.click(other.left + 40, other.top + 12);
  await page.waitForTimeout(400);
  v = await view();
  assert.deepEqual(v.queued.map((text) => text.includes('tighten this')), [true], `the comment rests under its block (${JSON.stringify(v.queued)})`);
  assert.equal(v.count, '1 comment', 'and the bar counts it');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);

  // --- the agent's write above keeps the reader's place ---
  const held = await block(lower);
  await app.evaluate((_, source) => { globalThis.__doc = { source, mtimeMs: 2 }; },
    sourceWith({ lead: ['A paragraph the agent added at the top, long enough to take a few lines of the column and push everything under it down the page by that much.', '', 'And a second one after it.', ''] }));
  await page.waitForFunction(() => document.querySelector('.primary .md-viewer-body').textContent.includes('the agent added at the top'), null, { timeout: 8000 });
  await page.waitForTimeout(500);
  b = await block(lower);
  v = await view();
  await shot('column-refreshed');
  assert.ok(v.column && v.fullscreen, 'the column stays up across the refresh');
  assert.ok(b && Math.abs(b.top - held.top) <= 2, `and the block the reader was at is where it was (${held.top} → ${b && b.top})`);
  assert.deepEqual(v.queued.map((text) => text.includes('tighten this')), [true], 'the queued comment came through it');

  // --- an edit is typed in the text, as on a page; its note stays on screen ---
  const editing = lower.replace(/\d+/, (n) => String(Number(n) + 1));
  const gap = await page.evaluate((words) => {
    const el = [...document.querySelectorAll('.primary .md-viewer-body [data-md-anchor-id]')].find((b) => b.textContent.trim().startsWith(words));
    const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
    const range = document.createRange();
    const at = node.data.indexOf(' ');
    range.setStart(node, at);
    range.setEnd(node, at + 1);
    const r = range.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, editing);
  await page.mouse.click(gap.x, gap.y);
  await page.waitForTimeout(300);
  await page.keyboard.type('new ');
  await page.waitForTimeout(400);
  const edit = await page.evaluate(() => {
    const strip = document.querySelector('.md-editing-strip');
    const vp = document.querySelector('.primary .md-page-viewport').getBoundingClientRect();
    const r = strip ? strip.getBoundingClientRect() : null;
    return {
      inserted: [...document.querySelectorAll('.primary ins.md-pending-ins')].map((el) => el.textContent),
      strip: r ? { top: r.top, bottom: r.bottom, onScreen: r.top >= vp.top && r.bottom <= vp.bottom, inPrimary: !!strip.closest('.primary') } : null,
    };
  });
  await shot('column-edit');
  assert.equal(edit.inserted.join('').trim(), 'new', `the word typed is an insertion in the text (${JSON.stringify(edit)})`);
  assert.ok(edit.strip && edit.strip.onScreen && edit.strip.inPrimary, `and the edit's note is on screen (${JSON.stringify(edit)})`);
  // A click elsewhere rests it, and the bar counts both.
  b = await block(lower.replace(/\d+/, (n) => String(Number(n) - 1)));
  await page.mouse.click(b.left + 40, b.top + 12);
  await page.waitForTimeout(500);
  v = await view();
  assert.equal(v.count, '1 comment · 1 edit', `the bar counts what a Send would take (${JSON.stringify(v)})`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);

  // --- the bar's count goes to the next thing waiting, and its Send sends ---
  await page.mouse.move(v.width / 2, 400);
  await page.mouse.wheel(0, -900);
  await page.waitForTimeout(300);
  await page.locator('.md-full-view-count').click();
  await page.waitForTimeout(400);
  const stepped = await page.evaluate(() => {
    const vp = document.querySelector('.primary .md-page-viewport').getBoundingClientRect();
    const r = document.querySelector('.primary .md-queued-comment-mark').getBoundingClientRect();
    return (r.top + r.bottom) / 2 - (vp.top + vp.bottom) / 2;
  });
  assert.ok(Math.abs(stepped) <= 3, `the count's press brings the queued comment to the middle (${stepped})`);
  await page.locator('.md-full-view-send').click();
  await page.waitForFunction(() => !document.querySelector('.md-full-view-pending') || document.querySelector('.md-full-view-pending').hidden, null, { timeout: 8000 });
  const sent = await app.evaluate(() => globalThis.__sent.map((t) => t.body || ''));
  v = await view();
  await shot('column-sent');
  assert.equal(sent.length, 2, `Send takes the comment and the edit (${JSON.stringify(sent)})`);
  assert.ok(v.column && v.fullscreen, 'and the column stays up');

  // --- Esc backs out of what is armed, then leaves for the terminal; the band shown again is the column, where it was ---
  const terminalOnly = () => page.evaluate(() => ({
    rolledUp: document.querySelector('.vb-shell.vb-md').classList.contains('hidden'),
    // What the rolled-up handle is doing: flashing for unsent work, or at rest.
    handle: getComputedStyle(document.querySelector('.vb-shell.vb-md .vb-bar')).animationName,
    unsent: document.querySelector('.vb-shell.vb-md').classList.contains('vb-unsent'),
    keyboard: document.getElementById('terminal').contains(document.activeElement),
    home: document.getElementById('terminal').parentNode === document.body,
  }));
  const toggleChord = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('viewer-shortcut', 'toggle'));
  const leaving = await block(lower);
  v = await view();
  // A view fills the window under the session's bar: the pinned prompt and
  // the hue line under it stay over the document, as over the terminal.
  const underBar = () => page.evaluate(() => {
    const view = document.querySelector('.md-viewer-scroll').getBoundingClientRect();
    const chrome = document.querySelector('.at-chrome').getBoundingClientRect();
    const line = document.querySelector('.at-chrome-hue-divider').getBoundingClientRect();
    const band = document.querySelector('.vb-shell.vb-md').getBoundingClientRect();
    const on = (x, y) => { const el = document.elementFromPoint(x, y); return !!el && !!el.closest('.at-chrome'); };
    return {
      barSeen: on(chrome.left + 40, chrome.top + chrome.height / 2) && on(chrome.right - 4, chrome.bottom - 2),
      top: view.top, bandTop: band.top, barBottom: chrome.bottom, lineBottom: line.bottom,
      toTheBottom: Math.abs(view.bottom - innerHeight) <= 1, across: Math.abs(view.width - innerWidth) <= 1,
      // What the bar is drawn in: its ground and its words.
      drawn: [getComputedStyle(document.querySelector('.at-chrome')).backgroundColor, getComputedStyle(document.querySelector('.at-chrome-text')).color].join(' / '),
    };
  });

  let under = await underBar();
  assert.ok(under.barSeen && under.top === under.bandTop && under.top >= under.barBottom && under.top >= under.lineBottom,
    `the column begins where the band does, under the session's bar and its hue line (${JSON.stringify(under)})`);
  assert.ok(under.toTheBottom && under.across, `and has the window from there down (${JSON.stringify(under)})`);
  assert.equal(under.drawn, barOverPages, 'the bar over the column is drawn as it is over the pages');

  // The band's bar is under the column, so what it holds is in the
  // column's: the document's name, the copy button and the two columns.
  // No button out: the terminal is a press on the bar itself. No cross:
  // the document is not closed from the column.
  const bar = await page.evaluate(() => {
    const el = document.querySelector('.md-full-view-bar');
    const title = el.querySelector('.md-full-view-title');
    const box = title.getBoundingClientRect();
    return {
      buttons: [...el.querySelectorAll('button')].filter((b) => !b.hidden && b.getClientRects().length)
        .map((b) => (b.classList.contains('md-copy-body') ? 'copy'
          : (b.querySelector('svg.at-view-sign') ? `${b.querySelector('.at-view-back') ? 'arrow and ' : ''}sign of ${b.getAttribute('aria-label')}` : b.textContent))),
      // A button that goes to a view wears its sign, drawn in the button's ink and inside it.
      signs: [...el.querySelectorAll('button svg.at-view-sign')].filter((s) => s.getClientRects().length).map((s) => {
        const r = s.getBoundingClientRect();
        const b = s.parentElement.getBoundingClientRect();
        return `${Math.round(r.width)}x${Math.round(r.height)} ${r.top >= b.top + 2 && r.bottom <= b.bottom - 2 && r.left >= b.left + 2 && r.right <= b.right - 2 ? 'inside' : 'outside'} ${
          getComputedStyle(s).stroke === getComputedStyle(s.parentElement).color ? 'in its ink' : getComputedStyle(s).stroke}`;
      }),
      title: title.title, titleShown: box.width > 40 && box.height > 8,
      // Every button in the bar is one size of button: as tall, in one font.
      sizes: [...new Set([...el.querySelectorAll('button')].filter((b) => !b.hidden && b.getClientRects().length)
        .map((b) => `${Math.round(b.getBoundingClientRect().height)}px/${getComputedStyle(b).fontSize}/${getComputedStyle(b).backgroundColor}`))],
      overlap: (() => { // nothing in the bar laid over anything else in it
        const boxes = [...el.children].filter((c) => c.getClientRects().length).map((c) => c.getBoundingClientRect());
        return boxes.some((a, i) => boxes.slice(i + 1).some((b) => a.right > b.left + 1 && b.right > a.left + 1));
      })(),
    };
  });
  assert.deepEqual(bar.buttons, ['copy', 'sign of Two columns'],
    'the column\'s bar holds the copy button and the two columns, last, and no button out');
  assert.deepEqual(bar.signs, ['15x15 inside in its ink'], 'the view\'s sign is drawn inside its button');
  assert.ok(bar.title === DOC && bar.titleShown && !bar.overlap, `and the document's name (${JSON.stringify(bar)})`);
  assert.equal(bar.sizes.length, 1, `the band's buttons there are the bar's size of button: ${bar.sizes}`);
  await app.evaluate(({ clipboard }) => clipboard.writeText('nothing copied'));
  await page.locator('.md-full-view-bar .md-copy-body').click();
  await page.waitForTimeout(500);
  assert.ok((await app.evaluate(({ clipboard }) => clipboard.readText())).includes('Paragraph 1 of the plan'), 'its copy button copies the document');
  assert.equal(await page.locator('.md-full-view-bar .md-copy-body').textContent(), '\u2713', 'and says so where it was pressed');
  await page.waitForTimeout(1500); // the tick goes back to the button's name
  await page.keyboard.press('Escape');
  await left();
  await settle();
  v = await view();
  let alone = await terminalOnly();
  await shot('terminal-after-column');
  assert.ok(!v.column && !v.fullscreen && alone.rolledUp && alone.home, `Esc leaves the column for the terminal: the band is rolled up (${JSON.stringify([v, alone])})`);
  assert.ok(alone.keyboard, 'and the keyboard is the terminal\'s');
  assert.ok(!alone.unsent && !alone.handle.includes('vb-unsent-bar'), `with everything sent, the handle does not say something waits (${JSON.stringify(alone)})`);
  assert.equal((await underBar()).drawn, barOverPages, 'and the bar is as it was, over the terminal too');
  await toggleChord();
  await entered();
  await settle();
  v = await view();
  b = await block(lower);
  await shot('column-resumed');
  assert.ok(v.column && v.fullscreen, `the band shown again is the column (${JSON.stringify(v)})`);
  assert.ok(b && leaving && Math.abs((b.top - b.vpTop) - (leaving.top - leaving.vpTop)) <= 2,
    `where it was left (${JSON.stringify([leaving && leaving.top - leaving.vpTop, b && b.top - b.vpTop])})`);
  assert.ok(v.focusInView, 'with the keyboard in the document');

  // --- its button to the two columns: the spread is on the block read ---
  await page.locator('.md-full-view-pages').click();
  await left();
  await settle();
  v = await view();
  b = await block(lower);
  await shot('pages-after');
  assert.ok(!v.column && !v.fullscreen && v.secondaryShown && !(await terminalOnly()).rolledUp, `the pages are back (${JSON.stringify(v)})`);
  assert.ok(b, `on the block the reader was at ("${lower.trim()}"; ${v.spread})`);
  assert.ok(!v.hintInView, 'the key guide is back in the band\'s bar');
  // The pages are the reader's while they are up: rolled up and shown,
  // the band is the three columns again.
  await toggleChord();
  await page.waitForTimeout(400);
  await toggleChord();
  await entered();
  await settle();
  v = await view();
  assert.ok(v.column && v.fullscreen, `rolled up from the pages and shown again, the band is the three columns (${JSON.stringify(v)})`);
  await page.locator('.md-full-view-pages').click();
  await left();
  await settle();

  // --- the bar's button opens it where the left page is, and a press on its bar leaves ---
  const topOfPage = await page.evaluate(() => {
    const article = document.querySelector('.primary .md-viewer-body');
    const vp = article.parentElement.getBoundingClientRect();
    const el = [...article.querySelectorAll('p')].find((p) => p.getBoundingClientRect().top >= vp.top);
    return el.textContent.trim().split(' ').slice(0, 2).join(' ') + ' ';
  });
  const onPage = await block(topOfPage);
  await page.locator('.md-three-columns').click();
  await entered();
  await settle();
  b = await block(topOfPage);
  await shot('column-from-button');
  {
    const toPages = await placeOf('.md-full-view-bar .md-full-view-pages');
    const copyInView = await placeOf('.md-full-view-bar .md-copy-body');
    assert.equal(toPages.last, 'Two columns', 'the column\'s bar ends with the way to the pages');
    assert.ok(Math.abs(toPages.x - toColumns.x) <= 1 && Math.abs(toPages.y - toColumns.y) <= 1 && Math.abs(toPages.w - toColumns.w) <= 1,
      `where the band's way to the columns was (${JSON.stringify([toColumns, toPages])})`);
    assert.ok(Math.abs(copyInView.x - copyInBand.x) <= 1 && Math.abs(copyInView.y - copyInBand.y) <= 1,
      `and the copy button where it was in the band's (${JSON.stringify([copyInBand, copyInView])})`);
  }
  assert.ok(b && Math.abs((b.top - b.vpTop) - (onPage.top - onPage.vpTop)) <= 40, `the column opens where the left page was (${JSON.stringify([onPage.top - onPage.vpTop, b && b.top - b.vpTop])})`);
  await pressViewBar();
  await left();
  await settle();
  v = await view();
  alone = await terminalOnly();
  assert.ok(!v.column && alone.rolledUp && alone.home && alone.keyboard, `a press on the bar leaves the column for the terminal, with the keyboard (${JSON.stringify(alone)})`);
  // The handle of the rolled-up band brings the column back, as the chord does.
  await toggleChord();
  await entered();
  await settle();
  await page.locator('.md-full-view-pages').click();
  await left();
  await settle();
  v = await view();
  assert.ok(!v.column && v.secondaryShown, 'and the two columns are one press from it');

  // --- a table opens over the column, on the screen it has, and gives it back ---
  let screenChanges = 0;
  await page.exposeFunction('__screenChanged', () => { screenChanges += 1; });
  // The screen changing hands, or the window's top layer where a view fills
  // the window (preload.js, viewsFillWindow).
  await page.evaluate(() => {
    document.addEventListener('fullscreenchange', () => window.__screenChanged());
    document.querySelector('.md-viewer-scroll').addEventListener('toggle', () => window.__screenChanged());
  });
  const tableView = () => page.evaluate(() => {
    const scroll = document.querySelector('.md-viewer-scroll');
    const pane = document.querySelector('.primary .md-page-viewport');
    const vp = pane.getBoundingClientRect();
    const t = document.querySelector('.primary .md-viewer-body table').getBoundingClientRect();
    return {
      column: scroll.classList.contains('md-column-focus'), table: scroll.classList.contains('md-table-focus'),
      fullscreen: (document.fullscreenElement === scroll || scroll.matches(':popover-open')),
      tableTop: Math.round(t.top - vp.top), tableWidth: Math.round(t.width), width: window.innerWidth,
      paragraphs: [...document.querySelectorAll('.primary .md-viewer-body > p')].filter((el) => el.getClientRects().length).length,
      out: ((out) => (out && out.getClientRects().length ? `${out.textContent}${out.getAttribute('aria-label')}` : ''))(document.querySelector('.md-full-view-close')),
      marks: [...document.querySelectorAll('.primary .md-cell-waiting')].map((el) => el.textContent.trim()),
      focusInView: scroll.contains(document.activeElement),
    };
  });
  const headerPoint = () => page.evaluate(() => {
    const r = document.querySelector('.primary .md-viewer-body table th').getBoundingClientRect();
    return { x: r.left + r.width - 14, y: r.top + r.height / 2 };
  });
  await page.locator('.md-three-columns').click();
  await entered();
  await settle();
  await page.mouse.move(750, 400);
  await page.mouse.wheel(0, 100000); // the end of the document, where the table is
  await page.waitForTimeout(400);
  // The table may be taller than the column's window: back up to its
  // header.
  const above = (await tableView()).tableTop;
  if (above < 60) await page.mouse.wheel(0, above - 60);
  await page.waitForTimeout(400);
  const inColumn = await tableView();
  assert.ok(inColumn.column && inColumn.tableWidth < 700 && inColumn.tableTop > 0, `in the column the table is as narrow as the text (${JSON.stringify(inColumn)})`);
  assert.equal(inColumn.out, '', 'the column has no button out: the terminal is a press on its bar');
  screenChanges = 0;
  let h = await headerPoint();
  await page.mouse.dblclick(h.x, h.y);
  await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-table-focus'));
  await page.waitForTimeout(500);
  let t = await tableView();
  await shot('table-over-column');
  assert.ok(t.table && !t.column && t.fullscreen, `a double click on its header row opens the table full screen (${JSON.stringify(t)})`);
  assert.ok(t.tableWidth > t.width - 80 && t.paragraphs === 0, `alone and as wide as the screen (${JSON.stringify(t)})`);
  // The table has the upper half; the terminal is under it, as wide as the view.
  const halves = await page.evaluate(() => {
    const view = document.querySelector('.md-viewer-scroll').getBoundingClientRect();
    const pane = document.querySelector('.primary .md-page-viewport').getBoundingClientRect();
    const sides = [...document.querySelectorAll('.md-full-view-terminal .at-terminal-side')];
    const side = sides[0] ? sides[0].getBoundingClientRect() : null;
    const bar = document.querySelector('.md-full-view-bar').getBoundingClientRect();
    const head = document.querySelector('.primary .md-viewer-body table thead').getBoundingClientRect();
    return {
      sides: sides.length, under: !!sides[0] && sides[0].classList.contains('under'),
      terminalIn: !!sides[0] && sides[0].contains(document.getElementById('terminal')),
      across: !!side && Math.abs(side.width - view.width) <= 1,
      tableShare: (pane.bottom - view.top) / (bar.top - view.top), sideTop: side ? side.top - pane.bottom : null,
      sideToBar: side ? Math.abs(side.bottom - bar.top) <= 1 : false,
      headOnScreen: head.top >= pane.top - 1 && head.bottom <= pane.bottom,
      scrolls: document.querySelector('.primary .md-page-viewport').scrollHeight > pane.height + 40,
    };
  });
  assert.ok(halves.sides === 1 && halves.under && halves.terminalIn && halves.across && halves.sideToBar,
    `the terminal is under the table, one side as wide as the view, down to the bar (${JSON.stringify(halves)})`);
  assert.ok(halves.tableShare > 0.44 && halves.tableShare < 0.56 && halves.sideTop >= 0 && halves.sideTop < 12,
    `each has half of the view (${JSON.stringify(halves)})`);
  assert.ok(halves.headOnScreen, `and the table's header row is on screen in its half (${JSON.stringify(halves)})`);
  assert.equal(screenChanges, 0, 'on the screen the column had: the window does not move');
  assert.equal(t.out, '\u2190Three columns', 'its button out names the column it goes back to, behind an arrow');
  under = await underBar();
  assert.ok(under.barSeen && under.top === under.bandTop && under.toTheBottom && under.across,
    `a table alone is under the session's bar too (${JSON.stringify(under)})`);
  assert.equal(under.drawn, barOverPages, 'the same bar');
  assert.ok(t.focusInView, 'with the keyboard');
  // A comment on a cell there is the column's too.
  const cellPoint = (row, col) => page.evaluate(([row, col]) => {
    const r = document.querySelector('.primary .md-viewer-body table').rows[row].cells[col].getBoundingClientRect();
    return { x: r.left + 20, y: r.top + r.height / 2 };
  }, [row, col]);
  let c = await cellPoint(2, 2);
  await page.mouse.click(c.x, c.y);
  await page.waitForTimeout(250);
  await page.keyboard.type('why ready');
  await page.waitForTimeout(300);
  c = await cellPoint(5, 0);
  await page.mouse.click(c.x, c.y);
  await page.waitForTimeout(300);
  assert.deepEqual((await tableView()).marks, ['Ready'], 'a comment typed on a cell rests as the cell\'s mark');
  await page.keyboard.press('Escape'); // the cell armed by the click
  await page.waitForTimeout(250);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'));
  await page.waitForTimeout(500);
  t = await tableView();
  await shot('column-after-table');
  assert.ok(t.column && !t.table && t.fullscreen, `Esc gives the screen back to the column (${JSON.stringify(t)})`);
  assert.ok(Math.abs(t.tableTop - inColumn.tableTop) <= 2 && t.tableWidth === inColumn.tableWidth, `with its table where it was (${JSON.stringify([inColumn, t])})`);
  assert.deepEqual(t.marks, ['Ready'], 'and the comment made in the table is on it');
  assert.equal(t.out, '', 'and has no button out again');
  assert.equal(screenChanges, 0, 'still on the same screen');
  // The bar's Close goes back the same one view.
  h = await headerPoint();
  await page.mouse.dblclick(h.x, h.y);
  await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-table-focus'));
  await page.waitForTimeout(400);
  // On its sign, which the button draws again as the view swaps back: the
  // press is still the button's, not the bar's way out to the terminal.
  await page.locator('.md-full-view-close .at-view-sign').click();
  await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'));
  await page.waitForTimeout(400);
  t = await tableView();
  assert.ok(t.column && t.fullscreen && Math.abs(t.tableTop - inColumn.tableTop) <= 2, `the bar's Close gives it back too (${JSON.stringify(t)})`);
  // The screen itself taken away, from the table: all the way out to the
  // pages. Nothing takes the window's top layer from a view that fills the
  // window, so there is nothing of the kind there.
  if (!(await page.evaluate(() => !!window.pty.viewsFillWindow))) {
    h = await headerPoint();
    await page.mouse.dblclick(h.x, h.y);
    await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-table-focus'));
    await page.waitForTimeout(400);
    await page.evaluate(() => { document.exitFullscreen().catch(() => {}); });
    await page.waitForFunction(() => !document.querySelector('.md-full-view') && !document.fullscreenElement, null, { timeout: 10_000 });
    await settle();
    v = await view();
    assert.ok(!v.column && !v.table && v.secondaryShown, `the screen taken from the table leaves both views for the pages (${JSON.stringify(v)})`);
  }

  // --- left with something not sent, the document is rolled up and its handle says so ---
  v = await view();
  if (!v.column) {
    await page.locator('.md-three-columns').click();
    await entered();
    await settle();
  }
  v = await view();
  assert.equal(v.count, '1 comment', `the comment on the cell is still to be sent (${JSON.stringify(v)})`);
  await pressViewBar();
  await left();
  await settle();
  alone = await terminalOnly();
  await shot('terminal-with-unsent');
  assert.ok(alone.rolledUp && alone.home && alone.keyboard, `a press on the column's bar rolls the document up: it is not closed (${JSON.stringify(alone)})`);
  assert.ok(alone.unsent && alone.handle.includes('vb-unsent-bar'), `and its handle flashes slowly while something waits to be sent (${JSON.stringify(alone)})`);
  await toggleChord();
  await entered();
  await settle();
  v = await view();
  assert.ok(v.column && v.count === '1 comment', `shown again, the column has the comment as it was left (${JSON.stringify(v)})`);
  alone = await terminalOnly();
  assert.ok(!alone.unsent && !alone.handle.includes('vb-unsent-bar'), `and the flash is over (${JSON.stringify(alone)})`);

  assert.deepEqual(errors, [], 'no page errors');
  console.log('ALL PASS');
} finally {
  await app.close();
}
