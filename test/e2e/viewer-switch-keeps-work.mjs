// What is typed and not sent survives the band changing hands, and the
// window closing. A document's comment, still being typed when a review opens
// in its place, rests as a draft in the document's store, unsent, and is
// there queued when the document opens again, in this window or after the
// app is launched again (markdown-viewer.js, leaveDrafts and restoreDrafts).
// A review's comment, still being typed when a document or another review
// takes the view, rests in the review's store unsent, as a click away rests
// it, and is on the page when the review opens again (web-viewer.js,
// restPage). The md rules themselves are unit-tested in
// test/markdown-store-drafts.test.js, the store's in test/thread-drafts.test.js.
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
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-keepwork-')));
const repo = path.join(tmp, 'r');
fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'e2e');
git('config', 'user.email', 'e2e@example.invalid');

const PLAN = path.join(repo, 'docs', 'plan.md');
fs.writeFileSync(PLAN, ['# Plan', '',
  'The first step counts the limit per session and says why the window is shorter.', '',
  'The second step leaves the request counter as it is for now.', ''].join('\n'));
fs.writeFileSync(path.join(repo, 'limits.py'), 'def limit(tenant):\n    return 10\n');
git('add', '.');
git('commit', '-qm', 'Base');
const base = git('rev-parse', 'HEAD');
fs.writeFileSync(path.join(repo, 'limits.py'), 'def limit(tenant):\n    return 12\n');
git('commit', '-qam', 'Count the limit per session');
const head = git('rev-parse', 'HEAD');
// Two reviews of the same change, so one can take the other's place.
function reviewPackage(name) {
  const dir = path.join(repo, '.git', 'review', name);
  fs.mkdirSync(dir, { recursive: true });
  const pkg = path.join(dir, `${name}.md`);
  fs.writeFileSync(pkg, `---\nrange: ${base}..${head}\n---\n
## The limit

The limit is counted per session now. It was per request before.

:::diff limits.py L1-2
`);
  const store = path.join(dir, `${name}-comments.json`);
  fs.writeFileSync(store, JSON.stringify({ version: 1, turn: 1, threads: [] }));
  return { pkg, store, re: new RegExp(`[/\\\\]review[/\\\\]${name}[/\\\\]${name}\\.html(?:$|[?#])`) };
}
const first = reviewPackage('main');
const second = reviewPackage('other');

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

const launch = () => launchElectron({
  executablePath: require('electron'),
  args: ['--no-sandbox', `--user-data-dir=${path.join(tmp, 'userdata')}`, APP_DIR],
  env: { ...process.env, AGENT_TERM_START_CWD: repo, AGENT_STREAM_HUB_URL: '/', TMUX: '', STY: '', ZELLIJ: '' },
  timeout: 45_000,
});
const PLAN_STORE = path.join(repo, 'docs', '.agent-threads', 'plan-comments.json');
const planDraft = (words) => {
  try {
    return (JSON.parse(fs.readFileSync(PLAN_STORE, 'utf8')).threads || [])
      .find((t) => (t.messages || []).some((m) => m.body === words));
  } catch { return null; }
};
let app = await launch();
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
  const inReview = (review, code) => app.evaluate(({ webContents }, [source, code]) => {
    const re = new RegExp(source);
    const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview' && re.test(w.getURL()));
    return guest ? guest.executeJavaScript(code) : null;
  }, [review.re.source, code]);
  const bands = () => page.evaluate(() => ({
    md: !!document.querySelector('.vb-shell.vb-md.open'),
    web: !!document.querySelector('.vb-shell.vb-web.open'),
  }));
  // Print it in the terminal and open it as the newest thing printed.
  async function openPrinted(text) {
    await page.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type(`echo ${text}`);
    await page.keyboard.press('Enter');
    await sleep(700);
    await send('open-recent-viewer-url');
  }
  async function openPlan() {
    await openPrinted(PLAN);
    await waitFor(async () => { const b = await bands(); return b.md && !b.web; }, 'the plan did not open in place of the review');
    await page.waitForSelector('.vb-shell.vb-md.open .md-viewer-body p');
    await sleep(800);
  }
  async function openReview(review) {
    await openPrinted(`review://${review.pkg}`);
    await waitFor(async () => (await bands()).web, 'the review did not open');
    await waitFor(() => inReview(review, '!!document.querySelector(".md-render p")'), 'the review did not draw', 30_000);
    await sleep(800);
  }
  // A press of the reader's mouse on a word of the plan.
  async function pressPlanWord(word) {
    const at = await page.evaluate((word) => {
      for (const p of document.querySelectorAll('.md-viewer-body p')) {
        const walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const i = n.data.indexOf(word);
          if (i < 0) continue;
          const range = document.createRange();
          range.setStart(n, i + 1);
          range.setEnd(n, i + 2);
          const r = range.getBoundingClientRect();
          const x = r.left + r.width / 2;
          const y = r.top + r.height / 2;
          const hit = document.elementFromPoint(x, y);
          if (hit && p.contains(hit)) return { x, y };
        }
      }
      return null;
    }, word);
    assert.ok(at, `"${word}" is on the screen`);
    await page.mouse.click(at.x, at.y);
    await sleep(300);
  }
  // A press on a word of the review's prose, the pointer coming onto the
  // page first, then a key the page's own process hears: the comment opens
  // with it, and the rest of the words are typed into its box.
  async function startReviewComment(review, words) {
    const at = await inReview(review, `(() => {
      const p = document.querySelector('.md-render p');
      const walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      const n = walk.nextNode();
      const range = document.createRange();
      range.setStart(n, 5);
      range.setEnd(n, 6);
      const r = range.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    const v = await page.evaluate(() => {
      const r = document.querySelector('.vb-shell.vb-web webview').getBoundingClientRect();
      return { left: r.left, top: r.top };
    });
    await page.mouse.move(v.left + at.x - 30, v.top + at.y);
    await sleep(120);
    await page.mouse.move(v.left + at.x, v.top + at.y);
    await sleep(120);
    await page.mouse.click(v.left + at.x, v.top + at.y);
    await sleep(300);
    await app.evaluate(async ({ webContents }, source) => {
      const re = new RegExp(source);
      const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview' && re.test(w.getURL()));
      guest.focus();
      for (const type of ['keyDown', 'keyUp']) {
        guest.sendInputEvent({ type, keyCode: 'w' });
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
    }, review.re.source);
    await waitFor(() => inReview(review, '!!document.querySelector(".rv-quote-compose textarea")'), 'a key did not open the review\'s comment');
    await inReview(review, `(() => {
      const ta = document.querySelector('.rv-quote-compose textarea');
      ta.value = ${JSON.stringify(words)};
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
  }
  const storeThreads = (review) => JSON.parse(fs.readFileSync(review.store, 'utf8')).threads || [];
  const restedIn = (review, words) => storeThreads(review).find((t) => (t.messages || []).some((m) => m.body === words));

  // --- a document's comment, still being typed, when a review takes the band ---
  await openPlan();
  await pressPlanWord('second');
  await page.keyboard.type('keep this note');
  const typed = await page.evaluate(() => {
    const ta = document.querySelector('.md-comment-card textarea');
    return ta ? ta.value : null;
  });
  assert.equal(typed, 'keep this note', 'the comment is being typed in the plan');
  await shot('01-plan-comment-typing');
  await openReview(first);
  assert.equal((await bands()).md, false, 'the review took the band from the plan');
  console.log('PASS a review opens in place of a document whose comment is still being typed');

  // --- a review's comment, still being typed, when the document takes it back ---
  await startReviewComment(first, 'review draft, not sent');
  await shot('02-review-comment-typing');
  await openPlan();
  const queued = await waitFor(() => page.evaluate(() => [...document.querySelectorAll('.md-queued-comment-mark')]
    .map((m) => m.textContent).find((t) => t.includes('keep this note'))), 'the plan\'s comment did not come back');
  assert.ok(queued, 'the plan has its comment back, queued');
  await shot('03-plan-comment-back');
  console.log('PASS the document opened again has its comment, queued');
  const drafted = planDraft('keep this note');
  assert.ok(drafted && drafted.messages.every((m) => !Number.isFinite(m.turn)), 'the plan\'s comment is a draft in its store');
  console.log('PASS the document\'s comment is a draft in its store, unsent');
  const rested = await waitFor(() => restedIn(first, 'review draft, not sent'), 'the review\'s comment did not rest in its store', 5000);
  assert.ok(rested.messages.every((m) => !Number.isFinite(m.turn)), 'the rested comment is not sent');
  console.log('PASS the review\'s comment rested in its store, unsent');

  await openReview(first);
  await waitFor(() => inReview(first, `[...document.querySelectorAll('.rv-thread, .rv-quote-thread')].some((t) => t.textContent.includes('review draft, not sent'))`),
    'the review opened again does not show its rested comment');
  await shot('04-review-comment-back');
  console.log('PASS the review opened again shows it');

  // --- a review's comment, still being typed, when another review takes the view ---
  await startReviewComment(first, 'second draft, typed as the other review opens');
  await openReview(second);
  await waitFor(() => restedIn(first, 'second draft, typed as the other review opens'),
    'the comment did not rest in its review\'s store as another review took the view', 5000);
  console.log('PASS a review\'s comment rests in its store as another review takes the view');

  assert.deepEqual(errors, [], 'no page errors');

  // --- the window closes, and the app is launched again ---
  await app.close();
  app = await launch();
  const again = await app.firstWindow();
  again.on('pageerror', (error) => errors.push(error.message));
  await again.waitForSelector('.xterm-helper-textarea');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1600, 900));
  await sleep(1000);
  if (await again.locator('.at-picker-overlay').count()) await again.keyboard.press('Escape');
  await again.locator('.xterm-helper-textarea').focus();
  await again.keyboard.type(`echo ${PLAN}`);
  await again.keyboard.press('Enter');
  await sleep(700);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url'));
  await again.waitForSelector('.vb-shell.vb-md.open .md-viewer-body p');
  const relaunched = await waitFor(() => again.evaluate(() => [...document.querySelectorAll('.md-queued-comment-mark')]
    .map((m) => m.textContent).find((t) => t.includes('keep this note'))), 'the plan\'s draft did not come back after a relaunch');
  assert.ok(relaunched);
  console.log('PASS after the app is launched again, the document\'s draft is there, queued');
  assert.deepEqual(errors, [], 'no page errors');
  console.log('PASS viewer-switch-keeps-work');
} finally {
  await app.close().catch(() => {});
}
