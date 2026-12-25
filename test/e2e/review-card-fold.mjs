// A review's thread cards fold and mark their words as a document's do
// (markdown-viewer.js): a click anywhere on an answered or waiting card folds
// it to its row, and only an open card on a selection marks its quoted words.
// A card opened from its row to read folds at the next send.
// A whole-block thread marks nothing, so a selection in the same block still
// shows. A thread sent to a previous session's agent and sent again stands
// with the send that took it to this one. Driven with real mouse input.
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
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-review-fold-')));
const repo = path.join(tmp, 'repo');
fs.mkdirSync(repo);
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'e2e');
git('config', 'user.email', 'e2e@example.invalid');
fs.writeFileSync(path.join(repo, 'limits.py'), 'REFILL = None\n');
git('add', '.');
git('commit', '-qm', 'Base');
const base = git('rev-parse', 'HEAD');
fs.writeFileSync(path.join(repo, 'limits.py'), 'REFILL = 10\n');
git('commit', '-qam', 'Set the refill');
fs.mkdirSync(path.join(repo, 'ai', 'agent-threads', 'code'), { recursive: true });
fs.writeFileSync(path.join(repo, 'ai', 'agent-threads', 'code', 'produce-review.md'), '# produce review (stub)\n');
const dir = path.join(repo, '.git', 'review', 'main');
fs.mkdirSync(dir, { recursive: true });
const pkg = path.join(dir, 'main.md');
const storePath = path.join(dir, 'main-comments.json');
const journalPath = path.join(dir, 'main-agent.jsonl');
const PARA = 'The refill rate defaults to ten per second, which sheds a flood before it reaches auth.';
const RETRY = 'Three retries, then the caller sees the error.';
fs.writeFileSync(pkg, `---\nrange: ${base}..${git('rev-parse', 'HEAD')}\n---\n
## Refill

${PARA}

${RETRY}

:::diff limits.py L1-1
`);
const now = Date.now();
const anchor = (snippet, wholeBlock, context = PARA) => ({ path: '(note 1)', side: '', line: '', snippet, context, wholeBlock, heading: '' });
fs.writeFileSync(storePath, JSON.stringify({ version: 1, turn: 1, threads: [
  // Answered before this session: each rests as its row.
  { id: 'whole', anchor: anchor(PARA, true), anchor_status: 'ok',
    messages: [{ author: 'user', body: 'Is ten enough?', ts: now - 90_000, turn: 1 }] },
  { id: 'sel', anchor: anchor('ten per second', false), anchor_status: 'ok',
    messages: [{ author: 'user', body: 'Why ten?', ts: now - 80_000, turn: 1 }] },
  // A comment not sent yet: its card stands, with Send.
  { id: 'wait', anchor: anchor('sheds a flood', false), anchor_status: 'ok',
    messages: [{ author: 'user', body: 'Sheds how?', ts: now - 70_000 }] },
  // Sent to the previous session's agent, which never answered: this
  // session offers its Send again.
  { id: 'old', anchor: anchor(RETRY, true, RETRY), anchor_status: 'ok',
    messages: [{ author: 'user', body: 'Why three?', ts: now - 100_000, turn: 1 }] },
] }, null, 2));
fs.writeFileSync(journalPath, [
  { thread: 'whole', body: 'It holds at peak.', ts: now - 60_000, turn: 1 },
  { thread: 'sel', body: 'Peak load is eight.', ts: now - 60_000, turn: 1 },
].map(e => JSON.stringify(e)).join('\n') + '\n');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(fn, message) {
  const until = Date.now() + 15_000;
  let last;
  while (Date.now() < until) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(100);
  }
  throw new Error(`${message}: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}

const { REVIEW_POLL_MS } = require('../../src/review-sync');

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
  // A real click at the middle of `selector` inside thread `id`'s element.
  const click = async (id, selector) => {
    const pt = await inReview(`(() => {
      const card = document.querySelector('.rv-thread[data-rv-tid="${id}"]');
      const el = ${selector ? `card.querySelector(${JSON.stringify(selector)})` : 'card'};
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + Math.min(r.width / 2, 40)), y: Math.round(r.top + r.height / 2) };
    })()`);
    await app.evaluate(({ webContents }, pt) => {
      const guest = webContents.getAllWebContents().find(w => w.getType() === 'webview');
      guest.sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
      guest.sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    }, pt);
    await sleep(250);
  };
  const folded = id => inReview(`document.querySelector('.rv-thread[data-rv-tid="${id}"]').classList.contains('rv-collapsed')`);
  const marked = () => inReview(`[...(CSS.highlights.get('cu-anchor') || [])].map(r => r.toString()).sort()`);

  await waitFor(() => inReview(`document.querySelectorAll('.rv-thread').length === 4`), 'threads not placed');
  assert.equal(await inReview(`!!document.querySelector('.rv-thread[data-rv-tid="old"] [data-act=send]')`), true, 'the previous session\'s thread offers no Send');
  assert.deepEqual([await folded('whole'), await folded('sel'), await folded('wait')], [true, true, false]);
  assert.deepEqual(await marked(), ['sheds a flood'], 'only the open card on a selection marks its words');
  console.log('PASS a folded row marks nothing, an open card marks its own words');

  await click('whole', '.rv-resolved-head');
  assert.equal(await folded('whole'), false, 'the row did not open');
  assert.equal(await inReview(`!!document.querySelector('.rv-thread[data-rv-tid="whole"] [data-act=collapse]')`), false, 'the corner fold button is gone');
  assert.deepEqual(await marked(), ['sheds a flood'], 'a whole-block card marked its block');
  console.log('PASS a whole-block card marks nothing, so the selection beside it still shows');

  await click('sel', '.rv-resolved-head');
  assert.deepEqual(await marked(), ['sheds a flood', 'ten per second']);
  await click('sel', '.rv-msg.rv-agent');
  assert.equal(await folded('sel'), true, 'a click on the card did not fold it');
  assert.deepEqual(await marked(), ['sheds a flood']);
  console.log('PASS a click anywhere on an answered card folds it, and its mark goes with it');

  // Its words are still to send, and Send is the reader's next move, so the
  // card stays.
  await click('wait', '.rv-msg');
  assert.equal(await folded('wait'), false, 'a card holding words to send folded');
  assert.equal(await inReview(`document.querySelector('.rv-thread[data-rv-tid="wait"]').classList.contains('rv-foldable')`), false);
  console.log('PASS a card with words still to send does not fold');

  await click('wait', '[data-act=send]');
  await waitFor(() => inReview(`document.querySelector('.rv-thread[data-rv-tid="wait"]').classList.contains('rv-waiting')`), 'send did not seal the card');
  assert.equal(await folded('wait'), false, 'the latest send\'s card should stand');
  const old = () => inReview(`(() => { const c = document.querySelector('.rv-thread[data-rv-tid="old"]');
    return c.classList.contains('rv-waiting') ? (c.classList.contains('rv-collapsed') ? 'row' : 'card') : 'other'; })()`);
  assert.equal(await old(), 'card', 'the thread this send took to the new agent folded as old');
  console.log('PASS a thread sent again to this session\'s agent stands with that send');
  // The card opened from its row to read is behind the send, as an answer
  // read in the round before it is.
  assert.equal(await folded('whole'), true, 'the card opened by hand stayed open through the send');
  console.log('PASS the send folds the card opened by hand');
  await click('wait', '.rv-msg');
  assert.equal(await folded('wait'), true, 'a click on the waiting card did not fold it');
  assert.equal(await inReview(`!!document.querySelector('.rv-thread[data-rv-tid="wait"] .rv-waiting-head')`), true);
  assert.deepEqual(await marked(), []);
  await click('wait', '.rv-waiting-head');
  assert.equal(await folded('wait'), false, 'the waiting row did not open');
  console.log('PASS a waiting card folds to its sent row by hand and opens again');

  await click('whole', '.rv-resolved-head');
  await click('whole', '[data-act=comment]');
  assert.equal(await inReview(`!!document.querySelector('.rv-thread[data-rv-tid="whole"] .rv-replybox textarea')`), true, 'Comment opened no reply');
  assert.equal(await folded('whole'), false, 'Comment folded the card');
  await click('whole', '.rv-msg');
  assert.equal(await inReview(`!!document.querySelector('.rv-replybox')`), false, 'the click did not close the empty reply');
  assert.equal(await folded('whole'), false, 'the click that closed the reply also folded the card');
  await click('whole', '.rv-msg');
  assert.equal(await folded('whole'), true);
  console.log('PASS a click that closes the card\'s reply only closes it');

  // A waiting card folded by hand opens on the agent's answer, which is
  // new; folded again, the answer stays folded until a follow-up.
  await click('wait', '.rv-msg');
  assert.equal(await folded('wait'), true);
  const turn = JSON.parse(fs.readFileSync(storePath, 'utf8')).turn;
  fs.appendFileSync(journalPath, JSON.stringify({ thread: 'wait', body: 'It drops past the bucket.', ts: Date.now(), turn }) + '\n');
  await waitFor(() => inReview(`(() => { const c = document.querySelector('.rv-thread[data-rv-tid="wait"]');
    return c.classList.contains('rv-answered') && !c.classList.contains('rv-collapsed'); })()`), 'the answer stayed folded');
  await click('wait', '.rv-msg.rv-agent');
  assert.equal(await folded('wait'), true, 'the fresh answer did not fold');
  fs.appendFileSync(journalPath, JSON.stringify({ thread: 'wait', body: 'And it logs the drop.', ts: Date.now(), turn }) + '\n');
  // Past the app's next look at the journal. A folded card does not hold its
  // words, so that this one had come is seen once it is open.
  await sleep(REVIEW_POLL_MS + 1500);
  assert.equal(await folded('wait'), true, 'a second word in the same round opened a folded answer');
  await click('wait', '.rv-resolved-head');
  assert.match(await inReview(`document.querySelector('.rv-thread[data-rv-tid="wait"]').textContent`), /logs the drop/,
    'the second word had not arrived, so the fold was not tested');
  console.log('PASS a fold holds for its round: the answer to a waiting card opens it, more of the answer does not');

  // The next send makes it old: it folds with the others that send left behind.
  await click('whole', '.rv-resolved-head');
  await click('whole', '[data-act=comment]');
  await inReview(`document.querySelector('.rv-thread[data-rv-tid="whole"] .rv-replybox textarea').value = 'And at twice the peak?'`);
  await click('whole', '.rv-replybox .cu-primary');
  await waitFor(() => inReview(`document.querySelector('.rv-thread[data-rv-tid="whole"]').classList.contains('rv-waiting')`), 'the follow-up was not sent');
  assert.equal(await old(), 'row', 'a later send left the thread standing');
  console.log('PASS a later send folds it, as it folds the rest of an earlier send');
} finally {
  await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
}
