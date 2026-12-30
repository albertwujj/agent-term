// A review's clicks are a document's (md-editing-design.md, "Click, caret
// and highlight"; review-comments-design.md, "A review's clicks are a
// document's"). A click on a word arms its block for a comment, in the prose
// and the commit message, and on a line of code arms the line; a character
// typed then opens the comment. A double click selects the word, a triple
// click the sentence. A link in the prose is text: the plain click arms its
// block, ⌘-click follows it. What the next key does is said in the bar, the
// band's or the three columns', in a document's words; the page puts nothing
// over itself but the yellow.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchElectron } from './electron.mjs';
import { showPages } from './view-switch.mjs';

const require = createRequire(import.meta.url);
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHOTS = process.env.AT_SHOTS || '';
const FOLLOWS = process.platform === 'darwin' ? '⌘click follows' : 'ctrl+click follows';
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-rvclick-')));
const repo = path.join(tmp, 'r');
fs.mkdirSync(repo);
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'e2e');
git('config', 'user.email', 'e2e@example.invalid');
fs.writeFileSync(path.join(repo, 'limits.py'), [
  'def limit(tenant):',
  '    per_request = 10',
  '    window = 60',
  '    return per_request * window',
  '',
].join('\n'));
git('add', '.');
git('commit', '-qm', 'Base');
const base = git('rev-parse', 'HEAD');
fs.writeFileSync(path.join(repo, 'limits.py'), [
  'def limit(tenant):',
  '    per_session = 12',
  '    window = 30',
  '    return per_session * window',
  '',
].join('\n'));
git('commit', '-qam', [
  'Count the limit per session',
  '',
  'The limit is counted per session now. A burst of two is let through first.',
  '',
  'The window is half as long.',
].join('\n'));
const dir = path.join(repo, '.git', 'review', 'main');
fs.mkdirSync(dir, { recursive: true });
const pkg = path.join(dir, 'main.md');
fs.writeFileSync(pkg, `---\nrange: ${base}..${git('rev-parse', 'HEAD')}\n---\n
## The limit

The limit is counted per session now. It was per request before, which [the commit](#commit) says.

:::diff limits.py L1-4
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
    await sleep(1200);
    const b64 = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(b64, 'base64'));
  };
  const inReview = (code) => app.evaluate(({ webContents }, code) => {
    const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview'
      && /[/\\]review[/\\]main[/\\]main\.html(?:$|[?#])/.test(w.getURL()));
    return guest ? guest.executeJavaScript(code) : null;
  }, code);
  // The key guide, in the band's bar and in the three columns' bar: its
  // words while it is shown.
  const hints = () => page.evaluate(() => {
    const said = (el) => (el && el.classList.contains('on') ? el.textContent : '');
    return {
      band: said(document.querySelector('.vb-shell.vb-web .vb-bar .md-bar-hint')),
      column: said(document.querySelector('.web-column-view .md-bar-hint')),
      open: !!document.querySelector('.vb-shell.vb-web.open'),
    };
  });
  // The middle of the nth `word` in the first element matching `selector`
  // that has it, or of its character `at` (a space between two words).
  const wordIn = (selector, word, { nth = 0, at = null } = {}) => inReview(`(() => {
    for (const el of document.querySelectorAll(${JSON.stringify(selector)})) {
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let seen = 0;
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        let i = -1;
        while ((i = n.data.indexOf(${JSON.stringify(word)}, i + 1)) !== -1) {
          if (seen++ < ${nth}) continue;
          const range = document.createRange();
          const from = ${at === null ? 'i' : `i + ${at}`};
          range.setStart(n, from);
          range.setEnd(n, ${at === null ? `i + ${word.length}` : `from + 1`});
          const r = range.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left };
        }
      }
    }
    return null;
  })()`);
  // A press of the reader's mouse there, the pointer coming onto the page
  // first, as a hand's does (a press as it arrives from the window does not
  // reach the page).
  const press = async (at, { count = 1, modifier = null } = {}) => {
    assert.ok(at, 'the point to press is on the page');
    const v = await page.evaluate(() => {
      const r = document.querySelector('.vb-shell.vb-web webview').getBoundingClientRect();
      return { left: r.left, top: r.top };
    });
    const x = v.left + at.x;
    const y = v.top + at.y;
    await page.mouse.move(x - 30, y);
    await sleep(120);
    await page.mouse.move(x, y);
    await sleep(120);
    if (modifier) await page.keyboard.down(modifier);
    await page.mouse.click(x, y, { clickCount: count });
    if (modifier) await page.keyboard.up(modifier);
    await sleep(300);
  };
  // A key pressed in the page, as the keyboard delivers it to the page's
  // own process: keys typed at the window do not reach a <webview> here.
  // Down and up only: a key that opens a comment opens it seeded with
  // itself, and a char event after would type it again into the box.
  const tap = (keyCode) => app.evaluate(async ({ webContents }, keyCode) => {
    const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview'
      && /[/\\]review[/\\]main[/\\]main\.html(?:$|[?#])/.test(w.getURL()));
    guest.focus();
    for (const type of ['keyDown', 'keyUp']) {
      guest.sendInputEvent({ type, keyCode });
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  }, keyCode).then(() => sleep(250));
  const selection = () => inReview('String(getSelection())');
  const armed = () => inReview(`[...document.querySelectorAll('.rv-armed, .rv-edit-armed')].map((el) => el.tagName + (el.classList.contains('ln') ? '.ln' : el.classList.contains('code') ? '.code' : '') + ':' + el.textContent.trim().split(/\\s+/).slice(0, 4).join(' '))`);
  const hintIs = (want, where = 'band') => waitFor(async () => { const h = await hints(); return h[where] === want && h; },
    `the ${where} bar does not say "${want}"`, 5000);

  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type(`echo review://${pkg}`);
  await page.keyboard.press('Enter');
  await sleep(700);
  await send('open-recent-viewer-url');
  await page.waitForSelector('.vb-shell.vb-web.open', { timeout: 30_000 });
  // A review opens in the three columns; the band's page comes first here,
  // and the columns at the end, by its button.
  await showPages(app, page);
  await waitFor(() => inReview('!!document.querySelector(\'section[data-path="limits.py"] .d-split\') && !!document.querySelector(".md-render p")'),
    'the review did not draw', 30_000);
  await sleep(1200);
  assert.equal(await inReview('document.getElementById("rv-quote-btn")'), null, 'the page has no floating pill');

  const PROSE = '.prose-region .md-render p';
  const BODY = '#commit .commit-body p';

  // --- the prose: a click arms the block, a key comments on all of it ---
  await press(await wordIn(PROSE, 'counted'));
  assert.deepEqual(await armed(), ['P:The limit is counted'], 'a click on a word arms its paragraph');
  await hintIs('type to comment');
  await shot('01-prose-armed');
  await tap('w');
  const quote = await waitFor(() => inReview(`(() => { const t = document.querySelector('.rv-quote-compose textarea'); return t && t.value; })()`),
    'a key on the armed paragraph did not open its comment');
  assert.equal(quote, 'w', 'the comment opens with the key typed');
  const quoted = await inReview(`(() => { const h = CSS.highlights.get('cu-sel'); return h ? [...h][0].toString() : ''; })()`);
  assert.equal(normalize(quoted), normalize('The limit is counted per session now. It was per request before, which the commit says.'),
    'the comment quotes the whole paragraph');
  assert.equal((await hints()).band, '', 'the bar says nothing while the comment is typed');
  await tap('Escape');
  await waitFor(async () => !(await inReview('!!document.querySelector(".rv-quote-compose")')), 'Esc did not close the comment');
  console.log('PASS in the prose, a click on a word arms its paragraph and a key opens its comment, the bar saying so');

  // Esc lets the armed block go, and goes no further.
  await press(await wordIn(PROSE, 'request'));
  await hintIs('type to comment');
  await tap('Escape');
  await waitFor(async () => (await armed()).length === 0, 'Esc did not let the armed paragraph go');
  await hintIs('');
  assert.ok((await hints()).open, 'and the review stays open');
  console.log('PASS Esc lets an armed block go first');

  // --- a double click is the word, a triple click the sentence ---
  await press(await wordIn(PROSE, 'counted'), { count: 2 });
  assert.equal(await selection(), 'counted', 'a double click in the prose selects the word');
  await hintIs('type to comment');
  await press(await wordIn(PROSE, 'request'), { count: 3 });
  assert.equal(await selection(), 'It was per request before, which the commit says.', 'a triple click in the prose selects the sentence');
  // A plain click on the selection lets go of it and is a click: the block
  // arms, as on a document.
  await press(await wordIn(PROSE, 'before'));
  assert.equal(await selection(), '', 'a click on the selected sentence lets go of it');
  assert.deepEqual(await armed(), ['P:The limit is counted'], 'and arms its paragraph');
  await hintIs('type to comment');
  await tap('Escape');
  await press(await wordIn(PROSE, 'request'), { count: 3 });
  await tap('Escape');
  await waitFor(async () => (await selection()) === '', 'Esc did not let go of the selected sentence');
  await hintIs('');
  await press(await wordIn(PROSE, 'before'));
  assert.deepEqual(await armed(), ['P:The limit is counted'], 'after Esc, a click on where the sentence was arms its paragraph');
  await tap('Escape');
  await press(await wordIn(BODY, 'burst'), { count: 2 });
  assert.equal(await selection(), 'burst', 'a double click in the commit message selects the word');
  await hintIs('letters and digits comment · other keys edit');
  await shot('02-commit-word');
  await press(await wordIn(BODY, 'burst'), { count: 3 });
  assert.equal(await selection(), 'A burst of two is let through first.', 'a triple click in the commit message selects the sentence');
  await press(await wordIn(BODY, 'two'));
  assert.equal(await selection(), '', 'a click on the selected sentence in the commit message lets go of it');
  assert.deepEqual(await armed(), ['P:The limit is counted'], 'and arms its paragraph');
  await hintIs('type to comment');
  await tap('Escape');
  await press(await wordIn(BODY, 'burst'), { count: 3 });
  await tap('Escape');
  await waitFor(async () => (await selection()) === '', 'Esc did not let go of the selected sentence in the commit message');
  console.log('PASS a double click selects the word and a triple click the sentence, in the prose and the commit message; a click on it, or Esc, lets go of it');

  // --- the commit message: a word arms, a gap edits ---
  await press(await wordIn(BODY, 'window'));
  assert.deepEqual(await armed(), ['P:The window is half'], 'a click on a word of the commit message arms its paragraph');
  await hintIs('type to comment');
  await press(await wordIn(BODY, 'window is', { at: 6 }));
  await waitFor(() => inReview('!!document.querySelector("#commit .md-rendered-editing")'), 'a click between two words did not open the editor');
  await hintIs('typing edits · Esc reverts');
  await tap('Escape');
  await waitFor(() => inReview('!document.querySelector("#commit .md-rendered-editing")'), 'Esc did not close the editor');
  await hintIs('');
  console.log('PASS in the commit message a word arms its paragraph and a gap opens the editor, the bar saying which');

  // The start of a block is a gap too, reached from the margin just before
  // its first letter; a press there goes on with its open edit.
  const start = await wordIn(BODY, 'The window', { at: 0 });
  const edit = () => inReview(`(() => { const e = document.querySelector('#commit .md-rendered-editing'); const s = getSelection();
    return e && { text: e.textContent, block: e.classList.contains('md-gap-caret'), at: s.rangeCount && e.contains(s.focusNode) ? s.focusOffset : null }; })()`);
  await press({ x: start.left - 5, y: start.y });
  assert.deepEqual(await waitFor(edit, 'a click just before the first letter did not open the editor'),
    { text: 'The window is half as long.', block: true, at: 0 }, 'the caret is before the first letter');
  assert.equal(await inReview('document.body.classList.contains("rv-gap-hover")'), true, 'and the pointer is amber there');
  // An edit that closes and opens again looks the same: count the closings.
  await inReview(`(() => { window.__rests = 0; const e = document.querySelector('#commit .md-rendered-editing');
    new MutationObserver(() => { if (!e.classList.contains('md-rendered-editing')) window.__rests += 1; }).observe(e, { attributes: true, attributeFilter: ['class'] }); return 1; })()`);
  await press(await wordIn(BODY, 'half as', { at: 4 }));
  assert.notEqual((await edit()).at, 0, 'a click further on moves the caret');
  await press({ x: start.left - 5, y: start.y });
  assert.deepEqual(await edit(), { text: 'The window is half as long.', block: true, at: 0 }, 'a press before the first letter takes the caret back to the start');
  assert.equal(await inReview('window.__rests === 0'), true, 'in the same edit, never closed');
  await tap('Escape');
  await waitFor(async () => !(await edit()), 'Esc did not close the editor');
  await press({ x: start.left - 30, y: start.y });
  assert.equal(await edit(), null, 'further out is the page\'s margin');
  console.log('PASS a click just before a block\'s first letter opens the editor at its start');

  // --- a link in the prose is text; ⌘-click follows it ---
  const hash = () => inReview('location.hash');
  await press(await wordIn(PROSE, 'commit'));
  assert.deepEqual(await armed(), ['P:The limit is counted'], 'a plain click on a link arms its paragraph');
  await hintIs(`type to comment · ${FOLLOWS}`);
  assert.equal(await hash(), '', 'and does not follow it');
  await press(await wordIn(PROSE, 'commit'), { modifier: process.platform === 'darwin' ? 'Meta' : 'Control' });
  await waitFor(async () => (await hash()) === '#commit', 'a ⌘-click on the link did not follow it');
  console.log('PASS a plain click on a link in the prose arms its block; with ⌘ it is followed');

  // --- code: a click arms the line, a key opens its comment ---
  const CODE = 'section[data-path="limits.py"] td.code[data-side="new"][data-line="3"]';
  await inReview(`(document.querySelector(${JSON.stringify(CODE)}).scrollIntoView({ block: 'center' }), 1)`);
  await sleep(300);
  await press(await wordIn(CODE, 'window'));
  assert.deepEqual((await armed()).sort(), ['TD.code:window = 30', 'TD.ln:3'], 'a click on a line of code arms the line and its number');
  await hintIs('type to comment');
  await shot('03-code-armed');
  await tap('q');
  const line = await waitFor(() => inReview(`(() => { const r = document.querySelector('.rv-compose-row'); const t = r && r.querySelector('textarea'); return t && { value: t.value, label: r.textContent }; })()`),
    'a key on the armed line did not open its comment');
  assert.equal(line.value, 'q', 'the line\'s comment opens with the key typed');
  assert.match(line.label, /limits\.py:3 \(new\)/, 'on that line');
  await tap('Escape');
  await waitFor(async () => !(await inReview('!!document.querySelector(".rv-compose-row")')), 'Esc did not close the line\'s comment');
  await press(await wordIn(CODE, 'window'), { count: 2 });
  assert.equal(await selection(), 'window', 'a double click in code selects the word');
  assert.deepEqual(await armed(), [], 'and arms nothing');
  console.log('PASS in code, a click arms the line and a key opens its comment; a double click selects the word');

  // --- in the three columns the guide is in their bar ---
  await page.locator('.vb-bar .web-three-columns').click();
  await waitFor(() => page.evaluate(() => !!document.querySelector('.web-column-view:popover-open')), 'the three columns did not open');
  await sleep(1500);
  await press(await wordIn(PROSE, 'counted'));
  await hintIs('type to comment', 'column');
  await shot('04-column-armed');
  await tap('Escape');
  await hintIs('', 'column');
  console.log('PASS in the three columns the key guide is in their bar');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('PASS review-click-model');
} finally {
  await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
}

function normalize(text) { return String(text).replace(/\s+/g, ' ').trim(); }
