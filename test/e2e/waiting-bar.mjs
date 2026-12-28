// What waits to be sent, in the one bar on screen that counts it
// (src/waiting-bar.js): a document's or a review's, as pages or beside the
// terminal, with the comments on the terminal in it; and the row at the top of the
// terminal while neither is on screen (src/terminal-row.js). Each offers Send, To prompt and Discard for all of
// what it counts, and Discard asks before it takes back more than one.
//
//   node test/e2e/waiting-bar.mjs            both
//   node test/e2e/waiting-bar.mjs document   (or review)
//
// AGENT_TERM_SHOTS=<dir>: a picture of each bar.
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
const SHOTS = process.env.AGENT_TERM_SHOTS || '';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, fn, timeout = 15_000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(80);
  }
  throw new Error(`${what}: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}

async function withApp(name, run) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-wait-')));
  const repo = path.join(tmp, 'r');
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'e2e');
  git('config', 'user.email', 'e2e@example.invalid');
  // The runbooks a send looks for, vendored where the host looks first.
  const kit = path.join(repo, 'ai', 'agent-threads');
  for (const file of ['code/produce-review.md', 'doc/produce-doc.md', 'doc/discuss-doc.md']) {
    fs.mkdirSync(path.dirname(path.join(kit, file)), { recursive: true });
    fs.writeFileSync(path.join(kit, file), '# stub\n');
  }
  const app = await launchElectron({
    executablePath: require('electron'),
    // --disable-gpu: the terminal's rows as text (electron.mjs).
    args: ['--no-sandbox', '--disable-gpu', `--user-data-dir=${path.join(tmp, 'userdata')}`, APP_DIR],
    env: { ...process.env, AGENT_TERM_START_CWD: repo, AGENT_STREAM_HUB_URL: '/', TMUX: '', STY: '', ZELLIJ: '' },
    timeout: 45_000,
  });
  try {
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.waitForSelector('.xterm-helper-textarea');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1600, 900));
    await sleep(800);
    if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
    const send = (channel, ...args) => app.evaluate(({ BrowserWindow }, [channel, args]) => BrowserWindow.getAllWindows()[0].webContents.send(channel, ...args), [channel, args]);
    const type = async (line) => {
      await page.locator('.xterm-helper-textarea').focus();
      await page.keyboard.type(line);
      await page.keyboard.press('Enter');
      await sleep(600);
    };
    let shots = 0;
    const shot = async (what) => {
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      await sleep(900); // the page and the rows are painted a frame or two after they are laid out
      const b64 = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
      shots += 1;
      fs.writeFileSync(path.join(SHOTS, `${name}-${shots}-${what}.png`), Buffer.from(b64, 'base64'));
    };
    // A bar's buttons as they are on screen; [] when it is not.
    const BARS = {
      view: '.md-full-view-bar .at-waiting', // with the terminal in the view
      pages: '.vb-shell.open .vb-bar .at-waiting',
      terminal: '.at-terminal-row-controls .terminal-comment-footer',
    };
    const buttons = (bar) => page.evaluate((selector) => {
      const el = [...document.querySelectorAll(selector)].find((one) => {
        const box = one.getBoundingClientRect();
        return box.width > 0 && one.contains(document.elementFromPoint(box.left + 4, box.top + box.height / 2));
      });
      if (!el) return [];
      const edge = window.innerWidth;
      return [...el.querySelectorAll('button')].filter((b) => b.getClientRects().length).map((b) => {
        const box = b.getBoundingClientRect();
        const cut = box.left < 0 || box.right > edge + 0.5 || b.scrollWidth > b.clientWidth + 1;
        return b.textContent + (b.disabled ? ' (off)' : '') + (cut ? ' (cut)' : '');
      });
    }, BARS[bar]);
    const offers = (bar, words, off = false) => until(`the ${bar} bar does not say "${words}"`, async () => {
      const got = await buttons(bar);
      return got.join('|') === [words, 'Send', 'To prompt', off ? 'Discard (off)' : 'Discard'].join('|') || (() => { throw new Error(JSON.stringify(got)); })();
    });
    const gone = (bar) => until(`the ${bar} bar still counts something`, async () => (await buttons(bar)).length === 0);
    const press = async (bar, label) => page.locator(`${BARS[bar]} button:visible`, { hasText: label }).first().click();
    const discardAll = async (bar, n) => {
      await press(bar, 'Discard');
      await until(`the ${bar} bar did not ask`, async () => (await buttons(bar)).at(-1) === `Discard all ${n}?`);
      await shot(`${bar}-asks`);
      await sleep(450); // no double click
      await press(bar, 'Discard');
    };
    // A comment on a word of the terminal, home or beside a view, left waiting.
    const noteOnTerminal = async (nth, words, away) => {
      const at = await until('no row of the output is on screen', () => page.evaluate((nth) => {
        const beside = [...document.querySelectorAll('.at-terminal-side .at-terminal-text')].flatMap((side) => [...side.children]);
        const rows = (beside.length ? beside : [...document.querySelectorAll('.xterm-rows > div')])
          .filter((r) => /^line \d+ of the output/.test(r.textContent) && r.getClientRects().length);
        const row = rows[nth % rows.length];
        if (!row) return null;
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const i = n.textContent.indexOf('output');
          if (i < 0) continue;
          range.setStart(n, i); range.setEnd(n, i + 6);
          const box = range.getBoundingClientRect();
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        }
        return null;
      }, nth));
      await page.mouse.dblclick(at.x, at.y);
      await page.waitForSelector('.terminal-comment-selection-hint');
      await page.keyboard.type(words);
      await page.waitForSelector('.terminal-comment-bubble textarea');
      await page.mouse.click(away.x, away.y);
      await page.waitForSelector('.terminal-comment-bubble', { state: 'detached' });
    };
    await type('for i in $(seq 1 70); do echo "line $i of the output says word$i here"; done');
    await run({ app, page, repo, git, send, type, shot, buttons, offers, gone, press, discardAll, noteOnTerminal });
    assert.deepEqual(errors, []);
  } finally {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
}

const TESTS = {
  document: ({ app, page, repo, send, type, shot, buttons, offers, gone, press, discardAll, noteOnTerminal }) => (async () => {
    const DOC = path.join(repo, 'notes.md');
    const STORE = path.join(repo, '.agent-threads', 'notes-comments.json');
    fs.writeFileSync(DOC, ['# Notes', '', ...Array.from({ length: 30 }, (_, i) => [`Paragraph ${i + 1} of the notes, long enough to wrap onto a second line of the page at this measure.`, '']).flat()].join('\n'));
    const kept = () => { try { return JSON.parse(fs.readFileSync(STORE, 'utf8')).threads.map((t) => t.messages[0].body); } catch { return []; } };
    await type(`echo ${DOC}`);
    await send('open-recent-viewer-url');
    await page.waitForSelector('.md-column-focus .md-viewer-body h1');
    await sleep(1200);
    const paragraph = (n) => until(`paragraph ${n} is not on screen`, () => page.evaluate((n) => {
      for (const el of document.querySelectorAll('.md-viewer-body p')) {
        if (!el.textContent.startsWith(`Paragraph ${n} `)) continue;
        const box = el.getBoundingClientRect();
        const at = { x: box.left + 120, y: box.top + 10 };
        const hit = document.elementFromPoint(at.x, at.y);
        if (hit && el.contains(hit)) return at;
      }
      return null;
    }, n));
    // The last one on screen, however tall the window is on this display: a click there
    // leaves a comment that is being written on another.
    const elsewhere = async () => {
      for (let n = 30; n > 4; n -= 1) {
        const at = await page.evaluate((n) => [...document.querySelectorAll('.md-viewer-body p')].map((el) => ({ el, box: el.getBoundingClientRect() }))
          .filter(({ el, box }) => el.textContent.startsWith(`Paragraph ${n} `) && el.contains(document.elementFromPoint(box.left + 120, box.top + 10)))
          .map(({ box }) => ({ x: box.left + 120, y: box.top + 10 }))[0], n);
        if (at) return at;
      }
      throw new Error('no paragraph after the fourth is on screen');
    };
    const note = async (n, words) => {
      const at = await paragraph(n);
      await page.mouse.click(at.x, at.y);
      await sleep(150);
      await page.keyboard.type(words);
      await page.waitForSelector('.md-comment-card textarea');
      const off = await elsewhere();
      await page.mouse.click(off.x, off.y);
      await page.waitForSelector('.md-comment-card', { state: 'detached' });
      await page.keyboard.press('Escape');
    };

    await note(2, 'first note');
    await offers('view', '1 comment');
    await note(4, 'second note');
    await offers('view', '2 comments');
    await noteOnTerminal(3, 'on a line', await elsewhere());
    await page.keyboard.press('Escape');
    await offers('view', '2 comments · 1 on the terminal');
    await until('the drafts were not written', () => kept().length === 2);
    await shot('view');
    console.log('PASS beside the terminal the bar counts a document\'s and the terminal\'s, with all three buttons');

    await showPages(app, page);
    await offers('pages', '2 comments · 1 on the terminal');
    assert.equal(await page.locator('.terminal-comment-footer').count(), 0, 'one bar counts them');
    await shot('pages');
    // The count's press flashes the next one, round and round.
    const flashed = () => page.evaluate(() => {
      const el = [...document.querySelectorAll('.md-viewer-body')].map((one) => one.querySelector('.md-queued-comment-mark.md-landing-pulse')).find(Boolean);
      return el ? el.textContent : '';
    });
    await press('pages', 'comment');
    const first = await until('the count\'s press showed nothing', flashed);
    await page.evaluate(() => document.querySelectorAll('.md-landing-pulse').forEach((el) => el.classList.remove('md-landing-pulse')));
    await press('pages', 'comment');
    const second = await until('its second press showed nothing', flashed);
    assert.deepEqual([first, second].sort(), ['first note', 'second note']);
    // Then the terminal's, which the pages at full are over: the split shows it.
    await press('pages', 'comment');
    await page.waitForSelector('.terminal-comment-bubble textarea');
    assert.equal(await page.locator('.terminal-comment-bubble textarea').inputValue(), 'on a line');
    assert.equal(await page.locator('.vb-shell.open.vb-full').count(), 0, 'the pages went up to the split');
    const under = await page.evaluate(() => document.querySelector('.terminal-comment-bubble').getBoundingClientRect().top
      - document.querySelector('.vb-shell.open').getBoundingClientRect().bottom);
    assert.ok(under >= 0, `its composer is ${under} px under the pages`);
    // That the terminal's output is held is said over the terminal, in the middle and
    // over whole rows, and not in the bar.
    const held = () => page.evaluate(() => [...document.querySelectorAll('.at-paused')].filter((el) => el.getClientRects().length).map((el) => {
      const at = el.getBoundingClientRect(); const row = document.querySelector('.at-terminal-row').getBoundingClientRect(); const text = document.querySelector('.xterm-screen').getBoundingClientRect();
      const rows = (row.bottom - text.top) / (text.height / document.querySelectorAll('.xterm-rows > div').length);
      return { says: el.innerText, middle: Math.abs((at.left + at.right) / 2 - innerWidth / 2) < 2, inRow: at.top >= row.top && at.bottom <= row.bottom,
        underPages: Math.abs(row.top - document.querySelector('.vb-shell.open').getBoundingClientRect().bottom) < 1, whole: Math.abs(rows - Math.round(rows)) < 0.03 };
    }));
    assert.deepEqual(await until('it is not said', async () => { const now = await held(); return now.length && now; }),
      [{ says: 'Output paused — Esc, right-click or click here to resume', middle: true, inRow: true, underPages: true, whole: true }]);
    await shot('pages-to-terminal');
    // Its Send takes the document's too, as beside the terminal.
    assert.ok(await page.locator('.terminal-comment-bubble button', { hasText: 'Send all (3)' }).count(), 'its composer counts all');
    await page.locator('.terminal-comment-bubble textarea').press('Escape');
    await page.waitForSelector('.terminal-comment-bubble', { state: 'detached' });
    if ((await held()).length) await page.locator('.at-paused').click();
    await until('the output goes on', async () => !(await held()).length);
    console.log('PASS the pages have the same bar, and its count goes through all of it');

    await offers('pages', '2 comments · 1 on the terminal'); // in the split now
    await shot('split');
    // The document rolled up: the terminal's are in a row over its first ones, whole
    // ones, with the document's counted too, and the title over it is as it was.
    await send('viewer-shortcut', 'toggle');
    await offers('terminal', '1 comment · 2 in notes.md');
    const layout = () => page.evaluate(() => {
      const at = (selector) => document.querySelector(selector).getBoundingClientRect();
      const row = at('.at-terminal-row'); const text = at('.xterm-screen'); const rolled = at('.vb-shell.hidden'); const buttons = at('.at-terminal-row-controls');
      const cell = text.height / document.querySelectorAll('.xterm-rows > div').length;
      const title = document.querySelector('.at-chrome-text');
      return {
        rows: Math.round((row.bottom - text.top) / cell * 100) / 100,
        gap: Math.round(row.top - at('.at-chrome').bottom),
        inside: buttons.top >= row.top && buttons.bottom <= row.bottom,
        together: Math.abs(rolled.top - row.top) < 1 && Math.abs(rolled.bottom - row.bottom) < 1,
        titleCut: title.scrollWidth > title.clientWidth + 1,
        text: getComputedStyle(document.querySelector('.at-terminal-row-controls button')).fontSize,
      };
    });
    const is = await layout();
    assert.ok(Number.isInteger(is.rows) && is.rows >= 1 && is.rows <= 2, `it covers whole rows: ${JSON.stringify(is)}`);
    assert.ok(is.inside && is.together && !is.titleCut, `in one row with the rolled-up document's bar: ${JSON.stringify(is)}`);
    const cut = () => page.evaluate(() => [...document.querySelectorAll('.at-waiting, .at-paused')].filter((el) => el.getClientRects().length).filter((el) => {
      const frame = el.getBoundingClientRect(); // its line is one pixel around it
      const bar = el.closest('.at-terminal-row-controls, .md-full-view-bar, .vb-bar').getBoundingClientRect();
      return frame.top - 1 < bar.top || frame.bottom + 1 > bar.bottom;
    }).length);
    assert.equal(await cut(), 0, 'the frame around it is whole');
    await shot('terminal');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 600));
    await sleep(500);
    await offers('terminal', '1 comment · 2 in notes.md');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1600, 900));
    await sleep(500);
    // Its ✕ is beside the buttons, and a press left of them brings the document back.
    const [close, discard] = await page.evaluate(() => ['.vb-shell.hidden .vb-close', '.at-terminal-row-controls .at-waiting-discard']
      .map((selector) => document.querySelector(selector).getBoundingClientRect().toJSON()));
    assert.ok(close.left >= discard.right, `the ✕ is clear of Discard: ${JSON.stringify([close.left, discard.right])}`);
    const ground = await page.locator('.at-terminal-row').boundingBox();
    await page.mouse.move(400, ground.y + ground.height / 2);
    await sleep(500);
    const [said, controls] = await page.evaluate(() => ['.vb-shell.hidden .vb-hover-hint', '.at-terminal-row-controls .at-waiting']
      .map((selector) => { const el = document.querySelector(selector); return { text: el.textContent, ...el.getBoundingClientRect().toJSON() }; }));
    assert.ok(said.text && said.width > 0 && said.left < 200 && said.right < controls.left, `what the bar says under the pointer is clear of the buttons: ${JSON.stringify([said, controls.left])}`);
    await shot('terminal-hover');
    await page.mouse.click(400, ground.y + ground.height / 2);
    await page.waitForSelector('.vb-shell.open');
    console.log('PASS with no document on screen the terminal\'s are in a row of its own, one with the rolled-up document\'s bar');
    await sleep(900);
    if (await page.locator('.md-column-focus').count()) await showPages(app, page);
    await offers('pages', '2 comments · 1 on the terminal');
    await discardAll('pages', 3);
    await gone('pages');
    await until('the discarded drafts are still in the store', () => kept().length === 0);
    assert.equal(await page.locator('.terminal-comment-footer').count(), 0);
    await send('viewer-shortcut', 'toggle');
    await sleep(600);
    assert.deepEqual(await buttons('terminal'), [], 'the terminal\'s went too');
    console.log('PASS Discard in the pages takes all it counts, and asks first');

    // Everything at once, an open composer's words with it.
    await send('viewer-shortcut', 'toggle');
    await page.waitForSelector('.md-column-focus .md-viewer-body h1');
    await sleep(900);
    await shot('columns-again');
    await note(3, 'third note');
    await noteOnTerminal(5, 'another line', await elsewhere());
    await page.keyboard.press('Escape');
    await offers('view', '1 comment · 1 on the terminal');
    const at = await paragraph(5);
    await page.mouse.click(at.x, at.y);
    await sleep(150);
    await page.keyboard.type('still typing');
    await page.waitForSelector('.md-comment-card textarea');
    assert.ok(await page.locator('.md-comment-card button', { hasText: 'Send all (3)' }).count(), 'its Send counts the terminal\'s too');
    await discardAll('view', 3);
    await gone('view');
    assert.equal(await page.locator('.md-comment-card').count(), 0, 'the open composer is gone');
    assert.equal(await page.locator('.md-queued-comment-mark').count(), 0);
    await until('a discarded draft is still in the store', () => kept().length === 0);
    console.log('PASS beside the terminal Discard takes both, and what is being typed');
  })(),

  review: ({ app, page, repo, git, send, type, shot, buttons, offers, gone, press, discardAll, noteOnTerminal }) => (async () => {
    fs.writeFileSync(path.join(repo, 'limits.py'), ['def limit():', '    window = 60', '    return window', ''].join('\n'));
    git('add', '.'); git('commit', '-qm', 'Base');
    const base = git('rev-parse', 'HEAD');
    fs.writeFileSync(path.join(repo, 'limits.py'), ['def limit():', '    window = 30', '    burst = 2', '    return window * burst', ''].join('\n'));
    git('commit', '-qam', 'Count per session');
    const dir = path.join(repo, '.git', 'review', 'main');
    fs.mkdirSync(dir, { recursive: true });
    const STORE = path.join(dir, 'main-comments.json');
    fs.writeFileSync(path.join(dir, 'main.md'), `---\nrange: ${base}..${git('rev-parse', 'HEAD')}\n---\n
## The limit

The limit is counted per session now.

:::diff limits.py L1-4

## [unconfirmed] Decision: a burst of two

Two requests over the limit are let through before any is refused.
`);
    // One the agent had in an earlier session: it can be sent again, not taken back.
    fs.writeFileSync(STORE, JSON.stringify({ version: 1, turn: 1, threads: [
      { id: 'had', anchor: { path: 'limits.py', side: 'new', line: '3', snippet: 'burst = 2' }, anchor_status: 'ok', messages: [{ author: 'user', body: 'Is two enough?', ts: Date.now() - 60_000, turn: 1 }] },
    ] }));
    const kept = () => JSON.parse(fs.readFileSync(STORE, 'utf8')).threads.map((t) => t.messages.map((m) => m.body).join(' / '));
    const inReview = (code) => app.evaluate(({ webContents }, code) => {
      const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview' && /main\.html(?:$|[?#])/.test(w.getURL()));
      return guest ? guest.executeJavaScript(code) : null;
    }, code);
    const comment = async (line, words) => {
      await inReview(`(() => {
        document.querySelector('td.ln[data-side="new"][data-line="${line}"]').click();
        const ta = document.querySelector('.rv-compose-row textarea');
        ta.value = ${JSON.stringify(words)};
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('h2').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        return 1;
      })()`);
      await until(`"${words}" was not kept`, () => kept().includes(words));
    };
    const followUp = async (words) => {
      await inReview(`(() => {
        const card = document.querySelector('.rv-thread[data-rv-tid="had"]');
        const row = card.querySelector('.rv-waiting-head'); if (row) row.click();
        document.querySelector('.rv-thread[data-rv-tid="had"] [data-act="comment"]').click();
        const ta = document.querySelector('.rv-replybox textarea');
        ta.value = ${JSON.stringify(words)};
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('h2').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        return 1;
      })()`);
      await until(`"${words}" was not kept`, () => kept().some((t) => t.endsWith(words)));
    };
    const acts = (id) => inReview(`[...document.querySelectorAll('.rv-thread[data-rv-tid="${id}"] .rv-thread-actions button')].map((b) => b.textContent)`);

    await type(`echo review://${path.join(dir, 'main.md')}`);
    await send('open-recent-viewer-url');
    await page.waitForSelector('.vb-shell.vb-web.open', { timeout: 30_000 });
    await until('the review did not draw', () => inReview('!!document.querySelector(\'[data-rv-tid="had"]\')'), 30_000);
    await until('the review is not beside the terminal', () => page.evaluate(() => !!document.querySelector('.web-column-view')), 30_000);
    await sleep(900);
    await offers('view', '1 comment', true); // and no decision that is still to be confirmed
    console.log('PASS what the agent had in an earlier session can be sent again, not taken back');

    await comment(2, 'Why thirty?');
    await followUp('Or three?');
    assert.deepEqual((await acts('had')).at(-1), 'Discard', 'a follow-up not sent can be taken back from its card');
    await noteOnTerminal(3, 'on a line', await page.evaluate(() => {
      const box = document.querySelector('.web-column-view webview').getBoundingClientRect();
      return { x: box.left + 40, y: box.bottom - 60 };
    }));
    await offers('view', '1 comment · 1 reply · 1 on the terminal');
    await until('a card\'s Send does not count the terminal\'s', async () => (await acts('had')).includes('Send all (3)'));
    await shot('view');
    // A small window: nothing cut.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 600));
    await offers('view', '1 comment · 1 reply · 1 on the terminal');
    await press('view', 'Discard');
    await until('Discard all 3? does not fit', async () => (await buttons('view')).join() === '1 comment · 1 reply · 1 on the terminal,Send,To prompt,Discard all 3?');
    await shot('small');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1600, 900));
    await showPages(app, page);
    await offers('pages', '1 comment · 1 reply · 1 on the terminal');
    await shot('pages');
    console.log('PASS a review\'s two bars say the same, with all three buttons');

    await inReview('document.querySelector(\'.rv-thread[data-rv-tid="had"] [data-act="discard"]\').click(); 1');
    await until('the follow-up was not taken back', () => kept().includes('Is two enough?'));
    assert.deepEqual(kept().sort(), ['Is two enough?', 'Why thirty?'], 'the rest of its thread stays');
    await comment(4, 'And this?');
    await followUp('Or four?');
    await offers('pages', '2 comments · 1 reply · 1 on the terminal');
    await discardAll('pages', 4);
    await offers('pages', '1 comment', true);
    assert.deepEqual(kept(), ['Is two enough?'], 'what the agent has stays');
    console.log('PASS Discard takes back everything not sent, and nothing the agent has');

    // What waits is handed to the prompt from the pages' bar.
    await comment(2, 'Why thirty?');
    await offers('pages', '2 comments');
    await app.evaluate(({ ipcMain }) => {
      const real = ipcMain._invokeHandlers.get('rv-send-to-agent');
      globalThis.__sends = [];
      ipcMain.removeHandler('rv-send-to-agent');
      ipcMain.handle('rv-send-to-agent', (event, ask) => { globalThis.__sends.push(!!ask.toPrompt); return real(event, ask); });
    });
    await press('pages', 'To prompt');
    await until('To prompt sent nothing', () => app.evaluate(() => globalThis.__sends.join() === 'true'));
    console.log('PASS and To prompt puts it in the prompt');
    void buttons; void gone;
  })(),
};

const asked = process.argv[2];
for (const [name, run] of Object.entries(TESTS)) if (!asked || asked === name) await withApp(name, run);
console.log('PASS');
