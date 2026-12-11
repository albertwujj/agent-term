// End-to-end: a document thread the agent takes to the terminal.
//
// A comment sent from the viewer is given a number (src/thread-ref-index.js),
// written on its thread in the document's store. An agent that talks about
// it in the terminal starts with the thread's reference alone on a line
// (`anchor:1`, src/thread-ref.js), and replies in the thread with the way
// there (`"via": "terminal"`). Beside the column, what follows the reference
// is at full contrast while the rest of the terminal stays faint, until the
// reader presses or types in the page (src/ref-line-light.js). From then the
// two lead to one another: the thread's row in the document, "In the
// terminal", goes to the passage, scrolling the terminal to it when it is
// out of sight, and marks the reference there until the next press or key;
// and the reference in the terminal's rows, drawn beside the column or its
// own, is a link that shows the thread in its document, with the keyboard
// left in the terminal.
//
// Nothing of main's is stubbed: the send, the store, the numbering, the
// journal's merge and the lookup are the app's. The shell runs `cat` while
// the comment is sent, so the pointer the app pastes for the agent is typed
// at nothing; the agent's side is written here, as an agent writes it.
import assert from 'node:assert/strict';
import { launchElectron } from './electron.mjs';
import { pressViewBar } from './view-switch.mjs';
import fs from 'node:fs';
import os from 'node:os';
import * as path from 'node:path';
import * as url from 'node:url';

const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const ELECTRON_BIN = process.platform === 'darwin'
  ? path.join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  : path.join(APP_DIR, 'node_modules/electron/dist/electron');
const SHOTS = process.env.AT_SHOTS || '';

// A document of its own, with the runbook a send asks for beside it and no
// store yet.
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-thread-')));
const DOC = path.join(ROOT, 'plan.md');
const STORE = path.join(ROOT, '.agent-threads', 'plan-comments.json');
const JOURNAL = path.join(ROOT, '.agent-threads', 'plan-agent.jsonl');
const para = (i) => `Paragraph ${i} of the plan, with enough words in it to wrap onto a second and a third line of the page at this measure, so that a block has some height to be put in the middle of a screen.`;
fs.writeFileSync(DOC, ['# Launch plan', '', ...Array.from({ length: 30 }, (_, k) => [para(k + 1), '']).flat(), 'The end.'].join('\n'));
fs.mkdirSync(path.join(ROOT, 'agent-threads', 'md'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'agent-threads', 'md', 'user-intent.md'), '# A runbook for the test\n');

const app = await launchElectron({ executablePath: ELECTRON_BIN, args: ['--no-sandbox', APP_DIR], timeout: 45_000 });
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.xterm-helper-textarea');
  await page.waitForTimeout(1200);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1600, height: 900 });
  const send = (channel, ...args) => app.evaluate(({ BrowserWindow }, [channel, args]) => BrowserWindow.getAllWindows()[0].webContents.send(channel, ...args), [channel, args]);
  const toggleChord = () => send('viewer-shortcut', 'toggle');
  const shot = async (name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };

  await page.locator('.xterm-helper-textarea').focus();
  await page.waitForTimeout(800);
  await page.keyboard.type(`echo ${DOC}`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  await send('open-recent-viewer-url');
  await page.waitForSelector('.vb-shell.vb-md.open .md-viewer-body h1');
  await page.waitForTimeout(800);
  const beside = await page.evaluate(() => {
    const el = [...document.querySelectorAll('.primary .md-viewer-body p')].find((b) => b.textContent.trim().startsWith('Paragraph 3 ') && b.getClientRects().length);
    const r = el.getBoundingClientRect();
    return { x: r.left - 12, y: r.top + 14 };
  });
  await page.mouse.dblclick(beside.x, beside.y);
  await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'));
  await page.waitForSelector('.at-terminal-side.left.ready');
  await page.waitForTimeout(2200);

  const state = () => page.evaluate(() => {
    const box = (el) => { if (!el || !el.getClientRects().length) return null; const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
    const inside = (a, b) => !!a && !!b && a.top >= b.top - 1 && a.bottom <= b.bottom + 1 && a.left >= b.left - 1 && a.right <= b.right + 1;
    const pending = document.querySelector('.md-full-view-pending');
    const active = document.activeElement;
    const pane = document.querySelector('.primary .md-page-viewport');
    const row = document.querySelector('.primary [data-md-keep-key^="thread:"]');
    const via = document.querySelector('.primary .md-thread-via');
    // The reference being shown, wherever it is drawn: in the rows the dock
    // draws, or in the terminal's own that are in sight.
    const win = document.querySelector('.at-terminal-dock-rows') || document.querySelector('#terminal');
    const shown = [
      ...[...document.querySelectorAll('.at-terminal-side .at-terminal-body .at-terminal-text mark.find.current')].map((m) => ({ text: m.textContent, box: box(m), side: box(m.closest('.at-terminal-side')) })),
      ...[...document.querySelectorAll('#terminal .terminal-thread-ref-shown')].map((m) => ({ text: '', box: box(m), side: box(win) })),
    ].filter((m) => inside(m.box, m.side));
    return {
      column: document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'),
      rolledUp: document.querySelector('.vb-shell.vb-md').classList.contains('hidden'),
      docked: !!document.querySelector('.at-terminal-side.right'),
      // The terminal's sides at full contrast, and what calls them so.
      awake: !!document.querySelector('.at-terminal-side.right.awake'),
      // Lit from a reference line: the rows after it at full contrast, the
      // rest under the veil.
      lit: !!document.querySelector('.at-terminal-side.right.lit'),
      veil: box(document.querySelector('.at-terminal-side.right.lit:not(.awake) .at-terminal-veil')),
      calledBy: ((document.querySelector('.at-terminal-side.right') || {}).dataset || {}).calledBy || '',
      count: pending && !pending.hidden ? pending.querySelector('.md-full-view-count').textContent : '',
      keyboard: active ? (active.closest('#terminal') ? 'terminal' : (active.closest('.md-viewer-scroll') ? 'view' : active.tagName)) : 'none',
      thread: row ? {
        kind: row.classList.contains('md-thread-card') ? 'card' : (row.classList.contains('md-thread-resolved-line') ? 'resolved line' : 'line'),
        messages: [...row.querySelectorAll('.md-thread-msg')].map((m) => m.textContent),
        text: row.textContent,
        flashed: row.classList.contains('md-thread-shown'),
        inSight: inside(box(row), box(pane)),
      } : null,
      via: via ? { tag: via.tagName, text: via.textContent, waiting: via.classList.contains('waiting'), box: box(via) } : null,
      shown,
      toasts: [...document.querySelectorAll('.md-full-view-toast')].map((t) => t.textContent)
        .concat([...document.body.children].filter((el) => el.style && el.style.position === 'fixed' && /anchor:\d+ is/.test(el.textContent)).map((el) => el.textContent)),
      scrollTop: pane ? pane.scrollTop : -1,
    };
  });
  const until = async (test, what, ms = 5000) => {
    const end = Date.now() + ms;
    let s = await state();
    while (!test(s)) {
      if (Date.now() > end) assert.fail(`${what}: ${JSON.stringify(s)}`);
      await page.waitForTimeout(80);
      s = await state();
    }
    return s;
  };
  // Where `words` are drawn in the terminal: in a row the dock draws or one
  // of the terminal's own, whichever is in sight. The last one, as read.
  const inTerminal = (words) => page.evaluate((words) => {
    const win = document.querySelector('.at-terminal-dock-rows');
    const winBox = win ? win.getBoundingClientRect() : null;
    const rows = [
      ...document.querySelectorAll('.at-terminal-side .at-terminal-body .at-terminal-text > div'),
      ...[...document.querySelectorAll('#terminal .xterm-rows > div')].filter((r) => {
        if (!winBox) return true;
        const b = r.getBoundingClientRect();
        return b.top >= winBox.top - 1 && b.bottom <= winBox.bottom + 1;
      }),
    ].filter((r) => r.textContent.includes(words) && r.getClientRects().length);
    const row = rows[rows.length - 1];
    if (!row) return null;
    // The words' own box, from the text nodes they are in.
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
  // The keyboard in the terminal beside the column: the chord moves it
  // there from the document, and back, so it is pressed only from there.
  const toTerminal = async () => {
    if ((await state()).keyboard === 'terminal') return;
    await toggleChord();
    await until((s) => s.keyboard === 'terminal', 'the chord puts the keyboard in the terminal');
  };
  const typeInTerminal = async (line) => {
    await toTerminal();
    await page.keyboard.type(line);
    await page.keyboard.press('Enter');
  };
  const readStore = () => JSON.parse(fs.readFileSync(STORE, 'utf8'));
  const journal = (event) => fs.appendFileSync(JOURNAL, `${JSON.stringify({ ts: Date.now(), turn: 1, ...event })}\n`);

  // --- a comment, sent: its thread has a number ---
  // What the app pastes for the agent goes to `cat`, not to the shell.
  await typeInTerminal('cat > /dev/null');
  await page.waitForTimeout(400);
  const p3 = await page.evaluate(() => {
    const el = [...document.querySelectorAll('.primary .md-viewer-body p')].find((b) => b.textContent.trim().startsWith('Paragraph 3 ') && b.getClientRects().length);
    const r = el.getBoundingClientRect();
    return { x: r.left + 40, y: r.top + 12 };
  });
  await page.mouse.click(p3.x, p3.y);
  await page.waitForTimeout(300);
  await page.keyboard.type('per request, or per session?');
  await page.waitForSelector('.md-comment-card textarea');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
  {
    const end = Date.now() + 6000;
    while (!fs.existsSync(STORE) && Date.now() < end) await page.waitForTimeout(100);
  }
  assert.ok(fs.existsSync(STORE), 'the send wrote the document\'s store');
  const sent = readStore().threads;
  assert.equal(sent.length, 1, 'one thread was sent');
  assert.equal(sent[0].ref, 1, 'and has the first number of this app\'s counter');
  const refs = process.env.AGENT_TERM_THREAD_REFS_DIR;
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(refs, '1.json'), 'utf8')), { doc: DOC, thread: sent[0].id },
    'the number names the document and the thread, in the app\'s record');
  await until((s) => s.thread && s.thread.kind === 'line', 'the sent comment rests under its block, waiting on the agent');
  // Back to the shell.
  // (The paste ends mid-line: a line's end, then the end of input.)
  await toTerminal();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+d');
  await page.waitForTimeout(500);

  // --- the agent talks about the thread in the terminal, under its reference ---
  // The reader back in the document, and the sides quiet, as the agent writes.
  await toggleChord();
  let s = await until((x) => x.keyboard === 'view' && !x.awake && !x.lit, 'the keyboard in the document and the sides quiet');
  // What the agent prints, as a shell prints it: the reference alone on its
  // line, then the question. (`$R` keeps the reference out of the command.)
  await page.evaluate(() => window.pty.write('R=anchor; clear; echo "Worked your comment. One question:"; echo; echo "$R:1"; echo; echo "Per request, or per session? The two read differently."\r'));
  s = await until((x) => x.lit && x.veil, 'the reference alone on a line lights the terminal from it');
  assert.ok(!s.awake, 'the sides are not woken whole');
  const refRow = await inTerminal('anchor:1');
  const question = await inTerminal('Per request, or per session?');
  assert.ok(refRow && refRow.y < s.veil.bottom, `the reference stays faint, under the veil (${JSON.stringify([refRow, s.veil])})`);
  assert.ok(question && question.y > s.veil.bottom, `what follows it is at full contrast (${JSON.stringify([question, s.veil])})`);
  journal({ thread: sent[0].id, via: 'terminal' });
  // Sent from this window, its answer stands as its card until the next Send.
  s = await until((x) => x.thread && x.thread.kind === 'card' && x.via, 'the thread is answered, and stands as its card with the way there');
  assert.equal(s.count, '', 'nothing waits on the reader in the bar');
  await shot('01-lit-from-reference');
  // A wheel over the document is reading on: the light stays.
  await page.mouse.move(p3.x, p3.y);
  await page.mouse.wheel(0, 40);
  await page.waitForTimeout(400);
  assert.ok((await state()).lit, 'a wheel in the page leaves the light');
  // A press in the document is the reader back in it.
  await page.evaluate(() => document.querySelector('.primary [data-md-keep-key^="thread:"]').scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(300);
  // The point on a thread's row or card, in the copy that is really there.
  const onThread = (selector) => page.evaluate((selector) => {
    for (const el of document.querySelectorAll(selector)) {
      const r = el.getBoundingClientRect();
      const x = r.left + 30, y = r.top + Math.min(r.height / 2, 12);
      if (r.width && el.contains(document.elementFromPoint(x, y))) return { x, y };
    }
    return null;
  }, selector);
  const card = await onThread('[data-md-keep-key^="thread:"].md-thread-card .md-thread-msg');
  assert.ok(card, 'the thread\'s card is on the screen');
  await page.mouse.click(card.x, card.y);
  s = await until((x) => !x.lit && x.thread && x.thread.kind === 'resolved line' && /in the terminal/.test(x.thread.text),
    'a press in the page puts the light out; on the card, it folds to its line, which says where');
  const line = await onThread('[data-md-keep-key^="thread:"].md-thread-resolved-line');
  assert.ok(line, 'the thread\'s line is on the screen');
  await page.mouse.click(line.x, line.y);
  s = await until((x) => x.thread && x.thread.kind === 'card', 'and its line opens it again');
  assert.deepEqual(s.thread.messages, ['per request, or per session?', 'agentIn the terminal'], 'the agent\'s message is the way there, with no words said twice');
  assert.equal(s.via.tag, 'BUTTON', 'and is a button');
  await shot('02-faint-again');

  // --- from the document to the passage ---
  await page.mouse.click((s.via.box.left + s.via.box.right) / 2, (s.via.box.top + s.via.box.bottom) / 2);
  s = await until((x) => x.shown.length > 0, 'the reference is marked in the terminal');
  assert.equal(s.thread.kind, 'card', 'the press leaves the card open');
  // The press in the page is the reader back in it; the mark leads there.
  assert.ok(s.awake && s.calledBy === 'ref', `the sides are awake for the mark alone (${s.calledBy})`);
  await shot('02-shown-in-terminal');
  // The mark is not on a timer: the eye comes to the terminal after the press.
  await page.waitForTimeout(3000);
  s = await state();
  assert.ok(s.shown.length > 0, 'the mark stays while nothing is pressed');
  // A wheel over the document leaves it, to read on.
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(300);
  assert.ok((await state()).shown.length > 0, 'and a wheel leaves it');
  assert.ok((await state()).awake, 'and the sides awake with it');

  // The passage out of sight: far up the scrollback. The first key takes the mark.
  await typeInTerminal('for i in $(seq 1 200); do echo "line $i of later output"; done');
  await until((x) => x.shown.length === 0, 'a key takes the mark away');
  await page.waitForTimeout(900);
  assert.equal(await inTerminal('anchor:1'), null, 'later output has pushed the reference out of sight');
  s = await state();
  await page.mouse.click((s.via.box.left + s.via.box.right) / 2, (s.via.box.top + s.via.box.bottom) / 2);
  s = await until((x) => x.shown.length > 0, 'the terminal is scrolled to the reference, and it is marked');
  const where = await inTerminal('anchor:1');
  assert.ok(where, 'the reference is in sight again');
  await shot('03-scrolled-to');

  // --- from the reference to the thread ---
  await page.evaluate(() => { const pane = document.querySelector('.primary .md-page-viewport'); pane.scrollTop = pane.scrollHeight; });
  await page.waitForTimeout(300);
  s = await state();
  assert.ok(!s.thread.inSight, 'the document is scrolled away from the thread');
  assert.ok(s.shown.length > 0, 'the reference is still marked');
  // One press on the marked reference: the mark goes and the link is taken.
  const ref = await inTerminal('anchor:1');
  await page.mouse.click(ref.x, ref.y);
  s = await until((x) => x.thread && x.thread.flashed && x.thread.inSight, 'a press on the reference shows its thread in the document');
  await until((x) => x.shown.length === 0, 'and the press took the mark away', 2000);
  assert.equal(s.keyboard, 'terminal', 'and leaves the keyboard in the terminal');
  assert.ok(s.column, 'in the column');
  await shot('04-shown-in-document');

  // --- from the terminal alone ---
  await pressViewBar(page);
  s = await until((x) => x.rolledUp && !x.docked, 'the column is left for the terminal');
  await page.waitForTimeout(1000);
  const home = await inTerminal('anchor:1');
  assert.ok(home && !home.drawn, 'the reference is in the terminal\'s own rows there');
  await page.mouse.click(home.x, home.y);
  s = await until((x) => x.column && !x.rolledUp && x.thread && x.thread.flashed, 'a press on it brings the column up on the thread', 8000);
  await until((x) => x.docked, 'with the terminal beside it', 8000);
  await page.waitForTimeout(1500);
  s = await state();
  assert.equal(s.keyboard, 'terminal', 'and the keyboard still in the terminal');
  assert.ok(s.thread.inSight, 'the thread is on the screen');
  await shot('05-from-terminal-alone');

  // --- from the two pages: the column opens on the thread, the terminal beside it ---
  await page.locator('.md-full-view-pages').click();
  await until((x) => !x.column && !x.rolledUp && !x.docked, 'the two pages');
  await page.waitForTimeout(1200);
  const paged = await page.evaluate(() => {
    // Both pages hold a copy of every block: the one that is really there.
    for (const el of document.querySelectorAll('button.md-thread-via')) {
      if (!el.getClientRects().length) continue;
      const r = el.getBoundingClientRect();
      const x = (r.left + r.right) / 2;
      const y = (r.top + r.bottom) / 2;
      if (el.contains(document.elementFromPoint(x, y))) return { x, y };
    }
    return null;
  });
  assert.ok(paged, 'the thread\'s way to the terminal is on the pages too');
  await page.mouse.click(paged.x, paged.y);
  s = await until((x) => x.column && !x.rolledUp && x.docked && x.shown.length > 0, 'from the pages the column opens and the reference is marked beside it', 8000);
  await page.waitForTimeout(800);
  s = await state();
  assert.ok(s.thread && s.thread.inSight, 'with the thread in sight in the column');
  await shot('06-from-the-pages');
  const back = await inTerminal('anchor:1');
  await page.mouse.click(back.x, back.y);
  s = await until((x) => x.column && !x.rolledUp && x.thread && x.thread.flashed, 'and the reference beside it shows the thread, in the column', 8000);
  await until((x) => x.docked, 'with the terminal beside it', 8000);
  await page.waitForTimeout(1500);
  s = await state();
  assert.equal(s.keyboard, 'terminal', 'the keyboard in the terminal throughout');

  // --- a number that names nothing here ---
  await typeInTerminal('clear; echo "see $R:999"');
  await page.waitForTimeout(700);
  const none = await inTerminal('anchor:999');
  assert.ok(none, 'another reference is printed');
  await page.mouse.click(none.x, none.y);
  s = await until((x) => x.toasts.some((t) => t.includes('anchor:999 is not a comment sent from this app')), 'a number never issued here is said to be none');

  // --- the passage gone: the row says so ---
  // (`clear` took the scrollback with the screen.)
  s = await state();
  await page.mouse.click((s.via.box.left + s.via.box.right) / 2, (s.via.box.top + s.via.box.bottom) / 2);
  await until((x) => x.toasts.some((t) => t.includes('anchor:1 is not in the terminal\'s output')), 'output that is gone is said to be gone');

  // --- settled there: the outcome is the thread's ---
  // The reader answered at the prompt; the agent shows the change it made
  // under the reference, and records the outcome with the way to it.
  await typeInTerminal('clear; echo "$R:1"; echo; echo "The change, as applied:"; echo "  - per request"; echo "  + per session"');
  journal({ thread: sent[0].id, body: 'Per session; applied.', via: 'terminal' });
  s = await until((x) => x.thread && x.thread.text.includes('Per session; applied.'), 'the outcome is on the thread', 6000);
  assert.equal(s.count, '', 'nothing waits on the reader');
  if (s.thread.kind !== 'card') await page.evaluate(() => document.querySelector('.primary [data-md-keep-key^="thread:"]').click());
  s = await until((x) => x.thread && x.thread.kind === 'card', 'the thread opens');
  assert.deepEqual(s.thread.messages,
    ['per request, or per session?', 'agentIn the terminal', 'agentPer session; applied. In the terminal'],
    'the outcome has the way to what was shown, after its words');
  const ways = await page.evaluate(() => [...document.querySelectorAll('.primary .md-thread-via')].map((el) => {
    const r = el.getBoundingClientRect();
    return { text: el.textContent, x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
  }));
  const shownWay = ways[ways.length - 1];
  await page.mouse.click(shownWay.x, shownWay.y);
  s = await until((x) => x.shown.length > 0, 'a press on it marks the reference in the terminal');
  await shot('07-settled-shown');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('PASS md-terminal-thread');
} finally {
  await app.close();
}
