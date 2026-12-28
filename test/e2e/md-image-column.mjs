// End-to-end: an expanded image is left for the three columns.
//
// The three columns are where a document is worked on, with the terminal
// beside it. An image expanded from the two pages has the window to itself
// and closes to the column, on the image's block, the image still the
// reader's selection; one expanded from the column closes to the column as
// it was. (A table alone is left for the column the same way:
// md-table-fullscreen.mjs.)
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

const para = (i) => `Paragraph ${i} of the plan, with enough words in it to wrap onto a second and a third line of the page at this measure, so that a block has some height.`;
const source = [
  '# Reading plan', '',
  ...Array.from({ length: 6 }, (_, k) => [para(k + 1), '']).flat(),
  '![Pipeline diagram](md-diagram.svg)', '',
  ...Array.from({ length: 30 }, (_, k) => [para(k + 7), '']).flat(),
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
    const file = () => ({ success: true, path: doc, imageRoot: 'file://', content: source, mtimeMs: 1, size: source.length });
    for (const [channel, handler] of [
      ['read-markdown-file', file],
      ['stat-markdown-file', file],
      // A draft written as it rests stays on the page: this stub store holds none.
      ['md-sync-drafts', () => ({ success: true, ids: {} })],
      ['md-read-threads', () => ({ success: true, data: { version: 1, turn: 0, threads: [] } })],
      ['md-runbook-preflight', () => ({ runbook: '/stub/agent-threads/md/user-intent.md' })],
    ]) {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, handler);
    }
  }, [DOC, source]);
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type(`echo ${DOC}`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url'));
  await showPages(app, page);
  await page.waitForSelector('.vb-shell.vb-md.open .md-viewer-body h1');
  await page.waitForFunction(() => [...document.querySelectorAll('.md-viewer-body img')].some((image) => image.naturalWidth > 0), null, { timeout: 10_000 });
  await page.waitForTimeout(800);

  let shots = 0;
  const shot = async (name) => {
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${String(++shots).padStart(2, '0')}-${name}.png`) });
  };
  // Both pages hold a copy of the image: the one a pane shows.
  const imagePoint = () => page.evaluate(() => {
    for (const image of document.querySelectorAll('.md-viewer-body img')) {
      const r = image.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      if (r.width && document.elementFromPoint(x, y) === image) return { x, y };
    }
    return null;
  });
  const view = () => page.evaluate(() => {
    const scroll = document.querySelector('.md-viewer-scroll');
    const pane = document.querySelector('.primary .md-page-viewport').getBoundingClientRect();
    const image = document.querySelector('.primary .md-viewer-body img');
    const box = image.getBoundingClientRect();
    const terminal = document.getElementById('terminal');
    return {
      column: scroll.classList.contains('md-column-focus'),
      shown: scroll.matches(':popover-open'),
      expanded: !!document.querySelector('.md-image-inspector:is(:fullscreen, :popover-open)'),
      selected: (document.querySelector('img.md-copy-image') || {}).alt || '',
      copy: document.querySelector('.md-copy-body').textContent,
      // Where the image is on the column's screen, as a share of it.
      middle: Math.round(100 * ((box.top + box.bottom) / 2 - pane.top) / pane.height) / 100,
      onScreen: box.bottom > pane.top && box.top < pane.bottom,
      scrollTop: Math.round(document.querySelector('.primary .md-page-viewport').scrollTop),
      keyboard: scroll === document.activeElement || scroll.contains(document.activeElement) ? 'view' : (terminal.contains(document.activeElement) ? 'terminal' : 'elsewhere'),
      terminalBeside: !!document.querySelector('.md-full-view-terminal .at-terminal-side.right #terminal'),
      out: ((out) => (out && out.getClientRects().length ? `${out.textContent}${out.getAttribute('aria-label')}` : ''))(document.querySelector('.md-full-view-close')),
    };
  });
  const expanded = () => page.waitForFunction(() => !!document.querySelector('.md-image-inspector:is(:fullscreen, :popover-open)'));
  const closed = () => page.waitForFunction(() => !document.querySelector('.md-image-inspector'));

  // --- from the two pages: expanded over the window, closed to the column ---
  let at = await imagePoint();
  assert.ok(at, 'the image is on a page');
  await page.mouse.dblclick(at.x, at.y);
  await expanded();
  await page.waitForTimeout(600);
  let v = await view();
  await shot('expanded-from-pages');
  assert.ok(v.expanded && !v.column && v.selected === 'Pipeline diagram', `a double click expands the image over the pages (${JSON.stringify(v)})`);
  await page.keyboard.press('Escape');
  await closed();
  await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'));
  await page.waitForTimeout(1500);
  v = await view();
  await shot('column-after-image');
  assert.ok(v.column && v.shown && !v.expanded, `Esc leaves the image for the three columns (${JSON.stringify(v)})`);
  assert.ok(v.onScreen && v.middle > 0.3 && v.middle < 0.7, `with the image in the middle of its screen (${JSON.stringify(v)})`);
  assert.deepEqual([v.selected, v.copy], ['Pipeline diagram', '⧉ image'], 'still the reader\'s selection: a copy takes it');
  assert.equal(v.keyboard, 'view', 'with the keyboard in the document');
  assert.ok(v.terminalBeside, 'and the terminal beside it');
  assert.equal(v.out, '', 'which has no button out: the terminal is a press on its bar');

  // --- from the column: over the column, and back to it as it was ---
  const before = v.scrollTop;
  at = await imagePoint();
  await page.mouse.dblclick(at.x, at.y);
  await expanded();
  await page.waitForTimeout(600);
  await shot('expanded-from-column');
  await page.keyboard.press('Escape');
  await closed();
  await page.waitForTimeout(700);
  v = await view();
  assert.ok(v.column && v.shown && v.scrollTop === before && v.selected === 'Pipeline diagram',
    `an image expanded from the column closes to the column as it was (${JSON.stringify([before, v])})`);
  assert.equal(v.keyboard, 'view');

  // --- the image's bar is pressed as a view's is ---
  // Off its buttons, on the blank before them: a click is the terminal
  // alone, and with the modifier the two pages.
  const pressImageBar = async ({ modifier = false } = {}) => {
    const spot = await page.evaluate(() => {
      const bar = document.querySelector('.md-image-toolbar').getBoundingClientRect();
      const first = document.querySelector('.md-image-toolbar button').getBoundingClientRect();
      return { x: (bar.left + first.left) / 2, y: bar.top + bar.height / 2 };
    });
    await page.mouse.move(spot.x - 20, spot.y);
    await page.mouse.move(spot.x, spot.y);
    const says = await page.waitForFunction(() => (document.querySelector('.md-image-toolbar .md-full-view-hover.on') || {}).textContent, null, { timeout: 5000 })
      .then((said) => said.jsonValue(), () => '');
    if (modifier) await page.keyboard.down('ControlOrMeta');
    await page.mouse.click(spot.x, spot.y);
    if (modifier) await page.keyboard.up('ControlOrMeta');
    await page.mouse.move(spot.x, 300);
    return says;
  };
  const band = () => page.evaluate(() => {
    const shell = document.querySelector('.vb-shell.vb-md');
    return shell.classList.contains('hidden') ? 'hidden' : (shell.classList.contains('vb-full') ? 'full' : 'golden');
  });
  at = await imagePoint();
  await page.mouse.dblclick(at.x, at.y);
  await expanded();
  await page.waitForTimeout(600);
  const says = await pressImageBar();
  assert.match(says, /^Click: terminal only \u00b7 (\u2318|Ctrl)-click: split view$/, 'under the pointer the image\'s bar says what each press does');
  await closed();
  await page.waitForTimeout(1500);
  v = await view();
  assert.ok(!v.expanded && !v.column && await band() === 'hidden', `a press on the image's bar leaves for the terminal alone (${JSON.stringify(v)})`);
  assert.equal(v.keyboard, 'terminal', 'with the keyboard in the terminal');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('viewer-shortcut', 'toggle'));
  await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'));
  await page.waitForTimeout(1500);
  at = await imagePoint();
  await page.mouse.dblclick(at.x, at.y);
  await expanded();
  await page.waitForTimeout(600);
  await pressImageBar({ modifier: true });
  await closed();
  await page.waitForTimeout(1500);
  v = await view();
  assert.ok(!v.expanded && !v.column && await band() === 'golden', `and a modifier-press leaves for the split, the two pages over the terminal (${JSON.stringify(v)}, ${await band()})`);

  assert.deepEqual(errors, [], 'no page errors');
  console.log('ALL PASS');
} finally {
  await app.close();
}
