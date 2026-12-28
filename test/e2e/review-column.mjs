// A review in the three columns: its page in the middle, the terminal either
// side (src/web-column-view.js), as a document is in the md viewer's.
//
// The page is the band's own <webview>, put in the window's top layer where
// it is, so it is not loaded again (what is typed in it survives). At the
// column's width it lays itself out in one column by its own stylesheet
// (src/tools/review.py): a change's old lines over its new ones, a comment
// under the line it is on, the outline away. The view is the reader's from
// when it is asked for: a review opened from a document's three columns
// opens in them, at the terminal's same width, and the band comes back in it.
// Its bar counts what waits in the page (a decision to confirm, a thread the
// agent handed back, a thread not sent) with the comments waiting on the
// terminal, and steps through them. A Send beside the terminal takes the
// page's unsent and the terminal's in one message wherever it is pressed:
// the bar's, the page's own, the terminal's composer; an open edit of the
// commit message goes with it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchElectron } from './electron.mjs';
import { showPages, pressViewBar } from './view-switch.mjs';

const require = createRequire(import.meta.url);
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHOTS = process.env.AT_SHOTS || '';
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-rvcol-')));
const repo = path.join(tmp, 'r');
fs.mkdirSync(repo);
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'e2e');
git('config', 'user.email', 'e2e@example.invalid');
fs.writeFileSync(path.join(repo, 'limits.py'), [
  'def limit(tenant):',
  '    # how many requests a tenant may make',
  '    per_request = 10',
  '    window = 60',
  '    return per_request * window',
  '',
  '',
  'def reset(tenant):',
  '    pass',
  '',
].join('\n'));
const DOC = path.join(repo, 'notes.md');
fs.writeFileSync(DOC, ['# Notes', '', ...Array.from({ length: 30 }, (_, i) => [`Paragraph ${i + 1} of the notes, long enough to wrap onto a second line of the page at this measure.`, '']).flat()].join('\n'));
git('add', '.');
git('commit', '-qm', 'Base');
const base = git('rev-parse', 'HEAD');
// Three lines rewritten as four, and a function added after what is unchanged.
fs.writeFileSync(path.join(repo, 'limits.py'), [
  'def limit(tenant):',
  '    # how many requests a tenant may make',
  '    per_session = 12',
  '    window = 30',
  '    burst = 2',
  '    return per_session * window',
  '',
  '',
  'def reset(tenant):',
  '    pass',
  '',
  '',
  'def audit(tenant):',
  '    return True',
  '',
].join('\n'));
git('commit', '-qam', 'Count per session');
// The runbook a review's send looks for, vendored where the host looks first.
// Without one, a send stops at a dialog this test has nobody to answer.
fs.mkdirSync(path.join(repo, 'ai', 'agent-threads', 'code'), { recursive: true });
fs.writeFileSync(path.join(repo, 'ai', 'agent-threads', 'code', 'produce-review.md'), '# produce review (stub)\n');
const dir = path.join(repo, '.git', 'review', 'main');
fs.mkdirSync(dir, { recursive: true });
const pkg = path.join(dir, 'main.md');
fs.writeFileSync(pkg, `---\nrange: ${base}..${git('rev-parse', 'HEAD')}\n---\n
## The limit

The limit is counted per session now.

:::diff limits.py L1-14

## [unconfirmed] Decision: a burst of two

Two requests over the limit are let through before any is refused.
`);
const message = (body) => ({ author: 'user', body, ts: Date.now() - 60_000, turn: 1 });
fs.writeFileSync(path.join(dir, 'main-comments.json'), JSON.stringify({ version: 1, turn: 1, threads: [
  { id: 'on-old', anchor: { path: 'limits.py', side: 'old', line: '4', snippet: 'window = 60' }, anchor_status: 'ok', messages: [message('Why was it sixty?')] },
  { id: 'on-new', anchor: { path: 'limits.py', side: 'new', line: '5', snippet: 'burst = 2' }, anchor_status: 'ok', messages: [message('Is two enough?')] },
] }));
// The agent has answered the first.
fs.writeFileSync(path.join(dir, 'main-agent.jsonl'), JSON.stringify({ thread: 'on-old', body: 'Sixty was the old default.', ts: Date.now() - 30_000, turn: 1 }) + '\n');
// What a Send writes to the terminal is read from here: a program in the
// shell that keeps every byte it is given (a paste clears the prompt first,
// with keys that would end anything reading by the line).
const received = path.join(tmp, 'received.txt');
const keeper = path.join(tmp, 'keep.cjs');
fs.writeFileSync(keeper, `
  const fs = require('node:fs');
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdout.write('keeping\\r\\n');
  process.stdin.on('data', (data) => fs.appendFileSync(${JSON.stringify(received)}, data));
`);
const sent = () => (fs.existsSync(received) ? fs.readFileSync(received, 'utf8') : '');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(fn, message, timeout = 20_000) {
  const until = Date.now() + timeout;
  let last;
  while (Date.now() < until) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(100);
  }
  throw new Error(`${message}: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}

const app = await launchElectron({
  executablePath: require('electron'),
  // --disable-gpu: the terminal's rows as text (electron.mjs).
  args: ['--no-sandbox', '--disable-gpu', `--user-data-dir=${path.join(tmp, 'userdata')}`, APP_DIR],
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
    globalThis.__resizes = [];
    ipcMain.on('pty-resize', (_event, size) => globalThis.__resizes.push(`${size.cols}x${size.rows}`));
  });
  const resizes = () => app.evaluate(() => globalThis.__resizes.slice());
  const send = (channel, ...args) => app.evaluate(({ BrowserWindow }, [channel, args]) => BrowserWindow.getAllWindows()[0].webContents.send(channel, ...args), [channel, args]);
  const shot = async (name) => {
    if (!SHOTS) return;
    fs.mkdirSync(SHOTS, { recursive: true });
    await sleep(1200); // the guest's page and the terminal's rows are painted a frame or two after they are laid out
    // The whole window as it is composited, the guest's page with it.
    const b64 = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(b64, 'base64'));
  };
  const typeAtHome = async (line) => {
    await page.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type(line);
    await page.keyboard.press('Enter');
    await sleep(700);
  };
  // Output enough to scroll out of the terminal, for its scrollback's side.
  await typeAtHome('for i in $(seq 1 70); do echo "line $i of the output says word$i here"; done');
  const inReview = (code) => app.evaluate(({ webContents }, code) => {
    const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview'
      && /[/\\]review[/\\]main[/\\]main\.html(?:$|[?#])/.test(w.getURL()));
    return guest ? guest.executeJavaScript(code) : null;
  }, code);
  const reviewReady = () => waitFor(() => inReview('!!document.querySelector(\'section[data-path="limits.py"] .d-split\') && !!document.querySelector(\'[data-rv-tid="on-new"]\')'),
    'the review did not draw its diff and its threads', 30_000);
  // The window's side of it.
  const state = () => page.evaluate(() => {
    const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }; };
    const shell = document.querySelector('.vb-shell.vb-web');
    const content = shell && shell.querySelector('.vb-content');
    const active = document.activeElement;
    const md = document.querySelector('.md-viewer-scroll');
    const side = (which) => document.querySelector(`.at-terminal-side.${which}`);
    return {
      column: !!content && content.classList.contains('web-column-view') && content.matches(':popover-open'),
      surface: !!document.querySelector('.at-fullscreen-surface'),
      open: !!shell && shell.classList.contains('open'),
      hidden: !!shell && shell.classList.contains('hidden'),
      page: content ? box(content.querySelector('webview')) : null,
      left: box(side('left')),
      right: box(side('right')),
      // The terminal itself is in the right side, in the view.
      docked: !!(side('right') && side('right').querySelector('#terminal, .xterm')),
      sidesInReview: !!content && content.querySelectorAll('.at-terminal-side').length,
      mdColumn: !!md && md.classList.contains('md-column-focus'),
      keyboard: !active ? '' : active.tagName === 'WEBVIEW' ? 'page' : active.closest('.xterm') ? 'terminal' : active.tagName,
      name: content ? content.getAttribute('aria-label') : null,
      bar: content ? [...content.querySelectorAll('.md-full-view-bar button')].filter((b) => !b.closest('[hidden]') && !b.hidden).map((b) => b.getAttribute('aria-label') || b.textContent) : [],
      bandButton: (() => { const b = shell && shell.querySelector('.vb-bar .web-three-columns'); return b ? { hidden: b.hidden, name: b.getAttribute('aria-label'), view: b.dataset.view } : null; })(),
      // The bar's count of what waits, and whether its Send is offered.
      count: (() => { const c = content && content.querySelector('.md-full-view-pending:not([hidden]) .md-full-view-count'); return c ? c.textContent : ''; })(),
      send: (() => { const b = content && content.querySelector('.md-full-view-pending:not([hidden]) .md-full-view-send'); return !!b && !b.hidden; })(),
      bubble: (() => { const b = document.querySelector('.terminal-comment-bubble textarea'); return b ? b.value : null; })(),
      hint: !!document.querySelector('.terminal-comment-selection-hint'),
      width: window.innerWidth,
    };
  });
  // The page's side: its width, and where each line of the diff and each
  // thread is, top to bottom.
  const layout = () => inReview(`(() => {
    const at = (el) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top + scrollY), bottom: Math.round(r.bottom + scrollY), left: Math.round(r.left), height: Math.round(r.height) }; };
    const lines = [];
    for (const td of document.querySelectorAll('section[data-path="limits.py"] .d-split td.code[data-line]')) {
      const b = at(td);
      if (!b.height) continue;
      const kind = ['add', 'del', 'ctx'].find((k) => td.classList.contains(k));
      lines.push({ key: kind + ' ' + td.dataset.side + ' ' + td.dataset.line, ...b });
    }
    for (const id of ['on-old', 'on-new']) {
      const card = document.querySelector('[data-rv-tid="' + id + '"]');
      if (card) lines.push({ key: 'thread ' + id, ...at(card) });
    }
    lines.sort((a, b) => a.top - b.top || a.left - b.left);
    return {
      width: innerWidth,
      mark: window.__mark || 0,
      toc: getComputedStyle(document.getElementById('toc')).display,
      over: document.body.classList.contains('nav-over'),
      ground: getComputedStyle(document.body).backgroundColor,
      lines,
    };
  })()`);
  const keys = (l) => l.lines.map((line) => line.key);
  const lineOf = (l, key) => l.lines.find((line) => line.key === key);

  // A comment on the nth output row of the terminal's scrollback, beside the
  // page, typed into the terminal's composer and left open.
  const commentOnScrollback = async (nth, words) => {
    const row = await page.evaluate((nth) => {
      const text = document.querySelector('.at-terminal-side.left .at-terminal-body .at-terminal-text');
      const el = text ? [...text.children].filter((r) => /^line \d+ of the output/.test(r.textContent))[nth] : null;
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, height: r.height, cell: parseFloat(text.style.getPropertyValue('--at-cell-w')) };
    }, nth);
    assert.ok(row, `the scrollback is on the left of the page, with an output row ${nth}`);
    await page.mouse.dblclick(row.left + 19.5 * row.cell, row.top + row.height / 2); // in "output"
    await waitFor(async () => (await state()).hint, 'a double click in the scrollback picked nothing out');
    await page.keyboard.type(words);
    return waitFor(async () => { const x = await state(); return x.bubble === words && x; }, 'the key did not open the terminal\'s composer');
  };

  // --- the band's page: old beside new, and the way to the three columns ---
  await typeAtHome(`echo review://${pkg}`);
  await send('open-recent-viewer-url');
  await page.waitForSelector('.vb-shell.vb-web.open', { timeout: 30_000 });
  await reviewReady();
  // A review opens in the three columns. Their bar has no button out to
  // the terminal, and the modifier on it is the split: the band's page
  // over the terminal. The size chord from the split is the page at full.
  let s = await waitFor(async () => { const x = await state(); return x.column && x.docked && x; }, 'the review did not open in the three columns', 20_000);
  assert.ok(!s.bar.includes('Terminal only'), `the three columns have no button out to the terminal (${s.bar})`);
  await sleep(1200);
  await pressViewBar(page, { modifier: true });
  s = await waitFor(async () => { const x = await state(); return !x.column && x.open && !x.docked && x; }, 'a modifier-press on the columns\' bar did not show the band\'s page');
  assert.ok(await page.evaluate(() => !document.querySelector('.vb-shell.vb-web.vb-full')), 'at the split, over the terminal');
  await sleep(1200);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('viewer-shortcut', 'size'));
  await waitFor(() => page.evaluate(() => !!document.querySelector('.vb-shell.vb-web.open.vb-full')), 'the size chord from the split did not show the page at full');
  await sleep(1200);
  s = await state();
  assert.deepEqual(s.bandButton, { hidden: false, name: 'Three columns', view: 'column' }, 'a review\'s band has the button to the three columns');
  let l = await layout();
  assert.ok(l.width > 900 && l.toc !== 'none', `the band's page has the outline beside it (${l.width}, ${l.toc})`);
  assert.ok(lineOf(l, 'del old 3').top === lineOf(l, 'add new 3').top && lineOf(l, 'add new 3').left > lineOf(l, 'del old 3').left,
    'in the band a change is side by side: the old line and the new on one row');
  await shot('01-band');
  console.log('PASS the band\'s page is side by side, with a button to the three columns');

  // --- from a document's three columns: the review opens in them, the terminal as wide ---
  await typeAtHome(`echo ${DOC}`);
  await send('open-recent-viewer-url');
  await page.waitForSelector('.vb-shell.vb-md.open', { timeout: 20_000 });
  await page.waitForSelector('.md-viewer-body h1');
  s = await waitFor(async () => { const x = await state(); return x.mdColumn && x.docked && x.left && x.right && x; }, 'the document did not open in its three columns');
  const beside = { left: s.left.width, right: s.right.width };
  await sleep(600);
  const before = await resizes();
  assert.ok(before.length >= 1, 'the terminal took the columns\' width');
  await send('viewer-shortcut', 'selector');
  await page.waitForSelector('.at-vsel-row');
  const row = page.locator('.at-vsel-row', { hasText: 'main.md' }).first();
  assert.ok(await row.count(), 'the review is in the viewer selector');
  await row.click();
  s = await waitFor(async () => { const x = await state(); return x.column && x.docked && x.sidesInReview === 2 && x; },
    'the review did not open in the three columns the document was in', 30_000);
  await reviewReady();
  assert.equal(s.name, 'Three columns');
  assert.ok(!s.mdColumn, 'the document\'s view is gone');
  // The same columns of the same grid: the pty was sent no size between the
  // two. (A side's own width is its columns in cells measured off the grid
  // it has, which is a pixel off from one grid to another.)
  assert.deepEqual(await resizes(), before, 'the terminal went from the document\'s columns to the review\'s without a change of size');
  assert.ok(Math.abs(s.left.width - beside.left) <= 1 && Math.abs(s.right.width - beside.right) <= 1,
    `and is as wide beside a review as beside a document (${JSON.stringify([beside, s.left.width, s.right.width])})`);
  assert.ok(s.left.left === 0 && s.page.left === s.left.width && s.right.left === s.page.left + s.page.width && s.right.left + s.right.width === s.width,
    `three columns across the window: scrollback, page, terminal (${JSON.stringify([s.left, s.page, s.right])})`);
  assert.deepEqual(s.bar.slice(-2), ['Outline', 'Two columns'], 'the bar has the outline, and the way to the band\'s page, last');
  assert.ok(!s.bar.includes('Terminal only'), 'and no button out: the terminal is a press on the bar');
  await shot('02-three-columns');
  console.log('PASS a review opened from a document\'s three columns opens in them, at the terminal\'s same width');

  // --- the page in one column ---
  l = await waitFor(async () => { const x = await layout(); return x.width <= 900 && x; }, 'the page was not given the column\'s width');
  assert.equal(l.toc, 'none', 'the outline is not beside the page');
  assert.equal(l.ground, 'rgb(231, 234, 240)', 'the page\'s ground is the frame\'s');
  assert.deepEqual(keys(l), [
    'ctx new 1', 'ctx new 2',
    'del old 3', 'del old 4', 'thread on-old', 'del old 5',
    'add new 3', 'add new 4', 'add new 5', 'thread on-new', 'add new 6',
    'ctx new 7', 'ctx new 8', 'ctx new 9', 'ctx new 10',
    'add new 11', 'add new 12', 'add new 13', 'add new 14',
  ], 'one column: an unchanged line once, a change\'s old lines over its new ones, each thread under its line');
  assert.equal(new Set(l.lines.filter((line) => !line.key.startsWith('thread')).map((line) => line.left)).size, 1, 'every line of code in the one column');
  for (let i = 1; i < l.lines.length; i += 1) {
    assert.ok(l.lines[i].top >= l.lines[i - 1].bottom - 1, `nothing lies over the line before it (${l.lines[i - 1].key} / ${l.lines[i].key})`);
  }
  console.log('PASS in the column a diff is one column, old lines over new, threads under their lines');

  // --- the keyboard: the page's, the terminal's, and Esc there is the CLI's ---
  await inReview('window.__mark = 7; 1');
  assert.equal(s.keyboard, 'terminal', 'opened from the terminal, the keyboard stayed there');
  await page.keyboard.press('Escape');
  await sleep(400);
  s = await state();
  assert.ok(s.column && s.open, 'Esc in the terminal beside the page does not roll the review up');
  await send('viewer-shortcut', 'toggle');
  s = await waitFor(async () => { const x = await state(); return x.keyboard === 'page' && x; }, 'the chord did not give the keyboard to the page');
  await send('viewer-shortcut', 'toggle');
  await waitFor(async () => (await state()).keyboard === 'terminal', 'the chord did not give the keyboard back to the terminal');
  console.log('PASS the chord moves the keyboard between the page and the terminal, and Esc in the terminal stays the CLI\'s');

  // --- the outline, over the page ---
  await page.locator('.web-column-outline').click();
  l = await waitFor(async () => { const x = await layout(); return x.over && x; }, 'the outline did not open over the page');
  assert.notEqual(l.toc, 'none');
  await shot('03-outline');
  await page.locator('.web-column-outline').click();
  await waitFor(async () => !(await layout()).over, 'the outline did not close');
  console.log('PASS the bar opens the outline over the page');

  // --- the bar counts what waits, steps through it, and sends it ---
  {
    s = await waitFor(async () => { const x = await state(); return x.count === '1 comment' && x; },
      'the bar does not count what waits in the page');
    assert.ok(s.send, 'with a Send for what is unsent');
    // The decision confirmed is a tick that goes with the next Send.
    await inReview('document.querySelector(".rv-decision-unconfirmed > .rv-decision-mark").click(); 1');
    s = await waitFor(async () => { const x = await state(); return x.count === '1 decision confirmed · 1 comment' && x; }, 'the bar did not follow the confirm');
    // The count's press: each in the page's order, round and round. A read of the
    // store meanwhile draws the last one's pulse again, so the next is one that is not that.
    const stepped = async (last) => {
      await inReview('document.querySelectorAll(".rv-pulse").forEach((el) => el.classList.remove("rv-pulse")); 1');
      await page.locator('.vb-content .md-full-view-count').click();
      return waitFor(async () => {
        const at = await inReview(`(() => {
          const el = document.querySelector('.rv-pulse');
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { what: el.dataset.rvTid || el.textContent.trim().slice(0, 40), seen: r.bottom > 0 && r.top < innerHeight };
        })()`);
        return at && at.what !== last && at;
      }, `the count's press showed nothing after ${last}`);
    };
    const order = [];
    for (let i = 0; i < 4; i += 1) {
      const at = await stepped(order[order.length - 1]);
      assert.ok(at.seen, `what it goes to is in sight (${at.what})`);
      order.push(at.what);
    }
    const confirmed = await inReview(`document.querySelector('.rv-thread[data-rv-tid="${order[1]}"]').closest('section, .rv-decision, body').textContent.includes('Decision: a burst of two')`);
    assert.ok(confirmed && order[1] !== 'on-new', `the second is the decision confirmed (${order})`);
    assert.deepEqual(order, ['on-new', order[1], 'on-new', order[1]], 'the count steps through what waits, in the page\'s order');
    await shot('03b-count');
    // A comment on the terminal's scrollback, beside the page.
    // (The Esc pressed in the shell above is still its line editor's prefix
    // for the next key: Ctrl+C first, for a clean line.)
    await page.evaluate(() => window.pty.write('\x03'));
    await sleep(400);
    await page.evaluate((line) => window.pty.write(line), `'${process.execPath}' '${keeper}'\r`);
    await waitFor(() => page.evaluate(() => [...document.querySelectorAll('.at-terminal-side.right .xterm-rows > div')].some((r) => r.textContent.trim() === 'keeping')),
      'the program that keeps what the terminal is sent did not start');
    await sleep(1800); // settled: nothing has come for longer than output counts as arriving
    await commentOnScrollback(3, 'why this line');
    s = await waitFor(async () => { const x = await state(); return x.count === '1 decision confirmed · 1 comment · 1 on the terminal' && x; }, 'the bar does not count the comment on the terminal');
    await shot('03c-terminal-comment');
    // One Send: the terminal's comment, then the review's pointer.
    await page.locator('.vb-content .md-full-view-send').click();
    const text = await waitFor(() => { const t = sent(); return /main\.md/.test(t) && t; }, 'the Send wrote nothing to the terminal');
    const said = text.indexOf('why this line');
    const pointer = text.indexOf(`review://${pkg}`);
    assert.ok(said >= 0 && pointer > said && /output/.test(text.slice(0, said)), `the terminal's comment with its passage, before the review's pointer: ${JSON.stringify(text)}`);
    assert.equal(text.split('why this line').length, 2, 'said once');
    s = await waitFor(async () => { const x = await state(); return x.bubble === null && x.count === '' && x; }, 'the bar and the terminal did not follow the Send');
    assert.ok(!s.send, 'nothing is left to send');
    assert.ok(await inReview('document.querySelector(\'.rv-thread[data-rv-tid="on-new"]\').classList.contains("rv-waiting")'),
      'the page\'s thread is sent, and waits on the agent');
    console.log('PASS the bar counts what waits, steps through it, and one Send takes the page\'s and the terminal\'s');
  }

  // --- a Send in the page takes the comments waiting on the terminal ---
  {
    const before = sent().length;
    await commentOnScrollback(6, 'second note');
    // A press on the page sets it aside, as a press on a document does.
    s = await state();
    await page.mouse.click(s.page.left + 300, s.page.top + 300);
    s = await waitFor(async () => { const x = await state(); return x.bubble === null && x.count === '1 on the terminal' && x; },
      'a press on the page did not set the comment aside on the terminal');
    assert.equal(s.keyboard, 'page', 'and the keyboard is the page\'s');
    // A comment on a line of the page, sent from its own composer.
    await inReview(`(() => {
      document.querySelector('td.ln[data-side="new"][data-line="13"]').click();
      const ta = document.querySelector('.rv-compose-row textarea');
      ta.value = 'Is the audit needed?';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      [...document.querySelectorAll('.rv-compose-row button')].find((b) => /^Send/.test(b.textContent)).click();
      return 1;
    })()`);
    const text = await waitFor(() => { const t = sent().slice(before); return t.includes(`review://${pkg}`) && t; }, 'the page\'s Send wrote nothing to the terminal');
    assert.ok(text.includes('second note') && text.indexOf('second note') < text.indexOf(`review://${pkg}`),
      `the terminal's comment before the review's pointer: ${JSON.stringify(text)}`);
    s = await waitFor(async () => { const x = await state(); return x.count === '' && x; }, 'the comment is still waiting on the terminal');
    console.log('PASS a Send in the page takes the comments waiting on the terminal');
  }

  // --- Enter in the terminal's composer takes what waits in the page ---
  {
    const before = sent().length;
    // A comment on the page set aside by a press elsewhere: in the store, not sent.
    await inReview(`(() => {
      document.querySelector('td.ln[data-side="new"][data-line="14"]').click();
      const ta = document.querySelector('.rv-compose-row textarea');
      ta.value = 'Always true?';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('.page-head h1').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      return 1;
    })()`);
    s = await waitFor(async () => { const x = await state(); return x.count === '1 comment' && x; }, 'the comment set aside in the page is not counted');
    await commentOnScrollback(9, 'third note');
    assert.equal(await page.evaluate(() => {
      const b = [...document.querySelectorAll('.terminal-comment-bubble button')].find((x) => /^Send/.test(x.textContent));
      return b ? b.textContent : '';
    }), 'Send all (2)', 'the composer\'s Send says it takes the page\'s too');
    await page.keyboard.press('Enter');
    const text = await waitFor(() => { const t = sent().slice(before); return t.includes(`review://${pkg}`) && t; }, 'Enter in the terminal\'s composer wrote nothing to the terminal');
    assert.ok(text.includes('third note') && text.indexOf('third note') < text.indexOf(`review://${pkg}`),
      `the terminal's comment before the review's pointer: ${JSON.stringify(text)}`);
    s = await waitFor(async () => { const x = await state(); return x.bubble === null && x.count === '' && x; }, 'the page\'s comment was not sent with it');
    console.log('PASS Enter in the terminal\'s composer takes what waits in the page');
  }

  // --- the bar's Send takes an open edit of the commit message ---
  {
    const before = sent().length;
    await commentOnScrollback(12, 'fourth note');
    s = await state();
    await page.mouse.click(s.page.left + 300, s.page.top + 300);
    await waitFor(async () => (await state()).count === '1 on the terminal', 'the comment is not waiting on the terminal');
    const editing = await inReview(`(() => {
      const subject = document.querySelector('.commit-subject');
      const node = document.createTreeWalker(subject, 4).nextNode();
      const range = document.createRange();
      range.setStart(node, node.data.length - 1);
      range.setEnd(node, node.data.length);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      subject.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
      return !!document.querySelector('.rv-edit-compose') && !!subject.querySelector('del.md-pending-del');
    })()`);
    assert.ok(editing, 'an edit of the commit message is open, a letter struck');
    await page.locator('.vb-content .md-full-view-send').click();
    const text = await waitFor(() => { const t = sent().slice(before); return t.includes(`review://${pkg}`) && t; }, 'the bar\'s Send wrote nothing to the terminal');
    assert.ok(text.includes('fourth note') && text.indexOf('fourth note') < text.indexOf(`review://${pkg}`), `with the terminal's comment: ${JSON.stringify(text)}`);
    const edit = await waitFor(() => {
      const store = JSON.parse(fs.readFileSync(path.join(dir, 'main-comments.json'), 'utf8'));
      const t = store.threads.find((x) => x.anchor && x.anchor.path === '(commit message)');
      return t && Number.isFinite(t.messages[0].turn) && t.messages[0].turn > 0 && t;
    }, 'the edit was not stored and sent');
    assert.ok(/^\[Edit\]/.test(edit.messages[0].body) && /<del>/.test(edit.messages[0].body), `as an edit, its strike in it: ${edit.messages[0].body}`);
    assert.ok(!(await inReview('!!document.querySelector(".rv-edit-compose")')), 'and the editor is closed');
    await waitFor(async () => (await state()).count === '', 'the bar did not follow the Send');
    console.log('PASS the bar\'s Send takes an open edit of the commit message, with the terminal\'s comment');
  }

  // --- to the band's page and back: the same page, not loaded again ---
  const inColumn = await resizes();
  const placeOf = (selector) => page.evaluate((selector) => {
    const button = document.querySelector(selector);
    const bar = button.closest('.vb-bar, .md-full-view-bar');
    const r = button.getBoundingClientRect();
    const shown = [...bar.querySelectorAll('button')].filter((b) => !b.hidden && b.getClientRects().length);
    const last = shown[shown.length - 1];
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), last: last.getAttribute('aria-label') || last.textContent };
  }, selector);
  const toPages = await placeOf('.vb-content .md-full-view-pages');
  await page.locator('.vb-content .md-full-view-pages').click();
  s = await waitFor(async () => { const x = await state(); return !x.column && !x.surface && x.open && x; }, 'the button did not go back to the band\'s page');
  l = await waitFor(async () => { const x = await layout(); return x.width > 900 && x; }, 'the page was not given the window\'s width');
  // The view to go to is the last button of either bar, in one place: the
  // band's at full has no button out (a click on the bar rolls it up).
  const toColumns = await placeOf('.vb-bar .web-three-columns');
  assert.equal(toPages.last, 'Two columns', 'the columns\' bar ends with the way to the pages');
  assert.equal(toColumns.last, 'Three columns', 'the band\'s bar at full ends with the way to the columns: no button out');
  assert.ok(Math.abs(toColumns.x - toPages.x) <= 1 && Math.abs(toColumns.y - toPages.y) <= 1 && Math.abs(toColumns.w - toPages.w) <= 1,
    `and the one is where the other was (${JSON.stringify([toPages, toColumns])})`);
  assert.equal(l.mark, 7, 'the page is the one that was there: it was not loaded again');
  assert.ok(lineOf(l, 'del old 3').top === lineOf(l, 'add new 3').top, 'side by side again');
  assert.ok(lineOf(l, 'thread on-new').top >= lineOf(l, 'add new 5').bottom - 1, 'a thread still under its line');
  // Under a band at its full height the terminal is out of sight and keeps
  // the columns' width; in sight it is given its own back, once.
  await sleep(600);
  assert.ok((await resizes()).length <= inColumn.length + 1, 'the terminal changed size once at most on the way back');
  await page.locator('.vb-bar .web-three-columns').click();
  s = await waitFor(async () => { const x = await state(); return x.column && x.docked && x; }, 'the band\'s button did not open the three columns');
  assert.equal(s.keyboard, 'page', 'asked for from the page\'s band, the keyboard is the page\'s');
  await sleep(400);
  const again = await resizes();
  assert.equal(again[again.length - 1], inColumn[inColumn.length - 1], 'and the terminal is the size it was in the columns');
  l = await waitFor(async () => { const x = await layout(); return x.width <= 900 && x; }, 'the page was not given the column\'s width again');
  assert.equal(l.mark, 7);
  console.log('PASS the band\'s page and the three columns are one page, never loaded again');

  // --- Esc, in each state: what is open goes first, then the view, as beside a document ---
  {
    const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
    const now = async () => {
      const x = await state();
      const host = await page.evaluate(() => ({
        search: (() => { const b = document.getElementById('search-bar'); return !!b && b.style.display !== 'none' && b.getClientRects().length > 0; })(),
        find: (() => { const f = document.querySelector('.web-find'); return !!f && f.style.display !== 'none'; })(),
        selector: !!document.querySelector('.at-vsel-overlay'),
      }));
      const guest = await inReview('({ over: document.body.classList.contains("nav-over"), sel: String(getSelection()), composer: !!document.querySelector(".rv-compose-row, .rv-quote-compose") })');
      return { ...x, ...host, ...guest };
    };
    const keyboardTo = async (where) => {
      for (let i = 0; i < 3 && (await state()).keyboard !== where; i += 1) { await send('viewer-shortcut', 'toggle'); await sleep(350); }
      assert.equal((await state()).keyboard, where, `the chord puts the keyboard in the ${where}`);
    };
    // Esc, and what is left: still in the three columns unless `gone`.
    const esc = async (what, check, { gone = false } = {}) => {
      await page.keyboard.press('Escape');
      const x = await waitFor(async () => { const y = await now(); return check(y) && y; }, `Esc ${what}`);
      if (!gone) assert.ok(x.column && !x.hidden, `Esc ${what}, and the three columns stay`);
      return x;
    };
    // The outline over the page: its button leaves the keyboard in the page.
    // (The page has laid itself out for the column's width first: until then
    // its outline is the side-by-side page's, beside it.)
    await waitFor(() => inReview('typeof NARROW !== "undefined" && NARROW.matches'), 'the page is not laid out for the column');
    await keyboardTo('page');
    await page.locator('.web-column-outline').click();
    let x = await waitFor(async () => { const y = await now(); return y.over && y; }, 'the outline did not open');
    await waitFor(async () => (await state()).keyboard === 'page', 'a press on the bar did not leave the keyboard in the page', 3000);
    await shot('05-esc-outline-open');
    await esc('closes the outline over the page', (y) => !y.over && y.keyboard === 'page');
    await shot('05b-esc-outline-closed');
    // A selection in the page, with its button to comment.
    await inReview(`(() => { const p = document.querySelector('.md-render p'); const r = document.createRange(); r.selectNodeContents(p); getSelection().removeAllRanges(); getSelection().addRange(r); return 1; })()`);
    await waitFor(async () => (await now()).sel.length > 0, 'nothing selected');
    await esc('lets go of a selection in the page', (y) => y.sel === '');
    // A comment being written on a line of the page.
    await inReview(`(() => { document.querySelector('td.ln[data-side="new"][data-line="7"]').click(); return 1; })()`);
    await waitFor(async () => (await now()).composer, 'no composer in the page');
    await esc('closes the comment being written in the page', (y) => !y.composer && y.keyboard === 'page');
    // Find in the page, asked for from the page: Esc in its field.
    await page.keyboard.press(`${MOD}+f`);
    await waitFor(async () => (await now()).find, 'Cmd+F in the page did not open its find bar');
    await esc('closes the page\'s find bar', (y) => !y.find && y.keyboard === 'page');
    // Find in the page left open, and Esc in the terminal: the find bar
    // closes first, and the keyboard stays in the terminal.
    await page.keyboard.press(`${MOD}+f`);
    await waitFor(async () => (await now()).find, 'the find bar did not open again');
    await keyboardTo('terminal');
    await esc('in the terminal closes the page\'s find bar first', (y) => !y.find && y.keyboard === 'terminal');
    // The terminal's search, asked for from the terminal beside the page.
    await page.keyboard.press(`${MOD}+f`);
    x = await waitFor(async () => { const y = await now(); return (y.search || y.find) && y; }, 'Cmd+F in the terminal opened nothing');
    assert.ok(x.search && !x.find, 'Cmd+F in the terminal beside the page searches the terminal');
    await esc('closes the terminal\'s search', (y) => !y.search && y.keyboard === 'terminal');
    // A comment being written on the terminal.
    await commentOnScrollback(15, 'not this one');
    await esc('closes the comment being written on the terminal', (y) => y.bubble === null && y.keyboard === 'terminal');
    // The viewer selector, over the view.
    await keyboardTo('page');
    await send('viewer-shortcut', 'selector');
    await waitFor(async () => (await now()).selector, 'the viewer selector did not open');
    await esc('closes the viewer selector', (y) => !y.selector && y.keyboard === 'page');
    // Nothing open: the three columns leave for the terminal alone, and come back.
    await esc('with nothing open in the page leaves for the terminal', (y) => y.hidden && !y.column && y.keyboard === 'terminal', { gone: true });
    await shot('05c-esc-terminal-alone');
    await send('viewer-shortcut', 'toggle');
    await waitFor(async () => (await state()).column, 'the chord did not bring the three columns back');
    // The band's page: Esc in it rolls the band up, as on a document's pages.
    await page.locator('.vb-content .md-full-view-pages').click();
    await waitFor(async () => { const y = await state(); return !y.column && y.open && y.keyboard === 'page'; }, 'not on the band\'s page');
    await esc('in the band\'s page rolls the band up', (y) => y.hidden && y.keyboard === 'terminal', { gone: true });
    // Rolled up from its page, the band comes back in the three columns.
    await send('viewer-shortcut', 'toggle');
    await waitFor(async () => (await state()).column, 'the band did not come back in the three columns');
    console.log('PASS Esc closes what is open first, in the page and on the terminal, then the view, as beside a document');
  }

  // --- out to the terminal alone, by the bar of the page and by the columns', and back in them ---
  await pressViewBar(page, { modifier: true });
  await waitFor(async () => { const x = await state(); return !x.column && x.open && x.keyboard === 'page'; }, 'the bar with the modifier did not give the page the window and the keyboard');
  await page.locator('.vb-shell.vb-web .vb-bar').click({ position: { x: 640, y: 10 }, delay: 90 }); // once it has slid into place
  await waitFor(async () => { const x = await state(); return x.hidden && x.keyboard === 'terminal'; }, 'a press on the page\'s bar did not leave the terminal alone, with the keyboard');
  await send('viewer-shortcut', 'toggle');
  await waitFor(async () => (await state()).open, 'the page did not come back');
  if (!(await state()).column) await page.locator('.vb-shell.vb-web .web-three-columns').click();
  await waitFor(async () => (await state()).column, 'the three columns did not come back');
  if ((await state()).keyboard !== 'page') await send('viewer-shortcut', 'toggle');
  await waitFor(async () => (await state()).keyboard === 'page', 'the page did not get the keyboard back');
  await sleep(600);
  await pressViewBar(page);
  s = await waitFor(async () => { const x = await state(); return x.hidden && !x.column && !x.surface && x.keyboard === 'terminal' && x; }, 'a press on the columns\' bar did not leave the terminal alone, with the keyboard');
  await send('viewer-shortcut', 'toggle');
  s = await waitFor(async () => { const x = await state(); return x.column && x.open && x.docked && x; }, 'the review did not come back in the three columns');
  assert.equal((await layout()).mark, 7);
  await shot('04-back-in-columns');
  console.log('PASS left for the terminal alone, the review comes back in the three columns');
  await sleep(450); // a press on a bar swallows the clicks that follow it for a beat

  // --- a double click beside a block: the three columns, with it in their middle ---
  {
    // Where a block is level with the page's ground, beside its card: the
    // point, and whether the ground is what is there.
    const beside = (selector, side) => inReview(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const r = el.getBoundingClientRect();
      const card = el.closest('.card').getBoundingClientRect();
      const x = ${JSON.stringify(side)} === 'left' ? card.left / 2 : (card.right + document.documentElement.clientWidth) / 2;
      const y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { x, y, ground: !!hit && (hit === document.body || hit.tagName === 'MAIN'),
        hit: hit ? hit.tagName + '.' + hit.className : '', width: innerWidth, card: Math.round(card.left), top: Math.round(r.top) };
    })()`);
    // How far the block's middle is from the middle of what the page shows:
    // over a scrollbar along its bottom, if it has one, and under the
    // page's own scroll padding at its top.
    const offCentre = (selector) => inReview(`(() => {
      const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      const pad = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
      return Math.round(r.top + r.height / 2 - (pad + (document.documentElement.clientHeight - pad) / 2));
    })()`);
    await page.locator('.vb-content .md-full-view-pages').click();
    await waitFor(async () => { const y = await state(); return !y.column && y.open; }, 'not on the band\'s page');
    await waitFor(async () => (await layout()).width > 900, 'the page did not get the band\'s width back');
    // The page has settled into it: the reader's place is kept for a moment
    // after a change of width (web-viewer.js, KEEP_PLACE).
    await sleep(1700);
    const LINE = 'td.code[data-side="new"][data-line="9"]';
    // The line low on the page, away from its middle.
    await inReview(`(() => {
      const r = document.querySelector(${JSON.stringify(LINE)}).getBoundingClientRect();
      scrollBy(0, r.top - innerHeight * 0.8);
      return 1;
    })()`);
    assert.ok(Math.abs(await offCentre(LINE)) > 40, 'the line is away from the middle to begin with');
    let at = await beside(LINE, 'right');
    assert.ok(at.ground, `beside the line, right of its card, is the page's ground (${JSON.stringify(at)})`);
    s = await state();
    // The pointer comes onto the page before it presses, as a hand's does:
    // here a press as the pointer arrives from the window does not reach it.
    await page.mouse.move(s.page.left + at.x - 40, s.page.top + at.y);
    await sleep(150);
    await page.mouse.move(s.page.left + at.x, s.page.top + at.y);
    await sleep(150);
    await page.mouse.dblclick(s.page.left + at.x, s.page.top + at.y);
    s = await waitFor(async () => { const x = await state(); return x.column && x.docked && x; }, 'a double click beside a block did not open the three columns');
    // The page is centred as soon as the columns are up, and again as it
    // takes their width: until then a block can read as centred on the
    // wide page.
    await waitFor(async () => (await layout()).width < 900, 'the page did not take the column\'s width');
    await waitFor(async () => Math.abs(await offCentre(LINE)) <= 2, `the block is not in the middle of the column (${await offCentre(LINE)})`, 5000);
    assert.equal(await inReview('String(getSelection())'), '', 'nothing is selected by it');
    await shot('06-double-click-beside');
    // In the columns: another block comes to the middle.
    const OTHER = 'td.code[data-side="old"][data-line="3"]';
    at = await beside(OTHER, 'left');
    assert.ok(at.ground, `in the column, left of the card, is the page's ground (${JSON.stringify(at)})`);
    assert.ok(Math.abs(await offCentre(OTHER)) > 40, 'the other block is away from the middle to begin with');
    s = await state();
    await page.mouse.dblclick(s.page.left + at.x, s.page.top + at.y);
    await waitFor(async () => Math.abs(await offCentre(OTHER)) <= 2, `in the columns the block did not come to the middle (${await offCentre(OTHER)})`, 5000);
    assert.ok((await state()).column, 'and the columns stay');
    console.log('PASS a double click beside a block opens the three columns with it in their middle, and in them brings it there');

    // Inside a card, off its words: the cards fill the page's width, so
    // most of what is beside the text is theirs. A point past the end of a
    // block's last line, in its card: where it is, and that it is the
    // card's and off the words.
    const pastEnd = (selector, by) => inReview(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const range = document.createRange();
      range.selectNodeContents(el);
      const rects = [...range.getClientRects()].filter((r) => r.width);
      const last = rects[rects.length - 1];
      const x = last.right + ${by}, y = last.top + last.height / 2;
      const hit = document.elementFromPoint(x, y);
      const caret = document.caretRangeFromPoint(x, y);
      let onWords = false;
      if (caret && caret.startContainer.nodeType === 3) {
        const n = caret.startContainer;
        for (const at of [caret.startOffset - 1, caret.startOffset]) {
          if (at < 0 || at >= n.length) continue;
          const r = document.createRange(); r.setStart(n, at); r.setEnd(n, at + 1);
          for (const b of r.getClientRects()) if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) onWords = true;
        }
      }
      return { x, y, inCard: !!hit && !!hit.closest('.card') && hit.closest('.card').contains(el), onWords, hit: hit ? hit.tagName + '.' + hit.className : '' };
    })()`);
    const dblclickIn = async (at) => {
      const v = await state();
      await page.mouse.move(v.page.left + at.x - 30, v.page.top + at.y);
      await sleep(150);
      await page.mouse.move(v.page.left + at.x, v.page.top + at.y);
      await sleep(150);
      await page.mouse.dblclick(v.page.left + at.x, v.page.top + at.y);
    };
    await inReview(`(() => {
      const p = [...document.querySelectorAll('main .md-render p')].find((el) => el.textContent.trim() === 'The limit is counted per session now.');
      p.dataset.e2e = 'short';
      return 1;
    })()`);
    const SHORT = 'p[data-e2e="short"]';
    // In the columns, past the end of a short paragraph: it comes to the
    // middle, and nothing is selected. It is put high on the page: it is
    // near the start, and with the page at its top can lie in the middle.
    await inReview(`(() => { const r = document.querySelector('${SHORT}').getBoundingClientRect(); scrollBy(0, r.top - innerHeight * 0.15); return 1; })()`);
    await sleep(300);
    assert.ok(Math.abs(await offCentre(SHORT)) > 40, 'the paragraph is away from the middle to begin with');
    at = await pastEnd(SHORT, 60);
    assert.ok(at.inCard && !at.onWords, `past the paragraph's end is its card's, and off its words (${JSON.stringify(at)})`);
    await dblclickIn(at);
    await waitFor(async () => Math.abs(await offCentre(SHORT)) <= 2, `past a paragraph's end, it did not come to the middle (${await offCentre(SHORT)})`, 5000);
    assert.equal(await inReview('String(getSelection())'), '', 'nothing is selected by it');
    // On its words, a double click is the word's: selected to comment on,
    // as on a document, and the page where it was.
    let scrolled;
    await waitFor(async () => { // the glide to the middle has ended
      const now = await inReview('scrollY');
      const still = now === scrolled;
      scrolled = now;
      await sleep(100);
      return still;
    }, 'the page did not come to rest');
    const word = await inReview(`(() => {
      const el = document.querySelector('${SHORT}');
      const range = document.createRange();
      range.selectNodeContents(el);
      const r = range.getClientRects()[0];
      return { x: r.left + 30, y: r.top + r.height / 2 };
    })()`);
    await dblclickIn(word);
    const picked = await waitFor(async () => { const w = await inReview('String(getSelection())'); return /^\w+$/.test(w) && w; }, 'a double click on the words did not select a word');
    assert.ok('The limit is counted per session now.'.split(' ').includes(picked), `the word is the paragraph's (${picked})`);
    assert.ok(Math.abs((await inReview('scrollY')) - scrolled) <= 1, 'and the page stays where it was');
    await inReview('(getSelection().removeAllRanges(), 1)');
    console.log('PASS in the columns, past a paragraph\'s end in its card, the paragraph comes to the middle; on its words a word is selected');

    // From the two pages, past the end of a short line of code, in its card:
    // the three columns, with the line in their middle.
    await page.locator('.vb-content .md-full-view-pages').click();
    await waitFor(async () => { const y = await state(); return !y.column && y.open; }, 'not back on the band\'s page');
    await waitFor(async () => (await layout()).width > 900, 'the page did not get the band\'s width back');
    await sleep(1700);
    const PASS = 'td.code[data-side="new"][data-line="10"]';
    await inReview(`(() => { const r = document.querySelector(${JSON.stringify(PASS)}).getBoundingClientRect(); scrollBy(0, r.top - innerHeight * 0.85); return 1; })()`);
    await sleep(300);
    assert.ok(Math.abs(await offCentre(PASS)) > 40, 'the line is away from the middle to begin with');
    at = await pastEnd(PASS, 80);
    assert.ok(at.inCard && !at.onWords, `past the line's end is its card's, and off its words (${JSON.stringify(at)})`);
    await dblclickIn(at);
    await waitFor(async () => { const x = await state(); return x.column && x.docked && x; }, 'a double click past a line\'s end, in its card, did not open the three columns');
    await waitFor(async () => (await layout()).width < 900, 'the page did not take the column\'s width');
    await waitFor(async () => Math.abs(await offCentre(PASS)) <= 2, `the line is not in the middle of the column (${await offCentre(PASS)})`, 5000);
    assert.equal(await inReview('String(getSelection())'), '', 'nothing is selected by it');
    await shot('07-double-click-in-card');
    console.log('PASS from the two pages, past a line\'s end in its card, the three columns open with the line in their middle');

    // In code, a line's indentation is blank too; a space between its words
    // is text. The middle of the `k`th character of a line, and what is
    // there.
    const charPoint = (selector, k) => inReview(`(() => {
      const cell = document.querySelector(${JSON.stringify(selector)});
      const walk = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      let left = ${k};
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        if (left < n.length) {
          const range = document.createRange();
          range.setStart(n, left); range.setEnd(n, left + 1);
          const r = range.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, char: n.data[left] };
        }
        left -= n.length;
      }
      return null;
    })()`);
    const RETURN = 'td.code[data-side="new"][data-line="6"]'; // "    return per_session * window"
    assert.ok(Math.abs(await offCentre(RETURN)) > 40, 'the indented line is away from the middle to begin with');
    at = await charPoint(RETURN, 2);
    assert.equal(at.char, ' ', 'the point is in the line\'s indentation');
    await dblclickIn(at);
    await waitFor(async () => Math.abs(await offCentre(RETURN)) <= 2, `a double click on a line's indentation did not bring it to the middle (${await offCentre(RETURN)})`, 5000);
    assert.equal(await inReview('String(getSelection())'), '', 'nothing is selected by it');
    // The scroll that brought the line to the middle has come to rest.
    await waitFor(async () => { const y = await inReview('scrollY'); await sleep(250); return y === await inReview('scrollY'); },
      'the page did not come to rest', 5000);
    const RESET = 'td.code[data-side="new"][data-line="9"]'; // "def reset(tenant):"
    const away = await offCentre(RESET);
    assert.ok(Math.abs(away) > 40, 'the other line is away from the middle to begin with');
    at = await charPoint(RESET, 3);
    assert.equal(at.char, ' ', 'the point is on the space between "def" and "reset"');
    const still = await inReview('scrollY');
    await dblclickIn(at);
    await sleep(800);
    assert.equal(await inReview('scrollY'), still, 'a double click on a space between words leaves the page where it is');
    assert.equal(await offCentre(RESET), away, 'and the line where it was');
    await inReview('(getSelection().removeAllRanges(), 1)');
    console.log('PASS in code, a double click on a line\'s indentation brings it to the middle; one on a space between words is the text\'s');
  }

  assert.deepEqual(errors, [], 'no page errors');
  console.log('PASS review-column');
} finally {
  await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
}
