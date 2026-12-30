// End-to-end: where a click on the page inserts a new word, on real layout.
//
// A click on a space opens the edit caret there. So does a click on the
// punctuation after a word, which puts the caret before it (the way to add a
// word before a full stop), a click on the spot just after a block's last
// character, which puts it at the end, and one on the near half of its first
// character or in the margin just before it, which puts it at the start. The
// rules are unit-tested on a mocked
// line in test/click-gap.test.js; here real character boxes are clicked.
import assert from 'node:assert/strict';
import { launchElectron } from './electron.mjs';
import * as path from 'node:path';
import * as url from 'node:url';

const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const ELECTRON_BIN = process.platform === 'darwin'
  ? path.join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  : path.join(APP_DIR, 'node_modules/electron/dist/electron');
const DOC = path.join(APP_DIR, 'test/fixtures/md-viewer-test.md');
const FIRST = 'The timer waits. Then it fires, and stops';
const LAST = 'A final line here.';
const SOURCE = ['# Click insert', '', FIRST, '', LAST, '', 'Run `npm test`. Then read the log'].join('\n');

const app = await launchElectron({ executablePath: ELECTRON_BIN, args: ['--no-sandbox', APP_DIR], timeout: 45_000 });
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.xterm-helper-textarea');
  await page.waitForTimeout(1200);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1500, height: 900 });
  await app.evaluate(({ ipcMain }, [doc, source]) => {
    for (const [channel, handler] of [
      ['read-markdown-file', () => ({ success: true, path: doc, content: source, mtimeMs: 1, size: source.length })],
      ['stat-markdown-file', () => ({ success: true, path: doc, mtimeMs: 1, size: source.length })],
      // A draft written as it rests stays on the page: this stub store holds none.
      ['md-sync-drafts', () => ({ success: true, ids: {} })],
      ['md-read-threads', () => ({ success: true, data: { threads: [] } })],
      ['md-runbook-preflight', () => ({ runbook: '/stub/agent-threads/md/user-intent.md' })],
      ['md-add-threads', () => ({ success: true, data: { threads: [] } })],
    ]) {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, handler);
    }
  }, [DOC, SOURCE]);
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type(`echo ${DOC}`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url'));
  await page.waitForSelector('.vb-shell.vb-md.open .md-viewer-body h1');
  await page.waitForTimeout(500);

  // The box of the character at `index` of `needle` (negative: from its end)
  // in the left page's paragraph starting with `start`.
  const charBox = (start, needle, index) => page.evaluate(([start, needle, index]) => {
    const p = [...document.querySelectorAll('.primary .md-viewer-body p')].find((el) => el.textContent.startsWith(start));
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const at = node.data.indexOf(needle);
      if (at < 0) continue;
      const k = at + (index < 0 ? needle.length + index : index);
      const range = document.createRange();
      range.setStart(node, k);
      range.setEnd(node, k + 1);
      const r = range.getBoundingClientRect();
      return { left: r.left, right: r.right, width: r.width, y: r.top + r.height / 2 };
    }
    return null;
  }, [start, needle, index]);
  const state = (start) => page.evaluate((start) => {
    const p = [...document.querySelectorAll('.primary .md-viewer-body p')].find((el) => el.textContent.startsWith(start));
    const sel = getSelection();
    const range = sel.rangeCount ? sel.getRangeAt(0) : null;
    let caret = null;
    if (range && p.contains(range.startContainer)) {
      const pre = document.createRange();
      pre.selectNodeContents(p);
      pre.setEnd(range.startContainer, range.startOffset);
      caret = pre.toString().length;
    }
    return {
      text: p.textContent,
      editing: p.classList.contains('md-rendered-editing'),
      gapCaret: p.classList.contains('md-gap-caret'),
      endCaret: p.classList.contains('md-gap-caret-end'),
      armed: p.classList.contains('md-comment-target-active'),
      caret,
      insertedInCode: !!p.querySelector('code ins'),
    };
  }, start);
  const hovering = () => page.evaluate(() => !!document.querySelector('.md-spread-layout.md-gap-hover'));
  const click = async (x, y) => {
    await page.mouse.move(x, y);
    await page.waitForTimeout(120);
    const amber = await hovering();
    await page.mouse.click(x, y);
    await page.waitForTimeout(250);
    return amber;
  };
  const revert = async () => { await page.keyboard.press('Escape'); await page.waitForTimeout(250); };

  // --- a full stop mid-sentence: all of it means "before it" ---
  for (const half of ['left', 'right']) {
    const stop = await charBox('The timer', 'waits.', -1);
    const amber = await click(half === 'left' ? stop.left + stop.width * 0.25 : stop.left + stop.width * 0.75, stop.y);
    const opened = await state('The timer');
    assert.equal(amber, true, `the pointer shows the edit caret over the stop's ${half} half`);
    assert.deepEqual([opened.editing, opened.gapCaret, opened.endCaret, opened.caret],
      [true, true, false, 'The timer waits'.length], `a click on the stop's ${half} half opens the caret before it`);
    await page.keyboard.type('forever');
    assert.equal((await state('The timer')).text, 'The timer waits forever. Then it fires, and stops');
    await revert();
  }
  console.log('PASS a click on a full stop puts a new word before it, with a space before and none after');

  {
    const letter = await charBox('The timer', 'waits.', -2);
    await click(letter.left + letter.width * 0.75, letter.y);
    const near = await state('The timer');
    assert.deepEqual([near.editing, near.caret], [true, 'The timer waits'.length], 'the near half of the last letter opens the same caret');
    await revert();
    await click(letter.left + letter.width * 0.25, letter.y);
    const far = await state('The timer');
    assert.deepEqual([far.editing, far.armed], [false, true], 'its far half arms the block for a comment');
    await revert();
  }
  console.log('PASS the near half of the word\'s last letter opens it too; the far half comments');

  {
    const space = await charBox('The timer', '. Then', 1);
    await click(space.left + space.width / 2, space.y);
    const opened = await state('The timer');
    assert.deepEqual([opened.editing, opened.caret], [true, 'The timer waits.'.length], 'the space after the stop opens the caret after it');
    await page.keyboard.type('Later');
    assert.equal((await state('The timer')).text, 'The timer waits. Later Then it fires, and stops');
    await revert();
    const comma = await charBox('The timer', 'fires,', -1);
    await click(comma.left + comma.width * 0.75, comma.y);
    await page.keyboard.type('twice');
    assert.equal((await state('The timer')).text, 'The timer waits. Then it fires twice, and stops');
    await revert();
  }
  console.log('PASS the space after it still means after it, and a comma takes a word the same way');

  // --- the end of a block: the spot just after its last character ---
  {
    const stop = await charBox('A final', 'here.', -1);
    const amber = await click(stop.right + 3, stop.y);
    const opened = await state('A final');
    assert.equal(amber, true, 'the pointer shows the edit caret just after the last character');
    assert.deepEqual([opened.editing, opened.endCaret, opened.caret], [true, true, LAST.length], 'a click just after the last character opens the caret at the end');
    await page.keyboard.type('Done');
    assert.equal((await state('A final')).text, 'A final line here. Done');
    await revert();

    await click(stop.left + stop.width * 0.75, stop.y);
    await page.keyboard.type('now');
    assert.equal((await state('A final')).text, 'A final line here now.', 'the final stop itself takes a word before it');
    await revert();

    const off = await click(stop.right + 90, stop.y);
    const blank = await state('A final');
    assert.equal(off, false, 'the rest of the blank line shows no edit caret');
    assert.deepEqual([blank.editing, blank.armed], [false, true], 'and a click there arms the block for a comment');
    await revert();

    const letter = await charBox('The timer', 'stops', -1);
    await click(letter.right + 3, letter.y);
    await page.keyboard.type('here');
    assert.equal((await state('The timer')).text, `${FIRST} here`, 'the spot after a last letter is the end too');
    await revert();
  }
  console.log('PASS the spot just after a block\'s last character adds a word at its end');

  // --- the start of a block: its first letter's near half, and the margin before it ---
  {
    const letter = await charBox('A final', 'A final', 0);
    for (const x of [letter.left + letter.width * 0.25, letter.left - 6]) {
      const amber = await click(x, letter.y);
      const opened = await state('A final');
      assert.equal(amber, true, 'the pointer shows the edit caret at the start');
      assert.deepEqual([opened.editing, opened.gapCaret, opened.endCaret, opened.caret], [true, true, false, 0], 'a click there opens the caret before the first letter');
      if (process.env.AT_SHOTS) await page.screenshot({ path: path.join(process.env.AT_SHOTS, 'block-start.png'), caret: 'initial' });
      await page.keyboard.type('Now');
      assert.equal((await page.locator('.primary .md-rendered-editing').textContent()), `Now ${LAST}`, 'a word typed there gets a space after it and none before');
      await revert();
    }
    const the = await charBox('The timer', 'The timer', 0);
    const far = await click(the.left + the.width * 0.75, the.y);
    assert.deepEqual([far, (await state('The timer')).armed], [false, true], 'the letter\'s far half comments');
    await revert();
    const out = await click(letter.left - 18, letter.y);
    const margin = await state('A final');
    assert.deepEqual([out, margin.editing, margin.armed], [false, false, false], 'further out is the page\'s margin');

    // From an open edit: the same block's start goes on with it, another's
    // ends it and opens there.
    const space = await charBox('A final', ' line', 0);
    await click(space.left + space.width / 2, space.y);
    await page.keyboard.type('new');
    assert.equal(await click(letter.left - 6, letter.y), true, 'the start of the open edit\'s block is amber too');
    const kept = await state('A final');
    assert.deepEqual([kept.editing, kept.gapCaret, kept.caret, kept.text], [true, true, 0, 'A final new line here.'], 'a click there moves the caret to the start of the same edit');
    await revert();
    await click(space.left + space.width / 2, space.y);
    await click(the.left - 6, the.y);
    const moved = await state('The timer');
    assert.deepEqual([(await state('A final')).editing, moved.editing, moved.caret], [false, true, 0], 'another block\'s start opens the edit there');
    await revert();
  }
  console.log('PASS a block\'s start, and the margin just before it, adds a word before its first');

  // --- code: a stop after a code span is prose, and what is typed there is too ---
  {
    const stop = await charBox('Run ', '. Then', 0);
    await click(stop.left + stop.width / 2, stop.y);
    await page.keyboard.type('now');
    const typed = await state('Run ');
    assert.equal(typed.text, 'Run npm test now. Then read the log');
    assert.equal(typed.insertedInCode, false, 'the word typed after a code span is not code');
    await revert();
  }
  console.log('PASS a full stop after a code span takes a word before it, outside the code');

  // --- an open edit: amber over all of its block, plain over other blocks ---
  // A click on a word there moves the caret after it; a click on a word
  // elsewhere ends the edit and arms that block for a comment.
  {
    const space = await charBox('The timer', ' Then', 0);
    await click(space.left + space.width / 2, space.y);
    assert.equal((await state('The timer')).editing, true);
    const word = await charBox('The timer', 'fires', 2);
    const amber = await click(word.left + word.width / 2, word.y);
    const moved = await state('The timer');
    assert.equal(amber, true, 'over a word of the open edit the pointer is amber');
    assert.deepEqual([moved.editing, moved.caret], [true, 'The timer waits. Then it fires'.length],
      'a click there keeps the edit and rests the caret after the word');
    const other = await charBox('A final', 'final', 2);
    const plain = await click(other.left + other.width / 2, other.y);
    assert.equal(plain, false, 'over a word of another block it is plain');
    assert.deepEqual([(await state('The timer')).editing, (await state('A final')).armed], [false, true],
      'a click there ends the edit and arms that block');
    await revert();
  }
  console.log('PASS the pointer is amber over all of an open edit, where a click on a word edits on');

  // --- a double click in the margin before a block still asks for the column ---
  // Its first click opens the edit at the block's start. Last, since it
  // leaves the pages.
  {
    const letter = await charBox('A final', 'A final', 0);
    await page.mouse.dblclick(letter.left - 6, letter.y);
    await page.waitForFunction(() => !!document.querySelector('.md-viewer-scroll:popover-open'), null, { timeout: 5000 });
    assert.equal(await page.locator('.md-rendered-editing').count(), 0, 'and leaves no edit open');
  }
  console.log('PASS a double click just before a block\'s first letter still opens the column');

  assert.deepEqual(errors, [], 'no renderer errors');
} finally {
  await app.close();
}
