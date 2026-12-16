// A thread whose quote the agent rewrote goes `lost`, and the agent answers by
// appending a repoint to its journal (agent-threads journal.py `anchor`: the
// anchor's fields, no status). The open review must then place the thread at
// the new quote on its own: the journal's repoint is a render's news, the
// renderer judges the repointed anchor, and the store takes it. The store's
// anchor then holds the new words, and the card still says what the message
// was about: the quote its send stamped on it (thread-quote.js).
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
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-review-repoint-')));
const repo = path.join(tmp, 'repo');
fs.mkdirSync(repo);
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'e2e');
git('config', 'user.email', 'e2e@example.invalid');
fs.writeFileSync(path.join(repo, 'config.js'), 'export const days = null;\n');
git('add', '.');
git('commit', '-qm', 'Base');
const base = git('rev-parse', 'HEAD');
fs.writeFileSync(path.join(repo, 'config.js'), 'export const days = 30;\n');
git('commit', '-qam', 'Expire new links');
const dir = path.join(repo, '.git', 'review', 'main');
fs.mkdirSync(dir, { recursive: true });
const pkg = path.join(dir, 'main.md');
const storePath = path.join(dir, 'main-comments.json');
const journalPath = path.join(dir, 'main-agent.jsonl');
const OLD = 'New links keep the old wording for now.';
const NEW = 'New links carry the new wording from today.';
const packageWith = (sentence) => `---\nrange: ${base}..${git('rev-parse', 'HEAD')}\n---\n
## Lifetime

${sentence}

:::diff config.js L1-1
`;
fs.writeFileSync(pkg, packageWith(OLD));
const sent = { author: 'user', body: 'Which wording?', ts: Date.now() - 60_000, turn: 1, quote: 'the old wording' };
fs.writeFileSync(storePath, JSON.stringify({ version: 1, turn: 1, threads: [{
  id: 'quote',
  anchor: { path: '(note 2)', side: '', line: '', snippet: 'the old wording', context: OLD, wholeBlock: false, heading: '' },
  anchor_status: 'ok',
  messages: [sent],
}] }));

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(fn, message, timeout = 20_000) {
  const until = Date.now() + timeout;
  let last;
  while (Date.now() < until) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(100);
  }
  throw new Error(`${message}: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}
const thread = () => JSON.parse(fs.readFileSync(storePath, 'utf8')).threads[0];
const app = await launchElectron({
  executablePath: require('electron'),
  args: ['--no-sandbox', `--user-data-dir=${path.join(tmp, 'userdata')}`, APP_DIR],
  env: { ...process.env, AGENT_TERM_START_CWD: repo, AGENT_STREAM_HUB_URL: '/', TMUX: '', STY: '', ZELLIJ: '' },
  timeout: 45_000,
});
try {
  const page = await app.firstWindow();
  await page.waitForSelector('.xterm-helper-textarea');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 900));
  await sleep(1000);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type(`echo review://${pkg}`);
  await page.keyboard.press('Enter');
  await sleep(700);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url'));
  await page.waitForSelector('.vb-shell.vb-web.open');
  const inReview = code => app.evaluate(({ webContents }, code) => {
    const guest = webContents.getAllWebContents().find(w => w.getType() === 'webview'
      && /[/\\]review[/\\]main[/\\]main\.html(?:$|[?#])/.test(w.getURL()));
    return guest ? guest.executeJavaScript(code) : null;
  }, code);
  // Where the thread's card is: whether it reads lost, and the note it sits in.
  const card = () => inReview(`(() => {
    const c = document.querySelector('[data-rv-tid="quote"]');
    if (!c) return null;
    const region = c.closest('[data-path]');
    const q = c.querySelector('.rv-mquote');
    return {
      lost: !!c.querySelector('.rv-lost'),
      region: region ? region.getAttribute('data-path') : null,
      text: region ? region.textContent : '',
      quote: q ? q.textContent : null,
      struck: q ? Array.from(q.querySelectorAll('del')).map(d => d.textContent).join('|') : null,
      snippetQuote: !!c.querySelector('.rv-qtext'),
    };
  })()`);

  const placed = await waitFor(async () => { const c = await card(); return c && !c.lost && c; }, 'the thread did not show on its quote');
  assert.equal(placed.region, '(note 2)', 'the fixture anchors the paragraph under the heading');
  assert.ok(placed.text.includes(OLD));
  assert.equal(placed.quote, null, 'words that still read need no quote');
  console.log('PASS the thread opens on its quote');

  // The agent rewrites the sentence: the quote is gone from the page.
  fs.writeFileSync(pkg, packageWith(NEW));
  const lost = await waitFor(async () => { const c = await card(); return c && c.lost && c; }, 'the rewritten quote did not read lost');
  assert.equal(thread().anchor_status, 'lost');
  assert.equal(lost.quote, 'the old wording', 'the message says what it was about');
  assert.equal(lost.struck, '', 'nothing struck while nothing took its place');
  assert.equal(lost.snippetQuote, false, 'the anchor\'s quote is not said twice');
  console.log('PASS a rewritten quote reads lost, the message quoting it');

  // It repoints, as journal.py writes it: the anchor's fields and no status.
  fs.appendFileSync(journalPath, JSON.stringify({
    thread: 'quote', anchor: { snippet: 'the new wording', context: NEW }, ts: Date.now(), turn: 1,
  }) + '\n');
  const back = await waitFor(async () => { const c = await card(); return c && !c.lost && c; },
    'the repointed thread still reads lost');
  assert.equal(back.region, '(note 2)');
  assert.ok(back.text.includes(NEW));
  const stored = thread();
  assert.equal(stored.anchor_status, 'ok');
  assert.equal(stored.anchor.snippet, 'the new wording');
  assert.equal(stored.anchor.context, NEW);
  assert.equal(stored.anchor.path, '(note 2)');
  assert.deepEqual(stored.messages, [sent], 'a verdict touches the anchor alone');
  assert.equal(back.quote, 'the old wording', 'the message still quotes the words it was about');
  assert.equal(back.struck, 'old', 'the word gone is struck');
  console.log('PASS a repoint in the journal places the thread on its new quote, and the store takes it');
} finally {
  await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
}
