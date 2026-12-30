// A drag selecting in the column's page that runs past its edge, onto a side
// of the terminal, and is let go of there, is the page's (md-editing-design.md,
// "Click, caret and highlight"; review-comments-design.md, "A review's clicks
// are a document's"). Beside a document and beside a review alike: the side
// stays at rest under it, the keyboard stays in the page, and the selection
// is what the next key comments on, as when it is let go of in the page. A
// review's page is another process, which does not hear a release outside
// it: the window tells it (web-viewer.js, 'rv-released'). A selection a key
// comments on wears the comment yellow in both; code in a review keeps the
// browser's.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchElectron } from './electron.mjs';

const require = createRequire(import.meta.url);
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHOTS = process.env.AT_SHOTS || '';
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-dragedge-')));
const repo = path.join(tmp, 'r');
fs.mkdirSync(repo);
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'e2e');
git('config', 'user.email', 'e2e@example.invalid');
fs.writeFileSync(path.join(repo, 'limits.py'), 'def limit():\n    return 10\n');
fs.writeFileSync(path.join(repo, 'notes.md'), [
  '# Notes',
  '',
  'The limit is counted per session now. It was per request before, and the window was twice as long as it is now, which the change halves.',
  '',
  'A second paragraph keeps the page from being too short to read.',
  '',
].join('\n'));
git('add', '.');
git('commit', '-qm', 'Base');
const base = git('rev-parse', 'HEAD');
fs.writeFileSync(path.join(repo, 'limits.py'), 'def limit():\n    return 12\n');
git('commit', '-qam', 'Count the limit per session\n\nThe limit is counted per session now. A burst of two is let through first.');
const dir = path.join(repo, '.git', 'review', 'main');
fs.mkdirSync(dir, { recursive: true });
const pkg = path.join(dir, 'main.md');
fs.writeFileSync(pkg, `---\nrange: ${base}..${git('rev-parse', 'HEAD')}\n---\n
## The limit

The limit is counted per session now. It was per request before, and the window was twice as long as it is now.

:::diff limits.py L1-2
`);
fs.writeFileSync(path.join(dir, 'main-comments.json'), JSON.stringify({ version: 1, turn: 1, threads: [] }));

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
const normalize = (text) => String(text).replace(/\s+/g, ' ').trim();
const YELLOW = 'rgb(255, 243, 191)';

const app = await launchElectron({
  executablePath: require('electron'),
  args: ['--no-sandbox', `--user-data-dir=${path.join(tmp, 'userdata')}`, APP_DIR],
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
  const send = (channel, ...args) => app.evaluate(({ BrowserWindow }, [channel, args]) => BrowserWindow.getAllWindows()[0].webContents.send(channel, ...args), [channel, args]);
  const shot = async (name) => {
    if (!SHOTS) return;
    fs.mkdirSync(SHOTS, { recursive: true });
    await sleep(900);
    const b64 = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(b64, 'base64'));
  };
  const inReview = (code) => app.evaluate(({ webContents }, code) => {
    const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview'
      && /[/\\]review[/\\]main[/\\]main\.html(?:$|[?#])/.test(w.getURL()));
    return guest ? guest.executeJavaScript(code) : null;
  }, code);
  // The sides, and where the keyboard is: the terminal's, or the review's
  // page's. The window's own active element tells: a test's window never has
  // the system's focus (unseen.cjs), so Electron names no focused page.
  const view = () => page.evaluate(() => {
    const active = document.activeElement;
    const sides = [...document.querySelectorAll('.at-terminal-side')];
    return {
      awake: sides.some((el) => el.classList.contains('awake') || el.classList.contains('pointed')),
      sides: sides.length,
      terminalKeys: !!(active && active.closest && active.closest('.xterm')),
      reviewKeys: !!(active && active.matches && active.matches('.vb-shell.vb-web webview')),
      mdHint: (document.querySelector('.md-full-view-bar .md-bar-hint.on, .md-viewer-scroll .md-bar-hint.on') || {}).textContent || '',
      columnHint: (document.querySelector('.web-column-view .md-bar-hint.on') || {}).textContent || '',
    };
  });
  // A drag with the primary button from (ax, ay) to (bx, by), let go of there.
  const drag = async (a, b) => {
    await page.mouse.move(a.x - 20, a.y);
    await sleep(100);
    await page.mouse.move(a.x, a.y);
    await sleep(100);
    await page.mouse.down();
    await sleep(60);
    for (let i = 1; i <= 12; i += 1) {
      await page.mouse.move(a.x + (b.x - a.x) * i / 12, a.y + (b.y - a.y) * i / 12);
      await sleep(40);
    }
    await sleep(400); // over the side long enough to wake it, were it pointed at
    await page.mouse.up();
    await sleep(900);
  };
  const sideAt = (which, y) => page.evaluate(([which, y]) => {
    const r = document.querySelector(`.at-terminal-side.${which}`).getBoundingClientRect();
    return { x: which === 'right' ? r.left + 80 : r.right - 80, y };
  }, [which, y]);
  // The start or the end of a word, in the window's coordinates.
  const MD_WORD = (word, end = false) => page.evaluate(([word, end]) => {
    for (const p of document.querySelectorAll('.md-viewer-body p')) {
      const n = p.firstChild;
      const i = n && n.data ? n.data.indexOf(word) : -1;
      if (i < 0) continue;
      const range = document.createRange();
      range.setStart(n, end ? i + word.length - 1 : i);
      range.setEnd(n, end ? i + word.length : i + 1);
      const r = range.getBoundingClientRect();
      if (!r.width || !p.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) continue;
      return { x: end ? r.right - 1 : r.left + 1, y: r.top + r.height / 2 };
    }
    return null;
  }, [word, end]);
  const RV_WORD = async (word, end = false) => {
    const at = await inReview(`(() => {
      const p = document.querySelector('.prose-region .md-render p');
      const n = p.firstChild;
      const i = n.data.indexOf(${JSON.stringify(word)});
      const range = document.createRange();
      range.setStart(n, ${end} ? i + ${word.length} - 1 : i);
      range.setEnd(n, ${end} ? i + ${word.length} : i + 1);
      const r = range.getBoundingClientRect();
      return { x: ${end} ? r.right - 1 : r.left + 1, y: r.top + r.height / 2 };
    })()`);
    const v = await page.evaluate(() => {
      const r = document.querySelector('.vb-shell.vb-web webview').getBoundingClientRect();
      return { left: r.left, top: r.top };
    });
    return { x: v.left + at.x, y: v.top + at.y };
  };
  const atRest = (v, what) => {
    assert.equal(v.sides, 2, `${what}: the terminal is beside the column`);
    assert.equal(v.awake, false, `${what}: the side stays at rest under a drag from the page`);
    assert.equal(v.terminalKeys, false, `${what}: and the keyboard is not the terminal's`);
  };

  // --- beside a document ---
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type(`echo ${path.join(repo, 'notes.md')}`);
  await page.keyboard.press('Enter');
  await sleep(700);
  await send('open-recent-viewer-url');
  await page.waitForSelector('.vb-shell.vb-md.open', { timeout: 30_000 });
  await sleep(1500);
  const margin = await page.evaluate(() => {
    const p = [...document.querySelectorAll('.md-viewer-body p')].find((el) => {
      const r = el.getBoundingClientRect();
      return r.width && el.contains(document.elementFromPoint(r.left + 5, r.top + 5));
    });
    const r = p.getBoundingClientRect();
    return { x: r.left - 14, y: r.top + 10 };
  });
  await page.mouse.dblclick(margin.x, margin.y);
  await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'));
  await sleep(1800);
  const mdSelected = () => page.evaluate(() => {
    const h = CSS.highlights.get('md-comment-selection');
    return [String(getSelection()), h ? [...h].map(String).join('') : ''].find(Boolean) || '';
  });

  let from = await MD_WORD('counted');
  await drag(from, await sideAt('right', from.y));
  let v = await view();
  atRest(v, 'a document, let go of over the Terminal side');
  assert.ok(v.mdHint, `the selection is what the next key is for (${JSON.stringify(v.mdHint)})`);
  assert.match(normalize(await mdSelected()), /^counted per session now\. It was per request/, 'the selection runs from the word to the line\'s end');
  await shot('01-md-past-right');
  from = await MD_WORD('before', true);
  await drag(from, await sideAt('left', from.y));
  v = await view();
  atRest(v, 'a document, let go of over the Scrollback side');
  assert.ok(v.mdHint, 'the selection is what the next key is for');
  await page.keyboard.press('w');
  const mdComment = await waitFor(() => page.evaluate(() => {
    const t = document.querySelector('.md-comment-card textarea');
    return t && t.value;
  }), 'a key after the drag did not open a comment on the document');
  assert.equal(mdComment, 'w', 'the comment opens with the key typed');
  console.log('PASS beside a document, a drag let go of over a side leaves the side at rest and the keyboard in the page, and a key comments on it');
  await page.keyboard.press('Escape');
  await sleep(400);
  await page.keyboard.press('Escape');
  await sleep(400);
  await page.keyboard.press('Escape');
  await sleep(800);

  // --- beside a review ---
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type(`echo review://${pkg}`);
  await page.keyboard.press('Enter');
  await sleep(700);
  await send('open-recent-viewer-url');
  await page.waitForSelector('.vb-shell.vb-web.open', { timeout: 30_000 });
  await waitFor(() => inReview('!!document.querySelector(".prose-region .md-render p")'), 'the review did not draw', 30_000);
  // A review opens in the three columns.
  await waitFor(() => page.evaluate(() => !!document.querySelector('.web-column-view:popover-open')), 'the three columns did not open');
  await sleep(1800);
  const rvSelection = () => inReview('String(getSelection())');
  // The paragraph from a word to the end of the line it is on, wherever the
  // column's width breaks it.
  const lineFrom = (word) => inReview(`(() => {
    const n = document.querySelector('.prose-region .md-render p').firstChild;
    const from = n.data.indexOf(${JSON.stringify(word)});
    const top = (k) => { const r = document.createRange(); r.setStart(n, k); r.setEnd(n, k + 1); return r.getBoundingClientRect().top; };
    let to = from;
    while (to < n.data.length && (/\\s/.test(n.data[to]) || Math.abs(top(to) - top(from)) < 4)) to += 1;
    return n.data.slice(from, to);
  })()`);

  from = await RV_WORD('counted');
  await drag(from, await sideAt('right', from.y));
  v = await view();
  atRest(v, 'a review, let go of over the Terminal side');
  assert.equal(v.reviewKeys, true, 'the keys go to the review\'s page');
  assert.equal(v.columnHint, 'type to comment', 'the bar says a key comments on the selection');
  const selected = normalize(await rvSelection());
  const line = normalize(await lineFrom('counted'));
  assert.match(line, /^counted per session now\. It was per request before, .*\w$/, `the line breaks inside the sentence (${line})`);
  assert.equal(selected, line, 'the selection runs to the line\'s last word, whole');
  assert.equal(await inReview('getComputedStyle(document.querySelector(".prose-region .md-render p"), "::selection").backgroundColor'), YELLOW,
    'the selection wears the comment yellow');
  assert.notEqual(await inReview('getComputedStyle(document.querySelector("td.code"), "::selection").backgroundColor'), YELLOW,
    'code keeps the browser\'s selection');
  await shot('02-review-past-right');
  // A key, as the keyboard gives it to the page's own process.
  await app.evaluate(async ({ webContents }) => {
    const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview' && /main\.html/.test(w.getURL()));
    for (const type of ['keyDown', 'keyUp']) {
      guest.sendInputEvent({ type, keyCode: 'w' });
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  });
  const rvComment = await waitFor(() => inReview(`(() => {
    const t = document.querySelector('.rv-quote-compose textarea');
    const h = CSS.highlights.get('cu-sel');
    return t && { value: t.value, quote: h ? [...h][0].toString() : '' };
  })()`), 'a key after the drag did not open a comment on the selection');
  assert.equal(rvComment.value, 'w', 'the comment opens with the key typed');
  assert.equal(normalize(rvComment.quote), selected, 'on the words selected');
  await shot('03-review-comment');
  await app.evaluate(async ({ webContents }) => {
    const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview' && /main\.html/.test(w.getURL()));
    for (const type of ['keyDown', 'keyUp']) guest.sendInputEvent({ type, keyCode: 'Escape' });
  });
  await waitFor(async () => !(await inReview('!!document.querySelector(".rv-quote-compose")')), 'Esc did not close the comment');
  from = await RV_WORD('before', true);
  await drag(from, await sideAt('left', from.y));
  v = await view();
  atRest(v, 'a review, let go of over the Scrollback side');
  assert.equal(v.reviewKeys, true, 'the keys go to the review\'s page');
  assert.equal(v.columnHint, 'type to comment', 'the bar says a key comments on the selection');
  assert.match(normalize(await rvSelection()), /^The limit is counted .* before$/, 'the selection runs back to the line\'s start');
  console.log('PASS beside a review, a drag let go of over a side leaves the side at rest and the keyboard in the page, the selection in the comment yellow, and a key comments on it');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('PASS column-drag-past-edge');
} finally {
  await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
}
