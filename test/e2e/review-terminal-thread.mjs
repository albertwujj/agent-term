// End-to-end: a review thread the agent talks about in the terminal.
//
// As a document's (md-terminal-thread.mjs): a thread a Send hands over is
// given a number (src/thread-ref-index.js), written on it in the review's
// store and recorded at the review's link. The agent talks in the terminal
// under the thread's reference alone on a line (`anchor:1`,
// src/thread-ref.js), and replies in the thread with the way there. Beside
// the page, what follows the reference is at full contrast until the reader
// presses or types in the page (src/ref-line-light.js). From then the two
// lead to one another: the card's row, "In the terminal", marks the
// reference in the terminal beside the page; and the reference in the
// terminal shows the card in the review, opening the review where it is not
// up.
//
// Nothing of main's is stubbed: the send, the store, the numbering, the
// journal's merge and the lookup are the app's. The shell runs `cat` while
// the comment is sent; the agent's side is written here, as an agent
// writes it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchElectron } from './electron.mjs';
import { pressViewBar } from './view-switch.mjs';

const require = createRequire(import.meta.url);
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHOTS = process.env.AT_SHOTS || '';
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-rvref-')));
const repo = path.join(tmp, 'r');
fs.mkdirSync(repo);
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'e2e');
git('config', 'user.email', 'e2e@example.invalid');
const lines = (n, word) => Array.from({ length: n }, (_, i) => `    ${word}_${i} = ${i}`);
fs.writeFileSync(path.join(repo, 'limits.py'), ['def limit(tenant):', ...lines(40, 'a'), '    window = 60', '    return window', ''].join('\n'));
git('add', '.');
git('commit', '-qm', 'Base');
const base = git('rev-parse', 'HEAD');
fs.writeFileSync(path.join(repo, 'limits.py'), ['def limit(tenant):', ...lines(40, 'b'), '    window = 30', '    return window', ''].join('\n'));
git('commit', '-qam', 'Count per session');
fs.mkdirSync(path.join(repo, 'ai', 'agent-threads', 'code'), { recursive: true });
fs.writeFileSync(path.join(repo, 'ai', 'agent-threads', 'code', 'produce-review.md'), '# produce review (stub)\n');
const dir = path.join(repo, '.git', 'review', 'main');
fs.mkdirSync(dir, { recursive: true });
const pkg = path.join(dir, 'main.md');
fs.writeFileSync(pkg, `---\nrange: ${base}..${git('rev-parse', 'HEAD')}\n---\n
## The limit

The limit is counted per session now, over a shorter window.

:::diff limits.py L1-44
`);
const STORE = path.join(dir, 'main-comments.json');
const JOURNAL = path.join(dir, 'main-agent.jsonl');
// A comment on the window's line, not sent yet.
fs.writeFileSync(STORE, JSON.stringify({ version: 1, turn: 0, threads: [
  { id: 'on-window', anchor: { path: 'limits.py', side: 'new', line: '42', snippet: '    window = 30' }, anchor_status: 'ok',
    messages: [{ author: 'user', body: 'Why thirty?', ts: Date.now() - 60_000 }] },
] }));
const journal = (event) => fs.appendFileSync(JOURNAL, `${JSON.stringify({ ts: Date.now(), turn: 1, ...event })}\n`);
const readStore = () => JSON.parse(fs.readFileSync(STORE, 'utf8'));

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
  const typeAtHome = async (line) => {
    await page.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type(line);
    await page.keyboard.press('Enter');
    await sleep(700);
  };
  const inReview = (code) => app.evaluate(({ webContents }, code) => {
    const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview'
      && /[/\\]review[/\\]main[/\\]main\.html(?:$|[?#])/.test(w.getURL()));
    return guest ? guest.executeJavaScript(code) : null;
  }, code);
  // The card and its row to the terminal, in the page.
  const card = () => inReview(`(() => {
    const el = document.querySelector('.rv-thread[data-rv-tid="on-window"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const via = el.querySelector('.rv-via');
    return {
      classes: el.className,
      pulsed: el.classList.contains('rv-pulse'),
      inSight: r.top >= 0 && r.bottom <= innerHeight,
      messages: [...el.querySelectorAll('.rv-msg')].map((m) => m.textContent),
      via: via ? { text: via.textContent, waiting: via.classList.contains('rv-via-waiting'), disabled: via.disabled } : null,
      toast: [...document.querySelectorAll('body > div')].map((d) => d.textContent).filter((t) => /anchor:\\d+ is/.test(t)),
    };
  })()`);
  const state = () => page.evaluate(() => {
    const shell = document.querySelector('.vb-shell.vb-web');
    const content = shell && shell.querySelector('.vb-content');
    const active = document.activeElement;
    return {
      column: !!content && content.classList.contains('web-column-view') && content.matches(':popover-open'),
      open: !!shell && shell.classList.contains('open'),
      hidden: !!shell && shell.classList.contains('hidden'),
      docked: !!document.querySelector('.at-terminal-side.right'),
      // The terminal's sides at full contrast, and what calls them so.
      awake: !!document.querySelector('.at-terminal-side.right.awake'),
      // Lit from a reference line, and the veil over what comes before it.
      lit: !!document.querySelector('.at-terminal-side.right.lit'),
      veil: (() => { const v = document.querySelector('.at-terminal-side.right.lit:not(.awake) .at-terminal-veil'); if (!v || !v.getClientRects().length) return null; const r = v.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; })(),
      calledBy: ((document.querySelector('.at-terminal-side.right') || {}).dataset || {}).calledBy || '',
      count: (() => { const c = content && content.querySelector('.md-full-view-pending:not([hidden]) .md-full-view-count'); return c ? c.textContent : ''; })(),
      keyboard: !active ? '' : active.tagName === 'WEBVIEW' ? 'page' : active.closest('.xterm') ? 'terminal' : active.tagName,
      // The reference marked in the terminal, in the rows the dock draws or
      // the terminal's own.
      marked: document.querySelectorAll('.at-terminal-side .at-terminal-text mark.find.current, #terminal .terminal-thread-ref-shown').length,
    };
  });
  // Where `words` are drawn in the terminal, last one first: a row the dock
  // draws, or one of the terminal's own in sight.
  const inTerminal = (words) => page.evaluate((words) => {
    const rows = [
      ...document.querySelectorAll('.at-terminal-side .at-terminal-body .at-terminal-text > div'),
      ...document.querySelectorAll('#terminal .xterm-rows > div'),
    ].filter((r) => r.textContent.includes(words) && r.getClientRects().length).filter((r) => {
      const b = r.getBoundingClientRect();
      const at = document.elementFromPoint(b.left + 2, b.top + b.height / 2);
      return !!at && (r.contains(at) || at.closest('#terminal'));
    });
    const row = rows[rows.length - 1];
    if (!row) return null;
    const at = row.textContent.indexOf(words) + Math.floor(words.length / 2);
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    let seen = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (seen + node.length > at) {
        const range = document.createRange();
        range.setStart(node, at - seen);
        range.setEnd(node, at - seen + 1);
        const r = range.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, drawn: !!row.closest('.at-terminal-text') };
      }
      seen += node.length;
    }
    return null;
  }, words);

  // --- the review, in the three columns ---
  await typeAtHome(`echo review://${pkg}`);
  await send('open-recent-viewer-url');
  await page.waitForSelector('.vb-shell.vb-web.open', { timeout: 30_000 });
  await waitFor(() => card(), 'the review did not draw its thread', 30_000);
  // A review opens in the three columns, the keyboard left where it was,
  // in the terminal. The reader goes to the page, as the chord takes them.
  await waitFor(async () => { const x = await state(); return x.column && x.docked && x; }, 'the review did not open in the three columns', 20_000);
  await sleep(600);
  await send('viewer-shortcut', 'toggle');
  await sleep(1500);

  // --- a Send numbers the thread, and records it at the review ---
  await page.evaluate(() => window.pty.write('cat > /dev/null\r'));
  await sleep(500);
  await page.locator('.vb-content .md-full-view-send').click();
  await waitFor(() => readStore().threads[0].ref, 'the Send gave the thread no number');
  assert.equal(readStore().threads[0].ref, 1, 'the thread has the first number of the app\'s counter');
  const refs = process.env.AGENT_TERM_THREAD_REFS_DIR;
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(refs, '1.json'), 'utf8')), { doc: `review://${pkg}`, thread: 'on-window' },
    'the number names the review\'s link and the thread');
  await waitFor(async () => { const c = await card(); return c && /rv-waiting/.test(c.classes) && c; }, 'the sent thread does not wait on the agent');
  await page.evaluate(() => window.pty.write('\r\x04'));
  await sleep(500);
  console.log('PASS a Send numbers the review\'s thread and records it at the review');

  // --- the agent talks in the terminal, under the thread's reference ---
  let s = await waitFor(async () => { const x = await state(); return !x.awake && !x.lit && x; }, 'the sides are not quiet before the agent writes');
  await page.evaluate(() => window.pty.write('R=anchor; clear; echo "Worked your comment. One question:"; echo; echo "$R:1"; echo; echo "Thirty seconds, or thirty requests?"\r'));
  s = await waitFor(async () => { const x = await state(); return x.lit && x.veil && x; }, 'the reference alone on a line does not light the terminal');
  assert.ok(!s.awake, 'the sides are not woken whole');
  const refRow = await inTerminal('anchor:1');
  const question = await inTerminal('Thirty seconds, or thirty requests?');
  assert.ok(refRow && refRow.y < s.veil.bottom, `the reference stays faint, under the veil (${JSON.stringify([refRow, s.veil])})`);
  assert.ok(question && question.y > s.veil.bottom, `what follows it is at full contrast (${JSON.stringify([question, s.veil])})`);
  journal({ thread: 'on-window', via: 'terminal' });
  let c = await waitFor(async () => { const x = await card(); return x && x.via && x; }, 'the card does not say the matter is in the terminal');
  assert.deepEqual(c.messages, ['YouWhy thirty?', 'AgentIn the terminal'], 'the agent\'s message is the way there, no words said twice');
  assert.ok(/rv-answered/.test(c.classes), `the card is answered (${c.classes})`);
  assert.equal((await state()).count, '', 'nothing waits on the reader in the bar');
  await shot('01-lit-from-reference');
  console.log('PASS the reference line lights the terminal from it, and the card is the way there');

  // --- a wheel in the page leaves the light; a press puts it out ---
  await inReview('window.dispatchEvent(new WheelEvent("wheel", { deltaY: 40 })); 1');
  await sleep(500);
  assert.ok((await state()).lit, 'a wheel in the page leaves the light');
  await inReview('window.dispatchEvent(new PointerEvent("pointerdown")); 1');
  s = await waitFor(async () => { const x = await state(); return !x.lit && x; }, 'a press in the page does not put the light out');
  assert.ok(!s.awake, 'the sides are faint again');
  await shot('01b-faint-again');
  console.log('PASS a press in the page puts the light out');

  // --- from the card to the terminal ---
  await inReview('document.querySelector(\'.rv-thread[data-rv-tid="on-window"] .rv-via\').click()');
  s = await waitFor(async () => { const x = await state(); return x.marked > 0 && x; }, 'the reference is not marked in the terminal');
  assert.ok(s.awake && s.calledBy === 'ref', `the sides are awake for the mark (${s.calledBy})`);
  // A press in the page takes the mark, as beside a document.
  await inReview('window.dispatchEvent(new PointerEvent("pointerdown")); 1');
  s = await waitFor(async () => { const x = await state(); return x.marked === 0 && x.calledBy === '' && x; }, 'a press in the page does not take the mark');
  await inReview('document.querySelector(\'.rv-thread[data-rv-tid="on-window"] .rv-via\').click()');
  s = await waitFor(async () => { const x = await state(); return x.marked > 0 && x; }, 'the reference is not marked again');
  await shot('02-marked');
  console.log('PASS the card\'s row marks the reference in the terminal');

  // --- from the reference to the card ---
  await inReview('scrollTo(0, 0); 1');
  await sleep(300);
  let ref = await waitFor(() => inTerminal('anchor:1'), 'the reference is not in sight in the terminal');
  await page.mouse.click(ref.x, ref.y);
  c = await waitFor(async () => { const x = await card(); return x && x.pulsed && x.inSight && x; }, 'a press on the reference does not show the card');
  s = await state();
  assert.equal(s.keyboard, 'terminal', 'the keyboard stays in the terminal');
  await shot('03-card-shown');
  console.log('PASS a press on the reference shows the card in the review');

  // --- from the terminal alone: the review comes back on the card ---
  await pressViewBar(page);
  await waitFor(async () => { const x = await state(); return !x.column && x && !x.docked; }, 'the view did not go for the terminal alone');
  await inReview('scrollTo(0, 0); 1');
  await sleep(900);
  ref = await waitFor(() => inTerminal('anchor:1'), 'the reference is not in the terminal\'s own rows');
  assert.ok(!ref.drawn, 'it is in the terminal\'s own rows');
  await page.mouse.click(ref.x, ref.y);
  s = await waitFor(async () => { const x = await state(); return x.column && x.docked && x; }, 'the review did not come back in the three columns', 15_000);
  c = await waitFor(async () => { const x = await card(); return x && x.pulsed && x.inSight && x; }, 'the card is not shown');
  await sleep(1800); // past the time the page keeps a place
  c = await card();
  assert.ok(c.inSight, 'the card stays in sight as the page settles');
  assert.equal((await state()).keyboard, 'terminal', 'the keyboard stays in the terminal');
  await shot('04-from-terminal-alone');
  console.log('PASS from the terminal alone, the reference brings the review back on the card');

  // --- the review closed: the reference opens it ---
  await page.evaluate(() => document.querySelector('.vb-shell.vb-web .vb-close, .vb-shell.vb-web [title^="Close"]').click());
  await waitFor(async () => { const x = await state(); return !x.open && !x.hidden && x; }, 'the review did not close', 10_000);
  await sleep(900);
  ref = await waitFor(() => inTerminal('anchor:1'), 'the reference is not in the terminal');
  await page.mouse.click(ref.x, ref.y);
  await waitFor(async () => { const x = await state(); return x.open && x; }, 'the reference did not open the review', 30_000);
  c = await waitFor(async () => { const x = await card(); return x && x.pulsed && x.inSight && x; }, 'the reopened review does not show the card', 30_000);
  await waitFor(async () => { const x = await state(); return x.column && x.docked && x; }, 'the reopened review is not in the three columns', 15_000);
  await shot('05-reopened');
  console.log('PASS the reference opens a closed review on the card, in the three columns');

  // --- from the band's page: the card's row opens the three columns ---
  const toPages = async () => {
    await page.locator('.vb-content .md-full-view-pages').click();
    await waitFor(async () => { const x = await state(); return !x.column && x.open && !x.docked && x; }, 'the view did not go to the band\'s page');
    await sleep(1200);
  };
  await toPages();
  await inReview('document.querySelector(\'.rv-thread[data-rv-tid="on-window"] .rv-via\').click()');
  s = await waitFor(async () => { const x = await state(); return x.column && x.docked && x.marked > 0 && x; },
    'from the band\'s page the row does not open the three columns with the reference marked beside them', 15_000);
  assert.ok(s.awake && s.calledBy === 'ref', `the sides are awake for the mark (${s.calledBy})`);
  await sleep(1800); // past the time the page keeps a place
  c = await card();
  assert.ok(c.inSight, 'the card is in sight in the columns');
  await shot('06-row-from-the-page');
  console.log('PASS from the band\'s page, the card\'s row opens the three columns on the card, its reference marked beside them');

  // --- the band's page at its split size: the reference opens the columns ---
  await toPages();
  await send('viewer-shortcut', 'size');
  await waitFor(() => page.evaluate(() => !document.querySelector('.vb-shell.vb-web.vb-full')), 'the band did not go to its split size');
  // The band covers the top of the terminal: the agent's latest words are
  // at its foot, as they are when it is talking.
  await page.evaluate(() => window.pty.write('for i in $(seq 40); do echo; done; echo "$R:1"\r'));
  await sleep(900);
  ref = await waitFor(() => inTerminal('anchor:1'), 'the reference is not in sight under the band');
  assert.ok(!ref.drawn, 'it is in the terminal\'s own rows');
  await page.mouse.click(ref.x, ref.y);
  s = await waitFor(async () => { const x = await state(); return x.column && x.docked && x; }, 'a press on the reference does not open the three columns', 15_000);
  c = await waitFor(async () => { const x = await card(); return x && x.pulsed && x.inSight && x; }, 'the card is not shown in the columns');
  assert.equal((await state()).keyboard, 'terminal', 'the keyboard stays in the terminal');
  await shot('07-reference-from-the-split');
  console.log('PASS with the band\'s page at its split size, the reference opens the three columns on the card');

  // --- the passage gone: the row says so ---
  await page.evaluate(() => window.pty.write('clear\r'));
  await sleep(800);
  await inReview('document.querySelector(\'.rv-thread[data-rv-tid="on-window"] .rv-via\').click()');
  await waitFor(async () => { const x = await card(); return x && x.toast.some((t) => t.includes('anchor:1 is not in the terminal\'s output')) && x; },
    'output that is gone is not said to be gone');

  // --- settled there: the outcome is the thread's, after the way there ---
  journal({ thread: 'on-window', body: 'Thirty seconds; the comment says so now.' });
  await inReview('(() => { const h = document.querySelector(\'.rv-thread[data-rv-tid="on-window"] .rv-resolved-head\'); if (h) h.click(); return 1; })()');
  c = await waitFor(async () => { const x = await card(); return x && x.messages.length === 3 && x; }, 'the outcome is not on the thread');
  assert.deepEqual(c.messages, ['YouWhy thirty?', 'AgentIn the terminal', 'AgentThirty seconds; the comment says so now.']);
  assert.equal((await state()).count, '', 'nothing waits on the reader');
  console.log('PASS settled, the outcome follows the way there');

  // --- the reply first: the row waits for what it leads to ---
  // The user asks again, and the agent, at work, writes the reply with the
  // way there before it prints what it says (the order is its own). The
  // page cannot see the terminal: the window tells it what it knows
  // (rv-passages), as main tells the window that the agent is at work.
  const rows = () => inReview(`[...document.querySelectorAll('.rv-thread[data-rv-tid="on-window"] .rv-via')]
    .map((via) => (via.disabled ? 'off ' : 'on ') + via.textContent + (via.classList.contains('rv-via-waiting') ? ' (waiting)' : ''))`);
  const untilRows = (want, what) => waitFor(async () => { const got = await rows(); return got && got.join('|') === want.join('|'); }, what);
  {
    const store = readStore();
    store.turn = (store.turn || 1) + 1;
    store.threads[0].messages.push({ author: 'user', body: 'And per tenant?', ts: Date.now(), turn: store.turn });
    fs.writeFileSync(STORE, JSON.stringify(store));
  }
  await send('chrome-state', { cli: 'agent', isWorking: true, isAtWork: true });
  await sleep(200);
  journal({ thread: 'on-window', via: 'terminal', turn: 2 });
  await send('rv-comments-changed').catch(() => {});
  await inReview('(() => { const h = document.querySelector(\'.rv-thread[data-rv-tid="on-window"] .rv-resolved-head\'); if (h) h.click(); return 1; })()');
  await untilRows(['on In the terminal', 'off Coming in the terminal (waiting)'], 'the new reply does not wait for its passage, or the earlier one lost its way');
  await inReview('document.querySelectorAll(\'.rv-thread[data-rv-tid="on-window"] .rv-via\')[1].click()');
  await sleep(300);
  assert.equal((await card()).toast.length, 0, 'a press on the waiting row says nothing: the row has said it');
  await page.evaluate(() => window.pty.write('R=anchor; echo; echo "$R:1"; echo; echo "Per tenant: each has its own thirty."\r'));
  await untilRows(['on In the terminal', 'on In the terminal'], 'printed, the row is not the way there');
  await send('chrome-state', { cli: 'agent', isWorking: false, isAtWork: false });
  console.log('PASS a reply written before its passage waits for it, and is the way there once it is printed');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('PASS review-terminal-thread');
} finally {
  await app.close();
}
