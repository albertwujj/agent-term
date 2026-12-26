// What a CLI says is in the terminal once, whatever changes the width.
//
// A CLI that draws inline prints its screen again for a new width, and what the
// old width had of it in the scrollback was left there as a second copy. It is
// taken out (src/regrid.js) beside a document, in the window made narrower, and
// for the Chrome panel. Each time the marks on the links are on their links: the
// rows below what was taken out have other numbers then.
//
// The CLI here is a stand-in that does what was measured of Claude Code: told of
// a new size, it clears its screen a beat later and prints the last lines that
// fit it, with its prompt under them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { launchElectron, CHECKOUT_DIR } from './electron.mjs';
import { pressViewBar } from './view-switch.mjs';

const require = createRequire(import.meta.url);
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-copies-')));
fs.writeFileSync(path.join(tmp, 'notes.md'), `# Notes\n\n${Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of the notes.`).join('\n\n')}\n`);
const LINES = 60;
const LINKS = [30, 44, 52, 57]; // the lines that name the document
fs.writeFileSync(path.join(tmp, 'cli.js'), `
const line = (i) => 'Item ' + String(i).padStart(2, '0') + (${JSON.stringify(LINKS)}.includes(i) ? ' is about notes.md' : ' has something to say') + ' that goes on for as long as it takes to be wrapped in a terminal that stands beside a page, number ' + i + '.';
const said = Array.from({ length: ${LINES} }, (_, i) => line(i + 1));
const frame = () => ['\\u2500'.repeat(process.stdout.columns), '> ', '\\u2500'.repeat(process.stdout.columns), '  the status line'];
const rowsOf = (text) => Math.ceil(text.length / process.stdout.columns);
process.stdout.write('\\x1b[2J\\x1b[H' + [...said, ...frame()].join('\\r\\n'));
let timer;
process.stdout.on('resize', () => { clearTimeout(timer); timer = setTimeout(() => {
  const { rows } = process.stdout;
  let room = rows - 4;
  const fits = [];
  for (const text of [...said].reverse()) { room -= rowsOf(text); if (room < 0) break; fits.unshift(text); }
  process.stdout.write('\\x1b[H' + '\\x1b[2K\\x1b[1B'.repeat(rows) + '\\x1b[H' + [...fits, ...frame()].join('\\r\\n'));
}, 60); });
process.stdin.resume();
`);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, fn, ms = 20_000) {
  let last;
  for (const by = Date.now() + ms; Date.now() < by; await sleep(100)) {
    last = await fn();
    if (last === true || (last && !last.not)) return last;
  }
  throw new Error(`${what}: ${JSON.stringify(last)}`);
}

const app = await launchElectron({
  executablePath: require('electron'),
  // --disable-gpu: the rows as text (electron.mjs).
  args: ['--no-sandbox', '--disable-gpu', `--user-data-dir=${path.join(tmp, 'userdata')}`, CHECKOUT_DIR],
  env: { ...process.env, AGENT_TERM_START_CWD: tmp, AGENT_STREAM_HUB_URL: '/', TMUX: '', STY: '', ZELLIJ: '' },
  timeout: 45_000,
});
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.xterm-helper-textarea');
  const size = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  const send = (channel, ...args) => app.evaluate(({ BrowserWindow }, [channel, args]) => BrowserWindow.getAllWindows()[0].webContents.send(channel, ...args), [channel, args]);
  await app.evaluate(({ ipcMain }) => {
    globalThis.copies = [];
    ipcMain.on('panel-copy', (_event, copy) => globalThis.copies.push(copy.data));
  });
  await size(1600, 900);
  await sleep(1000);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');

  // All the terminal says, by the copy a Chrome panel gets of it. For one as wide
  // as the terminal is already, nothing changes its size.
  let id = 0;
  const copyAt = async (cols) => {
    id += 1;
    const had = await app.evaluate(() => globalThis.copies.length);
    await send('panel-take', { id, cols });
    const copy = await until('a copy', async () => (await app.evaluate((_electron, n) => globalThis.copies[n], had)) || false);
    return copy.replace(/\x1b\][^\x07]*\x07|\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\s/g, '');
  };
  const back = async () => {
    await send('panel-returned', {});
    await until('the terminal back from Chrome', () => page.evaluate(() => !document.querySelector('.at-panel-cover, .at-panel-words')));
  };
  const all = Array.from({ length: LINES }, (_, i) => i + 1).join(' ');
  const items = (text) => [...text.matchAll(/Item(\d\d)(?:hassomething|isabout)/g)].map((m) => +m[1]).join(' ');
  const once = async (when) => {
    const cols = await page.evaluate(() => Math.max(...[...document.querySelectorAll('.xterm-rows > div')].map((row) => (row.textContent.match(/\u2500/g) || []).length))); // the CLI's rule
    const said = items(await copyAt(cols));
    await back();
    assert.equal(said, all, `every line once ${when}`);
  };
  // The words under the marks at the terminal's own rows, and how many links those have.
  const marks = () => page.evaluate(() => {
    const own = [...document.querySelectorAll('.xterm-rows > div')];
    const screen = document.querySelector('.xterm-screen').getBoundingClientRect();
    const height = screen.height / own.length;
    const longest = own.flatMap((row) => [...row.querySelectorAll('span')]).sort((a, b) => b.textContent.length - a.textContent.length)[0];
    const cell = longest.getBoundingClientRect().width / longest.textContent.length;
    const under = [...document.querySelectorAll('.xterm-decoration')].map((mark) => mark.getBoundingClientRect()).filter((box) => box.width > 0 && box.height > 0)
      .map((box) => { const row = own[Math.round((box.top - screen.top) / height)]; return row ? row.textContent.replace(/\u00a0/g, ' ').slice(Math.round((box.left - screen.left) / cell), Math.round((box.right - screen.left) / cell)) : '?'; });
    return { under, links: own.filter((row) => row.textContent.includes('notes.md')).length };
  });
  const marked = (when) => until(`the marks are on the links ${when}`, async () => {
    const { under, links } = await marks();
    return (links > 0 && under.length === links && under.every((text) => text === 'notes.md')) || { not: { under, links } };
  }, 5000);
  const settled = async (when) => { await sleep(700); await marked(when); await once(when); };

  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type(`"${process.execPath}" cli.js`);
  await page.keyboard.press('Enter');
  await until('the CLI', () => page.evaluate(() => [...document.querySelectorAll('.xterm-rows > div')].some((row) => row.textContent.replace(/\u00a0/g, ' ').includes('the status line'))));
  await settled('at first');

  for (const [width, sides] of [[1600, 2], [1098, 1]]) {
    if (width !== 1600) { await size(width, 800); await settled(`in a window ${width} wide`); }
    for (let i = 0; i < 2; i += 1) {
      // By the shortcuts: a press on the link is given up when another window
      // takes the focus, as one does where tests run side by side.
      if (width === 1600 && !i) await send('open-recent-viewer-url');
      else await send('viewer-shortcut', 'toggle');
      await until('the document', () => page.evaluate((count) => [...document.querySelectorAll('.at-terminal-side')].filter((side) => side.getClientRects().length).length === count && !!document.querySelector('.vb-shell.vb-md.open'), sides));
      await settled(`beside a document, ${sides} sides, time ${i + 1}`);
      // To the Chrome panel and back, the document staying.
      assert.equal(items(await copyAt(46)), all, 'every line once in the panel');
      await sleep(600);
      await back();
      await settled(`back from Chrome beside the document, ${sides} sides, time ${i + 1}`);
      await pressViewBar(page);
      await until('the terminal alone', () => page.evaluate(() => !document.querySelector('.vb-shell.open')));
      await settled(`with the document gone, time ${i + 1}`);
    }
  }
  assert.deepEqual(errors, [], 'no page errors');
  console.log('PASS width-copies');
} finally {
  await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
