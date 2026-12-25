// The terminal's width as a view takes it and gives it back.
//
// A document's column is as wide as its serif has it, and the serif is the
// system's. A review is a page of its own and has no such column, and is given
// the same room, so the terminal beside it is as wide as beside a document:
// going from one to the other sends the shell no size, and a CLI prints nothing
// again. Held here with the system's serif and with other fonts in its place.
//
// Each time the window itself keeps its size, so the marks on the links in the
// rows follow the terminal's own change of width, there and back.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { launchElectron, CHECKOUT_DIR } from './electron.mjs';
import { pressViewBar } from './view-switch.mjs';

const require = createRequire(import.meta.url);
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-widths-')));
const repo = path.join(tmp, 'repo');
fs.mkdirSync(repo);
const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' }).toString().trim();
git('init', '-q', '-b', 'main');
git('config', 'user.email', 'e2e@example.com');
git('config', 'user.name', 'e2e');
const doc = path.join(repo, 'notes.md');
fs.writeFileSync(doc, `# Notes\n\n${Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of the notes, a line of it.`).join('\n\n')}\n`);
fs.writeFileSync(path.join(repo, 'f.py'), 'a = 1\n');
git('add', '.');
git('commit', '-qm', 'one');
fs.appendFileSync(path.join(repo, 'f.py'), 'a = 2\n');
git('commit', '-qam', 'two');
const pkgDir = path.join(repo, '.git', 'review', 'main');
fs.mkdirSync(pkgDir, { recursive: true });
const pkg = path.join(pkgDir, 'main.md');
fs.writeFileSync(pkg, `---\nrange: ${git('rev-parse', 'HEAD~1')}..${git('rev-parse', 'HEAD')}\n---\n\n# Review\n\nA change.\n\n:::diff f.py L1-2\n`);
// Rows whose links are cut at other places at every width, as a shell's are.
const address = `https://example.com/${Array.from({ length: 26 }, (_, i) => `part-${i}`).join('/')}`;
const links = Array.from({ length: 4 }, (_, i) => `${address}/${'x'.repeat(i * 9)}-end${i}`);
fs.writeFileSync(path.join(repo, 'rows.txt'), `${links.map((link, i) => `${'word '.repeat(i + 1)}${link} is where it is`).join('\n')}\n`);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, fn, ms = 20_000) {
  let last;
  for (const by = Date.now() + ms; Date.now() < by; await sleep(100)) {
    last = await fn();
    if (last) return last;
  }
  throw new Error(`${what}: ${JSON.stringify(last)}`);
}

const app = await launchElectron({
  executablePath: require('electron'),
  // --disable-gpu: the rows as text (electron.mjs).
  args: ['--no-sandbox', '--disable-gpu', `--user-data-dir=${path.join(tmp, 'userdata')}`, CHECKOUT_DIR],
  env: { ...process.env, AGENT_TERM_START_CWD: repo, AGENT_STREAM_HUB_URL: '/', TMUX: '', STY: '', ZELLIJ: '' },
  timeout: 45_000,
});
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.xterm-helper-textarea');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1600, 900));
  await sleep(1000);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  await app.evaluate(({ ipcMain }) => {
    globalThis.sizes = [];
    ipcMain.on('pty-resize', (_event, size) => globalThis.sizes.push(`${size.cols}x${size.rows}`));
  });
  const sizes = () => app.evaluate(() => globalThis.sizes.slice());
  const send = (channel, ...args) => app.evaluate(({ BrowserWindow }, [channel, args]) => BrowserWindow.getAllWindows()[0].webContents.send(channel, ...args), [channel, args]);
  const type = async (line) => {
    await page.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type(line);
    await page.keyboard.press('Enter');
    await sleep(700);
  };
  const view = () => page.evaluate(() => {
    const width = (name) => { const side = document.querySelector(`.at-terminal-side.${name}`); return side && side.getClientRects().length ? Math.round(side.getBoundingClientRect().width) : 0; };
    const document_ = document.querySelector('.md-viewer-scroll.md-column-focus');
    return {
      of: document_ ? 'document' : document.querySelector('.web-column-view') ? 'review' : '',
      sides: [width('left'), width('right')],
      column: document_ ? parseFloat(getComputedStyle(document_.querySelector('.primary .md-viewer-body')).maxWidth) : 0,
      open: !!document.querySelector('.vb-shell.open'),
    };
  });
  const inView = (of) => until(`the ${of} beside the terminal`, async () => { const at = await view(); return at.of === of && at.sides[0] > 0 && at.sides[1] > 0 && at; }, 30_000);
  const pick = async (file, of) => {
    await send('viewer-shortcut', 'selector');
    await page.locator('.at-vsel-row', { hasText: file }).first().click();
    const at = await inView(of);
    await sleep(1500); // long past a change of size, if there is one
    return at;
  };
  // The words the marks at home lie under, row by row, as one text. The links
  // are in it whole, one after another; what the shell's prompt names may
  // come after them.
  const marked = () => page.evaluate(() => {
    const screen = document.querySelector('#terminal .xterm-screen').getBoundingClientRect();
    const rows = [...document.querySelectorAll('#terminal .xterm-rows > div')];
    const height = screen.height / rows.length;
    // The longest run on the screen says a cell's width the closest.
    const longest = rows.flatMap((row) => [...row.querySelectorAll('span')]).sort((a, b) => b.textContent.length - a.textContent.length)[0];
    const cell = longest.getBoundingClientRect().width / longest.textContent.length;
    return [...document.querySelectorAll('#terminal .xterm-decoration')].map((mark) => mark.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0)
      .map((box) => ({ row: Math.round((box.top - screen.top) / height), from: Math.round((box.left - screen.left) / cell), to: Math.round((box.right - screen.left) / cell) }))
      .sort((a, b) => a.row - b.row || a.from - b.from)
      .map(({ row, from, to }) => (rows[row] ? rows[row].textContent.replace(/\u00a0/g, ' ').slice(from, to) : '?')).join('');
  });
  const marksAre = (when) => until(`the marks are on the links ${when}`, async () => (await marked()).includes(links.join('')), 5000)
    .catch(async (error) => { throw new Error(`${error.message} ${await marked()}`); });

  const leave = async () => {
    await pressViewBar(page);
    await until('the terminal alone', async () => !(await view()).open);
    await sleep(1000);
  };

  // Both opened once: the review by being printed, the document from the list,
  // which has what is not on the screen.
  await type(`echo ${doc}`);
  await type(`echo review://${pkg}`);
  await inView('review');
  await pick('notes.md', 'document');
  await leave();
  await type('cat rows.txt');
  await marksAre('at first');
  const home = await page.evaluate(() => document.querySelectorAll('#terminal .xterm-rows > div').length);

  const columns = [];
  for (const font of ['', 'font-family: monospace', 'font-size: 20px']) {
    const label = font || "the system's serif";
    if (font) await page.addStyleTag({ content: `.md-viewer-body { ${font} !important; }` });
    const before = (await sizes()).length;
    // The review first: no document's column is there to go by.
    const alone = await pick('main.md', 'review');
    const taken = (await sizes()).slice(before);
    assert.equal(taken.length, 1, `${label}: the terminal takes its width beside a review once: ${taken}`);
    const document_ = await pick('notes.md', 'document');
    const again = await pick('main.md', 'review');
    await pick('notes.md', 'document');
    assert.deepEqual((await sizes()).slice(before), taken, `${label}: and keeps it beside a document, and beside the review again`);
    for (const [at, where] of [[document_, 'a document'], [again, 'the review again']]) {
      for (const side of [0, 1]) assert.ok(Math.abs(at.sides[side] - alone.sides[side]) <= 1, `${label}: a side is as wide beside ${where}: ${at.sides} / ${alone.sides}`);
    }
    columns.push(Math.round(document_.column));
    await leave();
    await until('its own size again', async () => (await sizes()).length === before + 2);
    assert.equal(await page.evaluate(() => document.querySelectorAll('#terminal .xterm-rows > div').length), home);
    await marksAre(`back from the columns (${label})`);
  }
  assert.ok(new Set(columns).size === columns.length, `each font has a column of another width: ${columns}`);
  assert.deepEqual(errors, [], 'no page errors');
  console.log(`PASS column-widths (${columns.join(', ')})`);
} finally {
  await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
}
