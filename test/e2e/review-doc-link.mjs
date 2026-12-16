// A review card of a markdown file names the document and the lines it
// shows, and the two are one link (web-viewer-preload.js, bindDocLinks;
// review-comments-design.md, "A card's document is a link"). The document
// opens in the combined view on those lines: each block they cover marked,
// the span in the column's middle, or a span taller than the screen from its
// top. A file that is not the reviewed version opens with a notice saying
// why. Opened again, the review has the card where it was. A card of code
// has no such link.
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
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-rvdoc-')));
const repo = path.join(tmp, 'r');
fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'e2e');
git('config', 'user.email', 'e2e@example.invalid');

// A heading on line 1, then paragraph k on line 3 + 2k.
const lineOf = (k) => 3 + 2 * k;
const guide = (changed) => ['# Guide', '', ...Array.from({ length: 60 }, (_, k) => [
  changed.has(k)
    ? `Paragraph ${k} now counts the limit per session, and says why the window is half as long as it was before.`
    : `Paragraph ${k} counts the limit per request, as it always has, and says nothing about the window yet.`,
  '',
]).flat()].join('\n');
fs.writeFileSync(path.join(repo, 'docs', 'guide.md'), guide(new Set()));
fs.writeFileSync(path.join(repo, 'limits.py'), 'def limit(tenant):\n    return 10\n');
git('add', '.');
git('commit', '-qm', 'Base');
const base = git('rev-parse', 'HEAD');
const CHANGED = [24, 25, 26];
fs.writeFileSync(path.join(repo, 'docs', 'guide.md'), guide(new Set([...CHANGED, 2, ...Array.from({ length: 50 }, (_, k) => k + 5)])));
fs.writeFileSync(path.join(repo, 'limits.py'), 'def limit(tenant):\n    return 12\n');
// A document named like a URL: its link is still a path under the page.
const ODD = 'javascript:alert(1)/note.md';
fs.mkdirSync(path.join(repo, path.dirname(ODD)));
fs.writeFileSync(path.join(repo, ODD), 'A note.\n');
git('add', '.');
git('commit', '-qm', 'Count the limit per session');
const dir = path.join(repo, '.git', 'review', 'main');
fs.mkdirSync(dir, { recursive: true });
const pkg = path.join(dir, 'main.md');
const SPAN = `L${lineOf(CHANGED[0])}-${lineOf(CHANGED[2])}`;
const TALL = `L${lineOf(5)}-${lineOf(54)}`;
fs.writeFileSync(pkg, `---\nrange: ${base}..${git('rev-parse', 'HEAD')}\n---\n
## Three paragraphs

:::diff docs/guide.md ${SPAN}

## Most of the guide

:::diff docs/guide.md ${TALL}

## The code

:::diff limits.py L1-2

## A note

:::diff ${ODD} L1-1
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

  async function openReview() {
    await page.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type(`echo review://${pkg}`);
    await page.keyboard.press('Enter');
    await sleep(700);
    await send('open-recent-viewer-url');
    await page.waitForSelector('.vb-shell.vb-web.open', { timeout: 30_000 });
    await waitFor(() => inReview('document.querySelectorAll("a.rv-doc-link").length === 3'), 'the review did not draw its document links', 30_000);
    await sleep(800);
  }
  // A press of the reader's mouse on the card's link, the pointer coming
  // onto the page first, as a hand's does.
  // A reader's wheel over the page, the pointer coming onto it first.
  async function takePage() {
    const v = await page.evaluate(() => {
      const r = document.querySelector('.vb-shell.vb-web webview').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.move(v.x - 30, v.y);
    await sleep(120);
    await page.mouse.move(v.x, v.y);
    await page.mouse.wheel(0, 40);
    await sleep(400);
  }
  let lastPressAt = 0;
  async function clickLink(range) {
    const at = await inReview(`(() => {
      const link = [...document.querySelectorAll('a.rv-doc-link')].find((a) => a.textContent.includes(${JSON.stringify(range)}));
      link.scrollIntoView({ block: 'center' });
      const r = link.querySelector('.stat').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: link.getBoundingClientRect().top };
    })()`);
    const v = await page.evaluate(() => {
      const r = document.querySelector('.vb-shell.vb-web webview').getBoundingClientRect();
      return { left: r.left, top: r.top };
    });
    await page.mouse.move(v.left + at.x - 30, v.top + at.y);
    await sleep(120);
    await page.mouse.move(v.left + at.x, v.top + at.y);
    await sleep(120);
    lastPressAt = Math.round(at.top);
    await page.mouse.click(v.left + at.x, v.top + at.y);
  }
  // The document as it is shown: its view, what is marked, and where the
  // marked span sits on the column's screen.
  const doc = () => page.evaluate(() => {
    const scroll = document.querySelector('.md-viewer-scroll');
    const vp = document.querySelector('.primary .md-page-viewport');
    const marked = [...document.querySelectorAll('.primary .md-viewer-body .md-landing-target')];
    const v = vp.getBoundingClientRect();
    const top = Math.min(...marked.map((el) => el.getBoundingClientRect().top));
    const bottom = Math.max(...marked.map((el) => el.getBoundingClientRect().bottom));
    return {
      open: !!document.querySelector('.vb-shell.vb-md.open'),
      review: !!document.querySelector('.vb-shell.vb-web.open'),
      column: !!scroll && scroll.classList.contains('md-column-focus'),
      marked: marked.map((el) => (el.textContent.match(/^Paragraph \d+/) || [''])[0]),
      vpTop: v.top, vpHeight: v.height, top, bottom,
      middle: (top + bottom) / 2 - (v.top + v.bottom) / 2,
      notice: (() => { const n = document.querySelector('.md-review-notice'); return n && !n.hidden ? n.textContent.replace('\u2715', '').trim() : ''; })(),
    };
  });

  await openReview();
  const links = await inReview(`[...document.querySelectorAll('section.card.file')].map((s) => {
    const a = s.querySelector('h2 a.rv-doc-link');
    return s.dataset.path + ':' + (a ? a.textContent.replace(/\\s+/g, ' ').trim() : '-');
  })`);
  assert.deepEqual(links, [`docs/guide.md:docs/guide.md ${SPAN}`, `docs/guide.md:docs/guide.md ${TALL}`, 'limits.py:-', `${ODD}:${ODD} L1-1`],
    'a markdown card\'s name and lines are one link; a code card has none');
  console.log('PASS a markdown card\'s name and lines are one link, and a code card has none');
  const offPage = await inReview(`[...document.querySelectorAll('a.rv-doc-link')]
    .filter((a) => new URL(a.href).protocol !== location.protocol).map((a) => a.getAttribute('href'))`);
  assert.deepEqual(offPage, [], 'every document link is a path under the page, whatever the file is named');
  console.log('PASS a document named like a URL still links as a path under the page');

  // --- a span that fits: in the column's middle, each block marked ---
  await inReview(`document.querySelector('a.rv-doc-link').scrollIntoView({ block: 'center' })`);
  {
    const at = await inReview(`(() => { const r = document.querySelector('a.rv-doc-link .stat').getBoundingClientRect(); return { x: r.left + 4, y: r.top + r.height / 2 }; })()`);
    const v = await page.evaluate(() => { const r = document.querySelector('.vb-shell.vb-web webview').getBoundingClientRect(); return { left: r.left, top: r.top }; });
    await page.mouse.move(v.left + at.x, v.top + at.y);
  }
  await shot('00-review-link-hover');
  await clickLink(SPAN);
  let d = await waitFor(async () => { const x = await doc(); return x.open && x.column && x.marked.length && x; },
    'the link did not open the document in the combined view');
  await sleep(1200);
  d = await doc();
  assert.equal(d.review, false, 'the review gives the window to the document');
  assert.deepEqual(d.marked, CHANGED.map((k) => `Paragraph ${k}`), 'the blocks the lines cover are marked');
  assert.ok(Math.abs(d.middle) <= 40, `the span is in the column's middle (${Math.round(d.middle)}px off)`);
  assert.equal(d.notice, '', 'the file is the reviewed version: no notice');
  await shot('01-span-centred');
  console.log('PASS the link opens the document in the combined view, the lines\' blocks marked, in its middle');

  // --- a span taller than the screen: from its top ---
  // Opened again, the review has the card its link was pressed on (checked
  // below); a reader's wheel takes the page from there.
  await openReview();
  await takePage();
  await clickLink(TALL);
  const pressedAt = lastPressAt;
  await waitFor(async () => { const x = await doc(); return x.open && x.column && x.marked.length > 10 && x; },
    'the tall range did not open in the combined view');
  await sleep(1200);
  d = await doc();
  assert.equal(d.marked[0], 'Paragraph 5', 'the tall span begins at its first block');
  assert.ok(d.bottom - d.top > d.vpHeight, 'the span is taller than the screen');
  assert.ok(d.top >= d.vpTop - 1 && d.top - d.vpTop <= 120, `and starts at the top of the screen (${Math.round(d.top - d.vpTop)}px down)`);
  await shot('02-tall-from-top');
  console.log('PASS a range taller than the screen opens from its top');

  // --- back in the review: the card where it was ---
  await openReview();
  await sleep(2500);
  const back = await inReview(`(() => {
    const link = [...document.querySelectorAll('a.rv-doc-link')].find((a) => a.textContent.includes(${JSON.stringify(TALL)}));
    return { y: Math.round(scrollY), at: Math.round(link.getBoundingClientRect().top) };
  })()`);
  assert.ok(back.y > 0 && Math.abs(back.at - pressedAt) <= 12,
    `opened again, the review has the card where it was (link at ${back.at}, pressed at ${pressedAt})`);
  await shot('03-back-in-review');
  console.log('PASS opened again, the review has the card where it was');
  // --- not the reviewed version: a notice says why ---
  const noticeFor = async (want, message) => {
    await takePage();
    await clickLink(SPAN);
    return waitFor(async () => { const x = await doc(); return x.open && x.column && x.notice === want && x; }, message);
  };
  fs.writeFileSync(path.join(repo, 'docs', 'guide.md'), fs.readFileSync(path.join(repo, 'docs', 'guide.md'), 'utf8')
    .replace('# Guide\n\n', '# Guide\n\nA paragraph added since the review.\n\n'));
  await openReview();
  await noticeFor('Not the reviewed version: it has uncommitted changes, so the lines may differ',
    'an uncommitted change to the file did not bring the notice');
  await shot('04-notice-uncommitted');
  await page.locator('.md-review-notice button').click();
  await waitFor(async () => (await doc()).notice === '', 'the notice\'s ✕ did not dismiss it');
  console.log('PASS a file with uncommitted changes opens with a notice saying so, which ✕ dismisses');
  git('commit', '-qam', 'Add a paragraph to the guide');
  await openReview();
  await noticeFor('Not the reviewed version: later commits changed it, so the lines may differ',
    'a later commit to the file did not bring the notice');
  console.log('PASS a file a later commit changed opens with a notice saying so');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('PASS review-doc-link');
} finally {
  await app.close().catch(() => {});
}
