// A review's messages name what they were begun before, as a document's do
// (md-editing-design.md, "A sent edit takes comments, and a message says
// what it was begun before"; unseen-replies.js). A comment on a line of
// code, a comment on a commit-message paragraph whose sent edit awaits the
// agent, and a reply each carry the threads on their line or block whose
// reply the reader had not seen when they began it; once the reply is
// shown, a new comment carries none. The sealed paragraph takes the comment
// at a click, and only a comment.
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
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-rvunseen-')));
const repo = path.join(tmp, 'r');
fs.mkdirSync(repo);
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'e2e');
git('config', 'user.email', 'e2e@example.invalid');
fs.writeFileSync(path.join(repo, 'limits.py'), 'def limit(tenant):\n    per_request = 10\n    return per_request\n');
git('add', '.');
git('commit', '-qm', 'Base');
const base = git('rev-parse', 'HEAD');
fs.writeFileSync(path.join(repo, 'limits.py'), 'def limit(tenant):\n    per_session = 12\n    return per_session\n');
git('commit', '-qam', ['Count the limit per session', '', 'The limit is counted per session now.', '', 'The window is half as long.'].join('\n'));
const dir = path.join(repo, '.git', 'review', 'main');
fs.mkdirSync(dir, { recursive: true });
const pkg = path.join(dir, 'main.md');
fs.writeFileSync(pkg, `---\nrange: ${base}..${git('rev-parse', 'HEAD')}\n---\n\n## The limit\n\nThe limit is counted per session now.\n\n:::diff limits.py L1-3\n`);
const storePath = path.join(dir, 'main-comments.json');
const journalPath = path.join(dir, 'main-agent.jsonl');
const SEALED = 'The window is half as long.';
const sentAt = Date.now() - 60_000;
fs.writeFileSync(storePath, JSON.stringify({ version: 1, turn: 1, threads: [
  { id: 't-line', anchor: { path: 'limits.py', side: 'new', line: '2', snippet: 'per_session = 12' }, anchor_status: 'ok',
    messages: [{ author: 'user', body: 'Why twelve?', ts: sentAt, turn: 1 }] },
  { id: 't-edit', anchor: { path: '(commit message)', snippet: SEALED, context: '', wholeBlock: true, heading: 'Commit message' }, anchor_status: 'ok',
    messages: [{ author: 'user', body: '[Edit]\nThe window is <del>half </del><ins>a third </ins>as long.\n[/Edit]', ts: sentAt, turn: 1 }] },
] }));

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
const readStore = () => JSON.parse(fs.readFileSync(storePath, 'utf8'));
// The user message whose body is `body`, as the store has it.
const stored = (body) => {
  for (const t of readStore().threads) {
    const m = (t.messages || []).find((x) => x.body === body);
    if (m) return { thread: t.id, ...m };
  }
  return null;
};

const app = await launchElectron({
  executablePath: require('electron'),
  args: ['--no-sandbox', `--user-data-dir=${path.join(tmp, 'userdata')}`, APP_DIR],
  env: { ...process.env, AGENT_TERM_START_CWD: repo, AGENT_STREAM_HUB_URL: '/', TMUX: '', STY: '', ZELLIJ: '' },
  timeout: 45_000,
});
let passed = 0;
const pass = (name) => { passed += 1; console.log(`PASS ${name}`); };
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.xterm-helper-textarea');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1600, 900));
  await sleep(1000);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  const send = (channel, ...args) => app.evaluate(({ BrowserWindow }, [channel, args]) => BrowserWindow.getAllWindows()[0].webContents.send(channel, ...args), [channel, args]);
  const inReview = (code) => app.evaluate(({ webContents }, code) => {
    const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview'
      && /[/\\]review[/\\]main[/\\]main\.html(?:$|[?#])/.test(w.getURL()));
    return guest ? guest.executeJavaScript(code) : null;
  }, code);
  // The middle of `word` in the first element matching `selector` that has
  // it, scrolled into the middle of the page first.
  const wordIn = (selector, word) => inReview(`(() => {
    for (const el of document.querySelectorAll(${JSON.stringify(selector)})) {
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const i = n.data.indexOf(${JSON.stringify(word)});
        if (i < 0) continue;
        el.scrollIntoView({ block: 'center' });
        const range = document.createRange();
        range.setStart(n, i);
        range.setEnd(n, i + ${word.length});
        const r = range.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
    }
    return null;
  })()`);
  const press = async (at) => {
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
    await page.mouse.click(x, y);
    await sleep(300);
  };
  const tap = (keyCode) => app.evaluate(async ({ webContents }, keyCode) => {
    const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview'
      && /[/\\]review[/\\]main[/\\]main\.html(?:$|[?#])/.test(w.getURL()));
    guest.focus();
    for (const type of ['keyDown', 'keyUp']) {
      guest.sendInputEvent({ type, keyCode });
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  }, keyCode).then(() => sleep(250));
  // Type `text` into the open composer and click away, which keeps it as a
  // draft in the store.
  const park = (selector, text) => inReview(`(() => {
    const ta = document.querySelector(${JSON.stringify(selector)});
    if (!ta) return false;
    ta.value = ${JSON.stringify(text)};
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('section[data-path="limits.py"] h2').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    return true;
  })()`);

  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type(`echo review://${pkg}`);
  await page.keyboard.press('Enter');
  await sleep(700);
  await send('open-recent-viewer-url');
  await page.waitForSelector('.vb-shell.vb-web.open', { timeout: 30_000 });
  await waitFor(() => inReview('!!document.querySelector(\'section[data-path="limits.py"] .d-split\') && !!document.querySelector("#commit .commit-body p del")'),
    'the review did not draw with its sent edit', 30_000);
  await sleep(1000);

  // --- a comment on the line whose thread awaits the agent ---
  await inReview(`document.querySelector('section[data-path="limits.py"] td.ln[data-side="new"][data-line="2"]').click()`);
  await waitFor(() => inReview('!!document.querySelector(".rv-compose-row textarea")'), 'the line\'s comment did not open');
  assert.ok(await park('.rv-compose-row textarea', 'And the window?'));
  const onLine = await waitFor(() => stored('And the window?'), 'the line comment was not kept');
  assert.deepEqual(onLine.unseen_replies, ['t-line'], `a comment on the line names its waiting thread: ${JSON.stringify(onLine)}`);
  pass('a comment on a line names the thread there whose reply was not yet shown');

  // --- the sealed commit paragraph takes a comment at a click ---
  await press(await wordIn('#commit .commit-body p', 'window'));
  assert.ok(await inReview('!!document.querySelector("#commit .commit-body p.rv-edit-armed")'), 'a click on the sealed paragraph arms it for a comment');
  await tap('Backspace');
  const said = await waitFor(() => inReview('[...document.querySelectorAll(".cu-toast")].map((t) => t.textContent).join(" | ")'), 'erasing said nothing');
  assert.match(said, /awaiting the agent/, 'erasing there says the edit awaits the agent');
  assert.ok(!(await inReview('!!document.querySelector("#commit .md-rendered-editing")')), 'and opens no edit');
  await tap('W');
  await waitFor(() => inReview('!!document.querySelector(".rv-quote-compose textarea")'), 'a key on the sealed paragraph did not open a comment');
  const actions = await inReview('[...document.querySelectorAll(".rv-quote-compose button")].map((b) => b.textContent.trim())');
  assert.ok(!actions.some((a) => /^To edit/.test(a)), `the comment offers no To edit: ${JSON.stringify(actions)}`);
  pass('a click on a commit paragraph whose edit awaits the agent arms it for a comment, and only a comment');
  assert.ok(await park('.rv-quote-compose textarea', 'Half is too short.'));
  const onSealed = await waitFor(() => stored('Half is too short.'), 'the comment on the sealed paragraph was not kept');
  assert.deepEqual(onSealed.unseen_replies, ['t-edit'], `it names the sent edit: ${JSON.stringify(onSealed)}`);
  pass('that comment names the edit whose reply was not yet shown');

  // --- a reply on the waiting thread names its own ---
  await inReview(`(() => {
    const card = [...document.querySelectorAll('.rv-thread')].find((c) => c.textContent.includes('Why twelve?'));
    card.querySelector('[data-act="comment"]').click();
  })()`);
  await waitFor(() => inReview('!!document.querySelector(".rv-replybox textarea")'), 'the reply did not open');
  assert.ok(await park('.rv-replybox textarea', 'Or ten?'));
  const reply = await waitFor(() => stored('Or ten?'), 'the reply was not kept');
  assert.equal(reply.thread, 't-line');
  assert.deepEqual(reply.unseen_replies, ['t-line'], `a reply names its own thread: ${JSON.stringify(reply)}`);
  pass('a reply names its own thread while its answer is not shown');

  // --- the agent answers; once it is shown, a new comment names nothing ---
  fs.appendFileSync(journalPath, JSON.stringify({ thread: 't-line', body: 'Twelve lets a burst through.', ts: Date.now(), turn: 1 }) + '\n');
  await waitFor(() => inReview('document.body.textContent.includes("Twelve lets a burst through.")'), 'the answer was not shown', 20_000);
  await sleep(300);
  await inReview(`document.querySelector('section[data-path="limits.py"] td.ln[data-side="new"][data-line="2"]').click()`);
  await waitFor(() => inReview('!!document.querySelector(".rv-compose-row textarea")'), 'the line\'s comment did not open again');
  assert.ok(await park('.rv-compose-row textarea', 'Fine, twelve.'));
  const after = await waitFor(() => stored('Fine, twelve.'), 'the later comment was not kept');
  assert.equal(after.unseen_replies, undefined, `a comment begun after the answer was shown names nothing: ${JSON.stringify(after)}`);
  pass('a comment begun after the answer was shown names nothing');

  assert.deepEqual(errors, [], 'no page errors');
  console.log(`\n${passed} passed`);
} finally {
  await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
}
