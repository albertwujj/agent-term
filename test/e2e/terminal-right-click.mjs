// Right-click types into the prompt: the word under the pointer, or with text
// selected, the selection as the copy chord's message text, wherever the click
// lands. Exercises the complete renderer; a PTY input recorder stands in for
// the shell, which has bracketed paste on, as the agents' prompts do. It runs
// as this machine's renderer and as the Windows one, which the preload
// selects: there the terminal draws with WebGL rather than the DOM, and its
// own copy gestures are bound.
// Run after npm run build: node test/e2e/terminal-right-click.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { launchElectron } from './electron.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-right-click-'));
const preload = fs.readFileSync(path.join(repo, 'src/preload.js'), 'utf8');
const platforms = [...new Set([process.platform, 'win32'])];
for (const platform of platforms) {
  const preloadPath = path.join(tmp, `preload-${platform}.js`);
  fs.writeFileSync(preloadPath, preload.replace('platform: process.platform', `platform: '${platform}'`));
  fs.writeFileSync(path.join(tmp, `main-${platform}.cjs`), `
    const { app, BrowserWindow, ipcMain } = require('electron');
    globalThis.typed = [];
    ipcMain.on('pty-input', (_event, data) => globalThis.typed.push(data));
    ipcMain.on('pty-start', (_event, size) => { globalThis.size = size; });
    ipcMain.on('pty-resize', (_event, size) => { globalThis.size = size; });
    ipcMain.handle('get-double-click-interval', () => 500);
    app.whenReady().then(() => {
      const win = new BrowserWindow({ show: false, width: 1000, height: 650,
        webPreferences: { preload: ${JSON.stringify(preloadPath)} } });
      win.loadFile(${JSON.stringify(path.join(repo, 'src/index.html'))});
      win.show();
    });
    app.on('window-all-closed', () => app.quit());
  `);
}

const paste = (text) => `\x1b[200~${text.replace(/\n/g, '\r')}\x1b[201~`;
const isMouseReport = (data) => data.startsWith('\x1b[<');

let app;
try {
  for (const platform of platforms) {
    app = await launchElectron({
      executablePath: require('electron'),
      args: ['--no-sandbox', path.join(tmp, `main-${platform}.cjs`)],
      timeout: 45_000,
    });
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));

    // where: the cell right-clicked, [column, row]. select: drag across the
    // passage first. captured: a fullscreen TUI with the mouse, which clears the
    // live selection before the right-click, leaving the armed snapshot.
    const cases = [
      { name: 'a word, at a fresh prompt', where: [7, 3], prompt: '$ ', expect: () => 'wraps' },
      { name: 'a word, against a half-typed argument', where: [7, 3], prompt: '$ cat', expect: () => ' wraps' },
      { name: 'the selection, clicked on a word inside it', select: true, where: [4, 1], prompt: '$ cat' },
      { name: 'the selection, clicked on a word outside it', select: true, where: [3, 3], prompt: '$ cat' },
      { name: 'the saved selection under mouse capture', select: true, captured: true, where: [4, 1], prompt: '$ ' },
    ];
    // While a comment is written it types nothing: what was written waits, and
    // the output goes on.
    {
      await page.waitForSelector('.xterm-helper-textarea', { state: 'attached' });
      const size = await app.evaluate(() => globalThis.size);
      const output = (data) => app.evaluate(({ BrowserWindow }, data) => BrowserWindow.getAllWindows()[0].webContents.send('pty-output', data), data);
      await output(`\x1b[?2004h${'\r\n'.repeat(3)}alpha beta${'\r\n'.repeat(17)} x wraps y\r\n$ `);
      await page.waitForTimeout(200);
      const rect = await page.locator('.xterm-screen').boundingBox();
      const cell = (column, row) => [rect.x + rect.width / size.cols * (column + 0.5), rect.y + rect.height / size.rows * (row + 0.5)];
      await page.mouse.dblclick(...cell(1, 3));
      await page.waitForSelector('.terminal-comment-selection-hint');
      await page.keyboard.type('Shorter');
      await page.waitForSelector('.terminal-comment-bubble textarea');
      await output('more');
      await page.waitForSelector('.at-paused');
      await app.evaluate(() => { globalThis.typed = []; });
      await page.mouse.click(...cell(3, 20), { button: 'right' });
      await page.waitForSelector('.at-paused', { state: 'detached' });
      assert.deepEqual(await app.evaluate(() => globalThis.typed), [], 'a right-click while a comment is written types nothing');
      assert.equal(await page.locator('.terminal-comment-bubble').count(), 0);
      assert.equal(await page.locator('.terminal-comment-footer-count').textContent(), '1 comment', 'and what was written waits');
      await page.reload();
      console.log(`PASS ${platform}: right-click while a comment is written only goes on with the output`);
    }
    for (const [index, { name, where, prompt, select, captured, expect }] of cases.entries()) {
      if (index) await page.reload();
      await page.waitForSelector('.xterm-helper-textarea', { state: 'attached' });
      const size = await app.evaluate(() => globalThis.size);
      // The first row runs to the terminal's right edge, so smart copy reads its
      // break as a wrap; "• next item" starts a line of its own.
      let first = '⏺ selected prose';
      while (first.length + 5 <= size.cols - 2) first += ' more';
      const lines = [first, '  wraps here', '• next item'];
      const passage = `${first.slice(2)} wraps here\nnext item`;
      const output = select ? [...lines, prompt] : ['alpha beta', '', 'gamma', ' x wraps y', prompt];
      await app.evaluate(({ BrowserWindow }, { captured, output }) => {
        BrowserWindow.getAllWindows()[0].webContents.send('pty-output', '\x1b[?2004h'
          + (captured ? '\x1b[?1049h\x1b[?1003h\x1b[?1006h' : '')
          + output.join('\r\n'));
      }, { captured: !!captured, output });
      // Wait for xterm to parse and paint before acting on its cell grid.
      await page.waitForTimeout(200);
      const rect = await page.locator('.xterm-screen').boundingBox();
      const cellWidth = rect.width / size.cols;
      const cellHeight = rect.height / size.rows;
      const cell = (column, row) => [rect.x + cellWidth * (column + 0.5), rect.y + cellHeight * (row + 0.5)];

      if (select) {
        await page.keyboard.down('Shift');
        await page.mouse.move(...cell(0, 0));
        await page.mouse.down();
        await page.mouse.move(rect.x + cellWidth * (lines.at(-1).length + 0.1),
          rect.y + cellHeight * (lines.length - 0.5), { steps: 5 });
        await page.mouse.up();
        await page.keyboard.up('Shift');
        await page.waitForSelector('.terminal-comment-selection-hint');
        await page.waitForSelector('.terminal-comment-mark', { state: 'attached' });
      }
      if (captured) {
        // xterm treats the reported mouse move as input and clears its native
        // selection; the pill stays armed on its snapshot.
        await page.mouse.move(...cell(20, lines.length + 1));
        await page.waitForTimeout(200);
        assert.ok((await app.evaluate(() => globalThis.typed)).some(isMouseReport),
          'the TUI must receive a mouse report before testing its saved selection');
        assert.equal(await page.locator('.terminal-comment-selection-hint').count(), 1);
      }

      await app.evaluate(() => { globalThis.typed = []; });
      await page.mouse.click(...cell(...where), { button: 'right' });
      await page.waitForTimeout(250);
      const typed = (await app.evaluate(() => globalThis.typed)).filter(data => !isMouseReport(data));
      const lead = prompt.endsWith(' ') ? '' : ' ';
      assert.deepEqual(typed, [paste(expect ? expect() : `${lead}${passage}`)], name);

      // The paste ends the selection, as a copy does: no highlight, no pill, and
      // the next key goes to the shell rather than into a comment.
      assert.equal(await page.locator('.terminal-comment-selection-hint, .terminal-comment-mark').count(), 0,
        'the paste must clear the selection highlight and hint');
      await app.evaluate(() => { globalThis.typed = []; });
      await page.keyboard.type('x');
      assert.equal(await page.locator('.terminal-comment-bubble').count(), 0,
        'typing after the paste must not open a comment on the old selection');
      assert.deepEqual((await app.evaluate(() => globalThis.typed)).filter(data => !isMouseReport(data)), ['x']);
      console.log(`PASS ${platform}: right-click types ${name}`);
    }
    assert.deepEqual(errors, [], 'the renderer must run without errors');
    await app.close();
    app = null;
  }
} finally {
  if (app) await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
