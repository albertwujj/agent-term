// End-to-end: commenting on the terminal's output from the markdown viewer's
// three columns.
//
// Beside the column most of what is shown of the terminal is rows drawn from
// its buffer (src/terminal-dock.js). What is picked out in them is the
// terminal's own selection: a drag in the scrollback on the left picks out
// whole words, a pill by it says a key comments on it, and the key opens the
// terminal's composer, all drawn over the view. A comment set aside is a
// mark on its passage and a count in the view's bar, whose press opens it
// again and whose Send sends it; with a comment waiting in the document the
// one Send takes both, in one message. A selection made while output is
// arriving holds the output, which the bar says at its end under the
// terminal's last rows, with the way to let it go; Esc in the terminal lets
// it go too, and so does turning to the document. A drag runs on from the
// left side into the terminal's own rows on the right. Under a table alone
// the terminal's own rows are commented on the same way, in the same bar.
import assert from 'node:assert/strict';
import { launchElectron } from './electron.mjs';
import * as path from 'node:path';
import * as url from 'node:url';

const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const ELECTRON_BIN = process.platform === 'darwin'
  ? path.join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  : path.join(APP_DIR, 'node_modules/electron/dist/electron');
const DOC = path.join(APP_DIR, 'test/fixtures/md-viewer-test.md');
const SHOTS = process.env.AT_SHOTS || '';

const para = (i) => `Paragraph ${i} of the plan, with enough words in it to wrap onto a second and a third line of the page at this measure, so that a block has some height to be put in the middle of a screen.`;
const table = ['| Service | Owner | Status |', '| --- | --- | --- |', ...Array.from({ length: 12 }, (_, r) => `| svc-${r + 1} | team-${r % 5} | ${r % 3 ? 'Ready' : 'Planned'} |`), ''];
const source = ['# Reading plan', '', ...Array.from({ length: 30 }, (_, k) => [para(k + 1), '', ...(k === 5 ? table : [])]).flat(), 'The end.'].join('\n');

// --disable-gpu: the terminal's rows as text (electron.mjs).
const app = await launchElectron({ executablePath: ELECTRON_BIN, args: ['--no-sandbox', '--disable-gpu', APP_DIR], timeout: 45_000 });
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.xterm-helper-textarea');
  await page.waitForTimeout(1200);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  // Room for both sides: the scrollback on the left, the terminal on the right.
  await page.setViewportSize({ width: 1800, height: 900 }); // wide enough for a line of the output in a side, in Linux's fonts too
  await app.evaluate(({ ipcMain }, [doc, source]) => {
    globalThis.__store = { version: 1, turn: 0, threads: [] };
    globalThis.__threads = []; // what a Send of the document's sent: the payloads
    globalThis.__inline = []; // what a Send of the terminal's own sent: { body, opts }
    const file = () => ({ success: true, path: doc, content: source, mtimeMs: 1, size: source.length });
    for (const [channel, handler] of [
      ['read-markdown-file', file],
      ['stat-markdown-file', file],
      // A draft written as it rests stays on the page: this stub store holds none.
      ['md-sync-drafts', () => ({ success: true, ids: {} })],
      ['md-read-threads', () => ({ success: true, data: globalThis.__store })],
      ['md-runbook-preflight', () => ({ runbook: '/stub/agent-threads/md/user-intent.md' })],
      ['md-add-threads', (_event, payload) => {
        globalThis.__threads.push(payload);
        const s = globalThis.__store;
        globalThis.__store = { ...s, turn: s.turn + 1, threads: s.threads.concat(payload.threads.map((t, i) => ({
          id: `t-${s.turn + 1}-${i}`, anchor: t.anchor, anchor_status: 'ok',
          messages: [{ author: 'user', body: t.body, ts: Date.now(), turn: s.turn + 1 }],
        }))) };
        return { success: true, data: globalThis.__store };
      }],
      ['submit-inline-comment', (_event, body, opts) => { globalThis.__inline.push({ body: String(body), opts: opts || {} }); return { success: true }; }],
    ]) {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, handler);
    }
  }, [DOC, source]);
  const send = (channel, ...args) => app.evaluate(({ BrowserWindow }, [channel, args]) => BrowserWindow.getAllWindows()[0].webContents.send(channel, ...args), [channel, args]);
  const toggleChord = () => send('viewer-shortcut', 'toggle');
  const shot = async (name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
  const inline = () => app.evaluate(() => globalThis.__inline.slice());
  const threads = () => app.evaluate(() => globalThis.__threads.slice());

  await page.locator('.xterm-helper-textarea').focus();
  await page.waitForTimeout(800);
  await page.keyboard.type(`echo ${DOC}`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  await send('open-recent-viewer-url');
  await page.waitForSelector('.vb-shell.vb-md.open .md-viewer-body h1');
  await page.waitForTimeout(800);
  // The column, on the third paragraph.
  const beside = await page.evaluate(() => {
    const el = [...document.querySelectorAll('.primary .md-viewer-body p')].find((b) => b.textContent.trim().startsWith('Paragraph 3 ') && b.getClientRects().length);
    const r = el.getBoundingClientRect();
    return { x: r.left - 12, y: r.top + 14 };
  });
  await page.mouse.dblclick(beside.x, beside.y);
  await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'));
  await page.waitForSelector('.at-terminal-side.left.ready');
  await page.waitForTimeout(2200);

  // --- the view as it is ---
  // A drawn row holding `words` on a side: where it is, and its cell.
  const drawnRow = (words, sideName = 'left') => page.evaluate(([words, sideName]) => {
    const side = document.querySelector(`.at-terminal-side.${sideName}`);
    const text = side && side.querySelector('.at-terminal-body .at-terminal-text');
    const row = text ? [...text.children].find((r) => r.textContent.includes(words)) : null;
    if (!row) return null;
    const r = row.getBoundingClientRect();
    return { left: r.left, top: r.top, height: r.height, cell: parseFloat(text.style.getPropertyValue('--at-cell-w')), text: row.textContent, at: row.textContent.indexOf(words) };
  }, [words, sideName]);
  const cell = (row, col) => ({ x: row.left + (col + 0.5) * row.cell, y: row.top + row.height / 2 });
  const state = () => page.evaluate(() => {
    const box = (el) => { if (!el || !el.getClientRects().length) return null; const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
    // What is drawn is what a point on it finds: over the view, not under it.
    const onTop = (el) => {
      const r = box(el);
      if (!r) return false;
      const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
      return !!hit && (hit === el || el.contains(hit));
    };
    const hint = document.querySelector('.terminal-comment-selection-hint');
    const bubble = document.querySelector('.terminal-comment-bubble');
    const paused = document.querySelector('.at-paused');
    const pending = document.querySelector('.md-full-view-pending');
    const active = document.activeElement;
    const rowsOf = (name) => { const side = document.querySelector(`.at-terminal-side.${name}`); return side ? [...side.querySelectorAll('.at-terminal-body .at-terminal-text > div')].map((r) => r.textContent) : []; };
    return {
      marks: [...document.querySelectorAll('.at-terminal-side .at-terminal-body .at-terminal-text mark.sel')].map((m) => m.textContent),
      // A passage's highlight wherever it is drawn: in the drawn rows, or in
      // the terminal's own that its window shows.
      markBoxes: [
        ...document.querySelectorAll('.at-terminal-side .at-terminal-body .at-terminal-text mark.sel'),
        ...[...document.querySelectorAll('#terminal .terminal-comment-mark')].filter((m) => {
          const win = document.querySelector('.at-terminal-dock-rows');
          const r = m.getBoundingClientRect();
          const w = win && win.getBoundingClientRect();
          return w && r.height > 0 && r.top >= w.top - 1 && r.bottom <= w.bottom + 1;
        }),
      ].map((m) => ({ ...box(m), side: box(m.closest('.at-terminal-side')) })),
      // The pill takes no pointer, so no point finds it: it is over the view
      // when it is in the top layer, where the view is.
      hint: hint ? { text: hint.textContent, box: box(hint), onTop: hint.matches(':popover-open') } : null,
      bubble: bubble ? { box: box(bubble), onTop: onTop(bubble), value: bubble.querySelector('textarea').value, send: bubble.querySelector('.cu-primary').textContent.trim() } : null,
      paused: paused && paused.getClientRects().length ? paused.innerText : '',
      pausedBox: box(paused),
      count: pending && !pending.hidden ? pending.querySelector('.md-full-view-count').textContent : '',
      send: !!pending && !pending.hidden && !pending.querySelector('.md-full-view-send').hidden,
      footer: !!document.querySelector('.terminal-comment-footer'),
      left: rowsOf('left'),
      leftBox: box(document.querySelector('.at-terminal-side.left')),
      rightBox: box(document.querySelector('.at-terminal-side.right')),
      rowsTop: (box(document.querySelector('.at-terminal-side.right .at-terminal-text > div') || document.querySelector('.at-terminal-dock-rows')) || {}).top,
      live: [...document.querySelectorAll('#terminal .xterm-rows > div')].map((r) => r.textContent),
      liveBox: box(document.querySelector('.at-terminal-dock-rows')),
      toast: [...document.querySelectorAll('.md-full-view-toast')].map((t) => t.textContent).join(' | '),
      keyboard: active ? (active.closest('#terminal') ? 'terminal' : (active.closest('.terminal-comment-bubble') ? 'composer' : (active.closest('.md-viewer-scroll') ? 'view' : active.tagName))) : 'none',
      column: document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'),
    };
  });
  const until = async (test, what, ms = 4000) => {
    const end = Date.now() + ms;
    let s = await state();
    while (!test(s)) {
      if (Date.now() > end) assert.fail(`${what}: ${JSON.stringify({ ...s, left: s.left.length, live: s.live.length })}`);
      await page.waitForTimeout(80);
      s = await state();
    }
    return s;
  };
  // The nth row from the top of the left side that matches, as drawnRow
  // gives it, and the number it carries.
  const leftRow = async (pattern, nth = 0) => {
    const texts = (await state()).left.filter((text) => pattern.test(text));
    assert.ok(texts.length > nth, `the left side shows ${nth + 1} rows of ${pattern}: ${texts.length}`);
    const row = await drawnRow(texts[nth].trimEnd());
    return { ...row, n: Number(/(\d+)/.exec(row.text)[1]) };
  };
  const OUTPUT = /^line \d+ of the output/;
  const STREAM = /^tick \d+ of the stream/;
  const drag = async (from, to) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.up();
  };
  const docPoint = (words) => page.evaluate((words) => {
    const el = [...document.querySelectorAll('.primary .md-viewer-body p')].find((b) => b.textContent.trim().startsWith(words) && b.getClientRects().length);
    const r = el.getBoundingClientRect();
    return { x: r.left + 40, y: r.top + 12 };
  }, words);

  // What an agent wrote, enough for both sides, in the docked terminal.
  await toggleChord();
  await page.waitForTimeout(300);
  assert.equal((await state()).keyboard, 'terminal', 'the chord puts the keyboard in the terminal beside the column');
  await page.keyboard.type('clear; for i in $(seq 1 130); do echo "line $i of the output says word$i here"; done');
  await page.keyboard.press('Enter');
  await until((s) => s.left.filter((row) => OUTPUT.test(row)).length > 20 && s.live.some((row) => row.startsWith('line 130 of the output')), 'the scrollback is on the left');
  await page.waitForTimeout(1800); // settled: nothing has come for longer than output counts as arriving

  // --- a drag in the scrollback picks out the terminal's own selection ---
  {
    const row = await leftRow(OUTPUT, 5);
    // "line 66 of the output says word66 here": from inside "output" to inside "says".
    await drag(cell(row, 17), cell(row, 23));
    // The rows are drawn with the whole words a moment after the pill.
    let s = await until((s) => !!s.hint && s.marks.join() === 'output says', 'a pill by the passage says a key comments on it, and the drag picks out whole words');
    assert.ok(s.hint.onTop && /Type to comment/.test(s.hint.text), `the pill is drawn over the view: ${JSON.stringify(s.hint)}`);
    assert.ok(s.hint.box.top >= row.top + row.height - 1 && s.hint.box.top <= row.top + row.height + 12
      && s.hint.box.right <= s.leftBox.right + 20, `under its passage, on its side: ${JSON.stringify([s.hint.box, row])}`);
    assert.equal(s.keyboard, 'terminal', 'the press gives the terminal the keyboard');
    assert.ok(!s.paused, 'settled output is not held');
    await shot('01-picked-out');

    // A key is the comment's first letter.
    await page.keyboard.type('question one');
    s = await until((s) => !!s.bubble && s.bubble.value === 'question one', 'the key opens the terminal\'s composer');
    assert.ok(s.bubble.onTop, 'drawn over the view');
    assert.ok(s.bubble.box.top >= row.top && s.bubble.box.left >= s.leftBox.left && s.bubble.box.left < s.leftBox.right,
      `under its passage, on its side: ${JSON.stringify([s.bubble.box, row])}`);
    assert.equal(s.keyboard, 'composer');
    assert.deepEqual(s.marks, ['output says'], 'its passage stays marked while it is written');
    assert.equal(s.count, '1 on the terminal', 'the view\'s bar counts it');
    assert.ok(s.send && !s.footer, 'with its Send, and the terminal\'s own footer is not drawn under the view');
    assert.ok(s.column, 'the column is still up');
    await shot('02-composer');

    // A press on the document sets it aside: a mark on its passage, a count in the bar.
    const p = await docPoint('Paragraph 2 ');
    await page.mouse.click(p.x, p.y);
    s = await until((s) => !s.bubble, 'a press on the document sets the comment aside');
    assert.deepEqual(s.marks, ['output says'], 'its passage is still marked');
    assert.equal(s.count, '1 on the terminal');
    await page.keyboard.press('Escape'); // the block the press armed in the document
    await page.waitForTimeout(200);
    assert.ok((await state()).column, 'and Esc on the document\'s own armed block leaves the column up');

    // The count's press opens it again, where it is.
    await page.locator('.md-full-view-count').click();
    s = await until((s) => !!s.bubble && s.bubble.value === 'question one', 'the count\'s press opens the comment waiting on the terminal');
    assert.ok(s.bubble.onTop && s.bubble.box.left < s.leftBox.right, `on its passage's side: ${JSON.stringify(s.bubble.box)}`);
    assert.equal(s.count, '1 on the terminal');
    assert.ok(s.left.includes(row.text), 'a passage that is on the screen stays where it is: the terminal is not scrolled for it');

    // Esc in its composer closes the composer, not the column.
    await page.keyboard.press('Escape');
    s = await until((s) => !s.bubble, 'Esc closes the composer');
    assert.ok(s.column, 'and the column stays');
    assert.equal(s.count, '1 on the terminal', 'the comment is still waiting');

    // The bar's Send sends it, as the terminal's own Send does.
    await page.locator('.md-full-view-send').click();
    s = await until((s) => !s.count, 'the bar\'s Send sends it');
    s = await until((s) => !s.marks.length, 'its mark goes'); // the rows are drawn again a frame later
    const sent = await inline();
    assert.equal(sent.length, 1, 'one message');
    assert.ok(/output says/.test(sent[0].body) && /question one/.test(sent[0].body) && sent[0].body.includes(`line ${row.n} of the`), `with the passage and the comment: ${sent[0].body}`);
    assert.equal((await threads()).length, 0, 'and nothing of the document\'s');
  }

  // --- a word, and a row ---
  {
    const row = await leftRow(OUTPUT, 9);
    const at = cell(row, 28); // inside its "wordN"
    await page.mouse.dblclick(at.x, at.y);
    let s = await until((s) => s.marks.join() === `word${row.n}`, 'a double click picks out a word');
    await page.mouse.click(at.x, at.y, { clickCount: 3 });
    s = await until((s) => s.marks.length === 1 && s.marks[0].startsWith(`line ${row.n} of the output says word${row.n} here`), 'a triple click its row');
    // A plain press picks nothing out, and the pill goes.
    const off = cell(row, 2);
    await page.mouse.click(off.x, off.y);
    s = await until((s) => !s.marks.length && !s.hint, 'a press picks nothing out');
    assert.equal(s.keyboard, 'terminal');
  }

  // --- a drag runs on from the left side into the terminal's own rows ---
  {
    const row = await leftRow(OUTPUT, 14);
    const before = await state();
    // A row of the terminal's own that its window shows: the terminal is
    // taller than the window, which shows its last rows.
    const shownRows = Math.round((before.liveBox.bottom - before.liveBox.top) / row.height);
    const liveIndex = before.live.findIndex((text, i) => i >= before.live.length - shownRows + 6 && OUTPUT.test(text));
    assert.ok(liveIndex >= 0, 'the terminal\'s own rows show the output\'s end');
    const liveText = before.live[liveIndex];
    const liveRow = { left: before.liveBox.left, top: before.liveBox.bottom - (before.live.length - liveIndex) * row.height, height: row.height, cell: row.cell };
    // To the blank after the row's number: the passage ends with the number.
    await drag(cell(row, 5), cell(liveRow, 5 + String(Number(/(\d+)/.exec(liveText)[1])).length));
    let s = await until((s) => !!s.hint, 'a drag from the left to the right picks out through both');
    assert.ok(s.marks.length > 3 && s.marks[0].startsWith(`${row.n} of the output says word${row.n} here`), `from the cell pressed: ${JSON.stringify(s.marks.slice(0, 2))}`);
    assert.ok(s.marks.some((text) => text.startsWith(`line ${row.n + 1} of the output`)), 'whole rows between');
    await shot('03-across-sides');
    await page.keyboard.type('both sides');
    s = await until((s) => !!s.bubble, 'and is commented on as one passage');
    await page.keyboard.press('Enter');
    s = await until((s) => !s.bubble && !s.count, 'Enter in the composer sends it');
    const sent = await inline();
    assert.equal(sent.length, 2);
    const number = Number(/^line (\d+)/.exec(liveText)[1]);
    assert.ok(sent[1].body.includes(`${row.n} of the output`) && sent[1].body.includes(`line ${number}[/selected]`) && /both sides/.test(sent[1].body),
      `the message has the passage from the left's row to the terminal's own, line ${number}: ${sent[1].body.slice(0, 300)} ... ${sent[1].body.slice(-300)}`);
  }

  // --- output arriving is held while a passage is picked out, and the bar says so ---
  const stream = async (count) => {
    await page.keyboard.type(`for i in $(seq 1 ${count}); do echo "tick $i of the stream"; sleep 0.1; done`);
    await page.keyboard.press('Enter');
    await until((s) => s.live.some((text) => /^tick \d+ of the stream/.test(text)), 'the stream has begun');
  };
  {
    await stream(110);
    await page.waitForTimeout(400);
    const row = await leftRow(OUTPUT, 3);
    const at = cell(row, 28);
    await page.mouse.dblclick(at.x, at.y);
    let s = await until((s) => s.paused === 'Output paused — Esc, right-click or click here to resume', 'picking a word out of arriving output holds it, which is said');
    const middle = (box) => (box.left + box.right) / 2;
    assert.ok(Math.abs(middle(s.pausedBox) - middle(s.rightBox)) < 8 && s.pausedBox.top >= s.rightBox.top && s.pausedBox.bottom <= s.rowsTop,
      `at the top of the terminal, in the middle and over none of its text: ${JSON.stringify([s.pausedBox, s.rightBox, s.rowsTop])}`);
    const held = s.left.join('\n') + s.live.join('\n');
    await page.waitForTimeout(700);
    s = await state();
    assert.equal(s.left.join('\n') + s.live.join('\n'), held, 'both sides stand still');
    await shot('04-paused');
    await page.locator('.at-paused').click();
    s = await until((s) => !s.paused, 'a press on it lets it go');
    await until((s) => s.left.join('\n') + s.live.join('\n') !== held, 'and what was held is written');
    assert.equal((await state()).keyboard, 'terminal', 'with the keyboard in the terminal');

    // Esc in the terminal lets it go too.
    const again = await leftRow(OUTPUT, 3);
    const p = cell(again, 28);
    await page.mouse.dblclick(p.x, p.y);
    await until((s) => /^Output paused/.test(s.paused), 'held again');
    await page.keyboard.press('Escape');
    s = await until((s) => !s.paused, 'Esc in the terminal lets it go');
    assert.ok(s.column && !s.hint, 'and the column stays');
    await until((s) => !s.marks.length, 'with nothing marked'); // drawn a frame later

    // A comment set aside holds it while the reader is with the terminal;
    // turned to the document, it is let go after the quiet stretch.
    await until((s) => s.left.filter((text) => STREAM.test(text)).length > 2, 'the stream has reached the left side', 9000);
    const third = await leftRow(STREAM, 0);
    const q = cell(third, 1);
    await page.mouse.dblclick(q.x, q.y);
    await until((s) => /^Output paused/.test(s.paused) && !!s.hint, 'held for a third passage');
    await page.keyboard.type('held note');
    await until((s) => !!s.bubble, 'a comment on it');
    const d = await docPoint('Paragraph 2 ');
    await page.mouse.click(d.x, d.y);
    s = await until((s) => !s.bubble && s.count === '1 on the terminal', 'set aside by a press on the document');
    await until((s) => / — click here to resume$/.test(s.paused), 'still held at first, and Esc is the document\'s');
    s = await until((s) => !s.paused, 'and let go once the reader has turned to the document', 7000);
    // (Its passage runs on up the scrollback with the stream, out of sight.)
    assert.equal(s.count, '1 on the terminal', 'the comment waits on');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
  }

  // --- one Send takes what waits in the document and on the terminal ---
  {
    // Let the stream end, so the document's own Send is the only thing arriving.
    await until((s) => s.live.some((text) => /^tick 110 of the stream/.test(text)), 'the stream ends', 15000);
    const p = await docPoint('Paragraph 3 ');
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(300);
    await page.keyboard.type('say which sources are bursty');
    await page.waitForTimeout(300);
    const other = await docPoint('Paragraph 5 ');
    await page.mouse.click(other.x, other.y);
    await page.waitForTimeout(400);
    await page.keyboard.press('Escape');
    let s = await until((s) => s.count === '1 comment · 1 on the terminal', 'the bar counts both kinds');
    const before = (await inline()).length;
    await shot('05-both-kinds');
    // The count's press goes through the document's, then the terminal's.
    await page.locator('.md-full-view-count').click();
    await page.waitForTimeout(300);
    assert.ok(!(await state()).bubble, 'the count\'s first press goes to what waits in the document');
    await page.locator('.md-full-view-count').click();
    s = await until((s) => !!s.bubble && s.bubble.value === 'held note', 'its next to the comment waiting on the terminal');
    // Its passage had run up out of sight with the stream: the terminal is
    // scrolled to it, and the composer is by its mark where that now is.
    s = await until((s) => s.markBoxes.length >= 1, 'whose passage is brought back');
    assert.equal(s.bubble.send, 'Send all (2)', 'its Send says it takes the document\'s too');
    {
      const mark = s.markBoxes[0];
      assert.ok(s.bubble.box.top >= mark.top && s.bubble.box.top <= mark.bottom + 40
        && s.bubble.box.left >= mark.side.left - 1 && s.bubble.box.left < mark.side.right,
        `the composer is by its passage, on its side: ${JSON.stringify([s.bubble.box, mark])}`);
    }
    await shot('05b-brought-back');
    await page.keyboard.press('Escape');
    s = await until((s) => !s.bubble && s.count === '1 comment · 1 on the terminal', 'which Esc leaves waiting');
    await page.locator('.md-full-view-send').click();
    s = await until((s) => !s.count, 'one Send takes both');
    s = await until((s) => !s.marks.length, 'the terminal\'s mark goes');
    const batches = await threads();
    assert.equal(batches.length, 1, 'one batch of the document\'s');
    assert.equal(batches[0].threads.length, 1);
    assert.ok(/held note/.test(batches[0].lead || '') && /of the stream/.test(batches[0].lead || ''), `which carries the terminal's comment before its pointer: ${batches[0].lead}`);
    assert.equal((await inline()).length, before, 'and no message of the terminal\'s own');
    s = await until((s) => /Sent 1 comment and 1 on the terminal/.test(s.toast), 'the view says what went');
    // A Send leaves the terminal where the reader had it, as at home: back
    // to its latest rows is the side's own button.
  }

  // --- Enter in the terminal's composer, with a comment waiting in the document ---
  {
    await page.locator('.at-terminal-side.right .at-terminal-strip button').click();
    await until((s) => s.left.filter((text) => STREAM.test(text)).length > 4, 'the terminal is at its latest rows again');
    const p = await docPoint('Paragraph 4 ');
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(300);
    await page.keyboard.type('name the owner');
    await page.waitForTimeout(300);
    await shot('05c-doc-composer');
    const row = await leftRow(STREAM, 2);
    const at = cell(row, 1);
    await page.mouse.dblclick(at.x, at.y);
    let s = await until((s) => !!s.hint && s.count === '1 comment', 'the document\'s rests when the reader turns to the terminal');
    await page.keyboard.type('and this run');
    s = await until((s) => !!s.bubble && s.bubble.send === 'Send all (2)', 'the terminal\'s composer says its Send takes both');
    const before = { threads: (await threads()).length, inline: (await inline()).length };
    await page.keyboard.press('Enter');
    s = await until((s) => !s.bubble && !s.count, 'Enter sends both');
    const batches = await threads();
    assert.equal(batches.length, before.threads + 1, 'as one batch of the document\'s');
    assert.ok(/and this run/.test(batches.at(-1).lead || ''), `with the terminal's comment before its pointer: ${batches.at(-1).lead}`);
    assert.equal((await inline()).length, before.inline, 'and no message of the terminal\'s own');
    await until((s) => !s.marks.length && !s.paused, 'its mark goes and the output is let go');
  }

  // --- left for the terminal alone, a waiting comment is the terminal's footer's ---
  {
    const row = await leftRow(STREAM, 4);
    const at = cell(row, 1);
    await page.mouse.dblclick(at.x, at.y);
    await until((s) => !!s.hint, 'a passage again');
    await page.keyboard.type('for home');
    await until((s) => !!s.bubble, 'its comment');
    const d = await docPoint('Paragraph 2 ');
    await page.mouse.click(d.x, d.y);
    let s = await until((s) => !s.bubble && s.count === '1 on the terminal', 'set aside');
    await page.keyboard.press('Escape'); // the armed block
    await page.waitForTimeout(200);
    await page.keyboard.press('Escape'); // the column, for the terminal
    await page.waitForFunction(() => !!document.querySelector('.vb-shell.vb-md.hidden'));
    await page.waitForTimeout(1500);
    s = await state();
    assert.ok(s.footer, 'at home the terminal\'s own footer counts it');
    await toggleChord();
    await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'));
    await page.waitForSelector('.at-terminal-side.left.ready');
    s = await until((s) => s.count === '1 on the terminal' && !s.footer, 'and beside the column again the bar does');
    // The column holds the place it came back on while the view settles,
    // and would put it back under what is scrolled to next.
    await page.waitForTimeout(2200);
  }

  // --- under a table alone: the terminal's own rows, and the same bar ---
  {
    const head = await page.evaluate(() => {
      const th = [...document.querySelectorAll('.primary .md-viewer-body th')].find((el) => el.textContent.trim() === 'Service');
      th.scrollIntoView({ block: 'center' });
      const r = th.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.dblclick(head.x, head.y);
    await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-table-focus'));
    await page.waitForSelector('.at-terminal-side.under.ready');
    await page.waitForTimeout(1500);
    let s = await until((s) => s.count === '1 on the terminal', 'the table\'s bar counts the comment waiting on the terminal under it');
    // A word in one of the terminal's own rows, which is all that is under a table.
    const word = await page.evaluate(() => {
      const win = document.querySelector('.at-terminal-dock-rows').getBoundingClientRect();
      const row = [...document.querySelectorAll('#terminal .xterm-rows > div')].find((el) => {
        const r = el.getBoundingClientRect();
        return /^tick \d+ of the stream/.test(el.textContent) && r.top >= win.top && r.bottom <= win.bottom - 80;
      });
      if (!row) return null;
      const r = row.getBoundingClientRect();
      const cell = parseFloat(document.querySelector('.at-terminal-side.under .at-terminal-text').style.getPropertyValue('--at-cell-w'));
      return { x: r.left + 1.5 * cell, y: r.top + r.height / 2, top: r.top, bottom: r.bottom };
    });
    assert.ok(word, 'the terminal under the table shows the stream');
    await page.mouse.dblclick(word.x, word.y);
    s = await until((s) => !!s.hint, 'a word picked out in the terminal\'s own rows has its pill');
    assert.ok(s.hint.onTop && s.hint.box.top >= word.bottom - 1 && s.hint.box.top <= word.bottom + 12, `over the view, under its row: ${JSON.stringify([s.hint.box, word])}`);
    await page.keyboard.type('under the table');
    s = await until((s) => !!s.bubble && s.bubble.value === 'under the table', 'and its composer');
    assert.ok(s.bubble.onTop && s.bubble.box.top >= word.top, `over the view, by its row: ${JSON.stringify([s.bubble.box, word])}`);
    assert.equal(s.count, '2 on the terminal', 'the bar counts it with the one waiting');
    assert.equal(s.bubble.send, 'Send all (2)');
    await shot('06-under-a-table');
    const before = (await inline()).length;
    await page.keyboard.press('Enter');
    s = await until((s) => !s.bubble && !s.count, 'Enter sends both');
    const sent = await inline();
    assert.equal(sent.length, before + 1, 'in one message');
    assert.ok(/for home/.test(sent.at(-1).body) && /under the table/.test(sent.at(-1).body), sent.at(-1).body);
  }

  assert.deepEqual(errors, [], 'no page errors');
  console.log('md-column-terminal-comment e2e passed');
} finally {
  await app.close();
}
