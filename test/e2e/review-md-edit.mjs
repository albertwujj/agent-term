// A markdown file's card in a review is edited as a document is
// (review-comments-design.md, "A markdown file's card is edited as a
// document is"). A click between two words of a card's paragraph opens the
// editor; git's removed words stay drawn but take no edit; the edit is sent
// as an [Edit] thread quoting the paragraph as the file now reads, and
// rests in place, marked over the card, through a regeneration that keeps
// its anchor. On a word git added, ⌫ strikes it; on a word git removed, it
// strikes nothing. When the agent changes the file, the block it changed
// pulses on the reload. Drives the real app and the real review render.
//
// Run: npm run build && node test/e2e/review-md-edit.mjs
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
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-rvmdedit-')));
const repo = path.join(tmp, 'r');
fs.mkdirSync(repo);
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'e2e');
git('config', 'user.email', 'e2e@example.invalid');
const plan = (counted, window) => [
  '# Plan',
  '',
  `The limit is counted per ${counted}. Nothing **else** changes.`,
  '',
  `- Keep the window at ${window} seconds`,
  '- Log each refusal',
  '',
].join('\n');
fs.writeFileSync(path.join(repo, 'plan.md'), plan('request today', 'sixty'));
git('add', '.');
git('commit', '-qm', 'Base');
const base = git('rev-parse', 'HEAD');
fs.writeFileSync(path.join(repo, 'plan.md'), plan('session now', 'thirty'));
git('commit', '-qam', 'Count the limit per session');
const dir = path.join(repo, '.git', 'review', 'main');
fs.mkdirSync(dir, { recursive: true });
const pkg = path.join(dir, 'main.md');
const packageText = `---\nrange: ${base}..${git('rev-parse', 'HEAD')}\n---\n\n## The plan\n\nThe plan counts per session.\n\n:::diff plan.md L1-6\n`;
fs.writeFileSync(pkg, packageText);
const storePath = path.join(dir, 'main-comments.json');
fs.writeFileSync(storePath, JSON.stringify({ version: 1, turn: 1, threads: [] }));
const NEW_PARA = 'The limit is counted per session now. Nothing else changes.';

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
const threads = () => JSON.parse(fs.readFileSync(storePath, 'utf8')).threads || [];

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
  const shot = async (name) => {
    if (!SHOTS) return;
    fs.mkdirSync(SHOTS, { recursive: true });
    await sleep(600);
    const b64 = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(b64, 'base64'));
  };
  const inReview = (code) => app.evaluate(({ webContents }, code) => {
    const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview'
      && /[/\\]review[/\\]main[/\\]main\.html(?:$|[?#])/.test(w.getURL()));
    return guest ? guest.executeJavaScript(code) : null;
  }, code);
  const hint = () => page.evaluate(() => {
    const el = document.querySelector('.vb-shell.vb-web .vb-bar .md-bar-hint');
    return el && el.classList.contains('on') ? el.textContent : '';
  });
  // The middle of `word` in the first element matching `selector` that has
  // it, or of its character `at`.
  const wordIn = (selector, word, { at = null } = {}) => inReview(`(() => {
    for (const el of document.querySelectorAll(${JSON.stringify(selector)})) {
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const i = n.data.indexOf(${JSON.stringify(word)});
        if (i === -1) continue;
        const range = document.createRange();
        const from = ${at === null ? 'i' : `i + ${at}`};
        range.setStart(n, from);
        range.setEnd(n, ${at === null ? `i + ${word.length}` : 'from + 1'});
        const r = range.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
    }
    return null;
  })()`);
  const press = async (at, { count = 1 } = {}) => {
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
    await page.mouse.click(x, y, { clickCount: count });
    await sleep(300);
  };
  // Keys as the keyboard delivers them to the page's own process; `text`
  // types, as a char event does.
  const keys = (list) => app.evaluate(async ({ webContents }, list) => {
    const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview'
      && /[/\\]review[/\\]main[/\\]main\.html(?:$|[?#])/.test(w.getURL()));
    guest.focus();
    for (const { keyCode, text } of list) {
      guest.sendInputEvent({ type: 'keyDown', keyCode });
      if (text) guest.sendInputEvent({ type: 'char', keyCode: text });
      guest.sendInputEvent({ type: 'keyUp', keyCode });
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  }, list).then(() => sleep(250));
  const type = (word) => keys([...word].map((ch) => ({ keyCode: ch, text: ch })));
  const tap = (keyCode) => keys([{ keyCode }]);

  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type(`echo review://${pkg}`);
  await page.keyboard.press('Enter');
  await sleep(700);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url'));
  await page.waitForSelector('.vb-shell.vb-web.open', { timeout: 30_000 });
  const PARA = 'section.file[data-path="plan.md"] .md-render p';
  const ITEM = 'section.file[data-path="plan.md"] .md-render li';
  await waitFor(() => inReview(`!!document.querySelector(${JSON.stringify(PARA)})`), 'the review did not draw the card', 30_000);
  await sleep(1200);
  const card = await inReview(`document.querySelector(${JSON.stringify(PARA)}).innerHTML`);
  assert.match(card, /<del>request<\/del><ins>session<\/ins> <del>today\.<\/del><ins>now\.<\/ins>/, 'the card shows git\'s change in place');

  // --- a click between two words opens the editor ---
  await press(await wordIn(PARA, 'counted'));
  assert.equal(await hint(), 'type to comment', 'a click on a word arms the paragraph for a comment');
  await tap('Escape');
  await press(await wordIn(PARA, 'is counted', { at: 2 }));
  await waitFor(() => inReview(`!!document.querySelector(${JSON.stringify(PARA)} + '.md-rendered-editing')`),
    'a click between two words did not open the editor');
  assert.equal(await hint(), 'typing edits · Esc reverts');
  const open = await inReview(`(() => {
    const p = document.querySelector(${JSON.stringify(PARA)});
    const gone = [...p.querySelectorAll('.rv-git-del')];
    return { text: p.textContent, gone: gone.map((g) => g.getAttribute('data-text')),
      drawn: gone.length ? getComputedStyle(gone[0], '::before').content : '', armed: p.classList.contains('rv-armed') };
  })()`);
  assert.equal(open.text, NEW_PARA, 'the open paragraph holds the file\'s text');
  assert.deepEqual(open.gone, ['request', 'today.'], 'git\'s removed words are kept aside');
  assert.equal(open.drawn, '"request"', 'and drawn where they stood');
  assert.equal(open.armed, false, 'the comment yellow gives way to the editor');
  await type('still');
  const typed = await inReview(`document.querySelector(${JSON.stringify(PARA)}).textContent`);
  assert.equal(typed, 'The limit is still counted per session now. Nothing else changes.');
  await shot('01-editing');
  console.log('PASS a click between two words of a card opens the editor over the file\'s text, git\'s removed words drawn');

  // --- Enter sends it; it rests in place ---
  await tap('Return');
  const thread = await waitFor(() => threads().find((t) => t.anchor && t.anchor.path === 'plan.md'), 'no edit thread was stored');
  assert.equal(thread.anchor.snippet, NEW_PARA, 'the anchor quotes the paragraph as the file reads');
  assert.equal(thread.messages[0].body, '[Edit]\nThe limit is<ins> still</ins> counted per session now. Nothing else changes.\n[/Edit]');
  const rest = await waitFor(() => inReview(`(() => {
    const p = document.querySelector(${JSON.stringify(PARA)});
    const mine = p.querySelector('ins.md-sent-ins, ins.md-pending-ins');
    if (!mine || !p.classList.contains('rv-edit-decorated')) return null;
    const style = getComputedStyle(mine);
    return { mine: mine.textContent, gone: !!p.querySelector('.rv-git-del'), added: !!p.querySelector('ins:not([class])'),
      bold: !!p.querySelector('strong'), underline: style.textDecorationLine, fill: style.backgroundColor,
      card: !!(p.nextElementSibling && p.nextElementSibling.classList.contains('rv-quote-thread')) };
  })()`), 'the sent edit did not rest on its paragraph');
  assert.equal(rest.mine, ' still');
  assert.ok(rest.gone && rest.added && rest.bold, `the resting paragraph keeps git's marks and its markup: ${JSON.stringify(rest)}`);
  assert.equal(rest.underline, 'underline', 'the reader\'s insertion is underlined');
  assert.equal(rest.fill, 'rgba(0, 0, 0, 0)', 'and has no fill, unlike git\'s');
  assert.ok(rest.card, 'its card sits under the paragraph');
  await shot('02-resting');
  console.log('PASS Enter sends the edit, quoting the file\'s text, and it rests marked over the card');

  // --- a regeneration keeps it on its paragraph ---
  fs.writeFileSync(pkg, `${packageText}\n`);
  await waitFor(() => { const t = threads().find((x) => x.id === thread.id); return t && t.anchor_status === 'ok'; },
    'the regeneration did not judge the anchor ok');
  await waitFor(() => inReview(`!!document.querySelector(${JSON.stringify(PARA)} + '.rv-edit-decorated')`),
    'the edit did not rest on its paragraph after the regeneration');
  await sleep(800);
  assert.equal(await inReview(`document.querySelectorAll('section.file .rv-pulse').length`), 0,
    'a regeneration that changes no block pulses none');
  console.log('PASS a regeneration keeps the edit on its paragraph, and pulses nothing');

  // --- ⌫ on a word git added strikes it; on one git removed, nothing ---
  // A word git replaced is drawn against its replacement, with no space
  // between, so a double click takes both (as it does for a comment).
  await press(await wordIn(ITEM, 'thirty'), { count: 2 });
  assert.equal(await inReview('String(getSelection())'), 'sixtythirty');
  assert.equal(await hint(), 'letters and digits comment · other keys edit', 'a word git added can be edited');
  await tap('Backspace');
  const struck = await waitFor(() => inReview(`(() => {
    const d = [...document.querySelectorAll(${JSON.stringify(ITEM)} + ' del.md-pending-del')];
    if (!d.length) return null;
    const style = getComputedStyle(d[0]);
    return { text: d.map((x) => x.textContent).join('|'), inAdded: !!d[0].closest('ins:not([class])'), line: style.textDecorationLine, fill: style.backgroundColor };
  })()`), '⌫ on an added word did not strike it');
  assert.deepEqual(struck, { text: 'thirty', inAdded: true, line: 'line-through', fill: 'rgba(244, 63, 94, 0.12)' },
    'the strike takes the added word alone, rose over git\'s green');
  await shot('03-strike-added');
  await tap('Escape');
  await waitFor(() => inReview(`!document.querySelector('.md-rendered-editing')`), 'Esc did not close the editor');
  assert.match(await inReview(`document.querySelector(${JSON.stringify(ITEM)}).innerHTML`), /<del>sixty<\/del><ins>thirty<\/ins>/,
    'Esc puts the item back as git drew it');
  // A selection of the removed word alone.
  await inReview(`(() => {
    const t = document.querySelector(${JSON.stringify(ITEM)} + ' del').firstChild;
    const r = document.createRange();
    r.setStart(t, 0);
    r.setEnd(t, t.length);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
  })()`);
  await tap('Backspace');
  const toast = await waitFor(() => inReview(`(() => { const t = document.querySelector('.cu-toast'); return t && t.textContent; })()`),
    '⌫ on a removed word said nothing');
  assert.match(toast, /gone in this change/);
  assert.equal(await inReview(`!!document.querySelector('.md-rendered-editing')`), false, '⌫ on it opens no editor');
  console.log('PASS ⌫ on a word git added strikes it, rose over green; on a word git removed it opens nothing');

  // --- the agent applies it: the block it changed pulses ---
  fs.writeFileSync(path.join(repo, 'plan.md'), plan('session now', 'thirty').replace('limit is counted', 'limit is still counted'));
  git('commit', '-qam', 'Say the limit is still counted');
  fs.writeFileSync(pkg, packageText.replace(/\.\.[0-9a-f]{40}/, `..${git('rev-parse', 'HEAD')}`));
  const pulsed = await waitFor(() => inReview(`(() => {
    const on = [...document.querySelectorAll('section.file .rv-pulse')];
    return on.length ? on.map((el) => el.tagName + ':' + el.textContent.replace(/\\s+/g, ' ').trim()) : null;
  })()`), 'the paragraph the agent changed did not pulse');
  assert.equal(pulsed.length, 1, `only the changed block pulses: ${JSON.stringify(pulsed)}`);
  assert.match(pulsed[0], /^P:The limit is still counted per/);
  await shot('04-pulse');
  console.log('PASS the block the agent changed pulses on the reload, and no other');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('PASS review-md-edit');
} finally {
  await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
}
