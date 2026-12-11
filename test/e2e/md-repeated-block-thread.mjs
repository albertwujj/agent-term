// End-to-end: a thread on one of several blocks that read alike stays with
// its own block.
//
// A comment on a whole paragraph is anchored by the paragraph's text. Where
// a document says the same line more than once (an "Answer: waiting." under
// each of three questions), every thread made on any of them was drawn under
// the first, so an answer to the third question was shown as an answer to the
// first, and was not found where it was written. The anchor now tells them
// apart: by its heading first, and under one heading by `occurrence`, which
// of the like blocks it is, counted from the top. This drives the real store
// (renderer -> main -> files), so it also covers the field reaching the file.
import assert from 'node:assert/strict';
import { launchElectron } from './electron.mjs';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as url from 'node:url';

const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const ELECTRON_BIN = process.platform === 'darwin'
  ? path.join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  : path.join(APP_DIR, 'node_modules/electron/dist/electron');
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const SHOTS = process.env.AT_SHOTS || '';

const LINE = 'Answer: waiting.';
const ALONE = 'A line that stands alone.';
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-repeated-')));
const DOC = path.join(ROOT, 'questions.md');
const STORE = path.join(ROOT, '.agent-threads', 'questions-comments.json');
fs.writeFileSync(DOC, [
  '# Repeated lines', '',
  '## Question', '',
  'Q1 asks about Windows.', '',
  LINE, '',
  '## Proposals', '',
  'P1 proposes a retake.', '',
  LINE, '',
  'P2 proposes a README line.', '',
  LINE, '',
  ALONE,
].join('\n'));
fs.mkdirSync(path.join(ROOT, 'agent-threads', 'md'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'agent-threads', 'md', 'user-intent.md'), '# A runbook for the test\n');
// Threads as an agent's repoint or an earlier send leaves them: each names
// the same line, and differs in what else its anchor says.
const SEEDED = [
  ['s-plain', { snippet: LINE }, 0, 'an anchor with the text alone has the first such block, as before'],
  ['s-heading', { snippet: LINE, heading: 'Proposals' }, 1, 'its heading takes it to the first under that heading'],
  ['s-second', { snippet: LINE, heading: 'Proposals', occurrence: 2 }, 2, 'and its occurrence to the second under it'],
  ['s-stale', { snippet: LINE, heading: 'Proposals', occurrence: 9 }, 1, 'a count past the last has the first under the heading'],
  ['s-renamed', { snippet: LINE, heading: 'A heading that is gone', occurrence: 3 }, 2, 'with its heading gone, the count runs over the document'],
];
fs.mkdirSync(path.dirname(STORE), { recursive: true });
fs.writeFileSync(STORE, JSON.stringify({ version: 1, turn: 1, threads: SEEDED.map(([id, anchor]) => ({
  id, anchor, messages: [{ author: 'user', body: `seeded ${id}`, ts: Date.now() - 60_000, turn: 1 }],
})) }));

const app = await launchElectron({ executablePath: ELECTRON_BIN, args: ['--no-sandbox', APP_DIR], timeout: 45_000 });
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.xterm-helper-textarea');
  await page.waitForTimeout(1200);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.locator('.xterm-helper-textarea').focus();
  await page.waitForTimeout(800);
  await page.keyboard.type(`echo ${DOC}`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url'));
  await page.waitForSelector('.vb-shell.vb-md.open .md-viewer-body h1');
  await page.waitForSelector(`.primary [data-md-keep-key="thread:${SEEDED[0][0]}"]`);
  await page.waitForTimeout(600);

  // The three like paragraphs, by the ids the render gave them, top down.
  const ids = await page.evaluate((line) => [...document.querySelectorAll('.primary .md-viewer-body p[data-md-anchor-id]')]
    .filter((p) => p.textContent.trim() === line).map((p) => p.getAttribute('data-md-anchor-id')), LINE);
  assert.equal(ids.length, 3, 'the page shows the line three times');
  // Which of them a thread's row is under (0, 1, 2), or the text of the
  // block it is under when that is another.
  const under = (id) => page.evaluate(([id, ids]) => {
    const row = document.querySelector(`.primary [data-md-keep-key="thread:${id}"]`);
    if (!row) return 'no row';
    let el = row.previousElementSibling;
    while (el && !el.hasAttribute('data-md-anchor-id')) el = el.previousElementSibling;
    if (!el) return 'no block';
    const at = ids.indexOf(el.getAttribute('data-md-anchor-id'));
    return at < 0 ? el.textContent.trim() : at;
  }, [id, ids]);
  const store = () => JSON.parse(fs.readFileSync(STORE, 'utf8'));
  const shot = async (name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
  // The thread a send adds to the store, once it is there and drawn.
  const sent = async (count) => {
    for (const until = Date.now() + 8000; store().threads.length < count && Date.now() < until;) await page.waitForTimeout(100);
    const threads = store().threads;
    assert.equal(threads.length, count, 'the send reached the store');
    return threads[count - 1];
  };
  // The box of the character at `index` of `needle` in a block of the left page.
  const charBox = (anchorId, needle, index = 0) => page.evaluate(([anchorId, needle, index]) => {
    const el = document.querySelector(`.primary .md-viewer-body [data-md-anchor-id="${anchorId}"]`);
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.data.indexOf(needle);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at + index);
      range.setEnd(node, at + index + 1);
      const r = range.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    throw new Error(`no ${needle} in ${anchorId}`);
  }, [anchorId, needle, index]);
  const comment = async (text) => {
    await page.keyboard.type(text);
    await page.waitForSelector('.md-comment-card textarea');
    await page.waitForTimeout(200);
    await page.keyboard.press('Enter');
  };

  // --- anchors as an agent leaves them ---
  for (const [id, , want, message] of SEEDED) assert.equal(await under(id), want, message);
  console.log('PASS a thread is placed by its heading and its occurrence');

  // --- a comment on the last of the three ---
  let p = await charBox(ids[2], 'Answer', 2);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(300);
  await comment('yes, for this one');
  let thread = await sent(SEEDED.length + 1);
  assert.deepEqual(thread.anchor, { snippet: LINE, context: '', wholeBlock: true, heading: 'Proposals', occurrence: 2 },
    'the anchor says which of the like lines under its heading it was made on');
  await page.waitForSelector(`.primary [data-md-keep-key="thread:${thread.id}"]`);
  assert.equal(await under(thread.id), 2, 'and the thread is drawn under that line, not the first');
  console.log('PASS a comment on the last of three like lines stays there');

  // --- the first: its heading alone tells it ---
  p = await charBox(ids[0], 'Answer', 2);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(300);
  await comment('not tested there yet');
  thread = await sent(SEEDED.length + 2);
  assert.deepEqual(thread.anchor, { snippet: LINE, context: '', wholeBlock: true, heading: 'Question' },
    'a line that is the only such one under its heading carries no count');
  await page.waitForSelector(`.primary [data-md-keep-key="thread:${thread.id}"]`);
  assert.equal(await under(thread.id), 0);

  // --- a line that stands alone ---
  const alone = await page.evaluate((text) => [...document.querySelectorAll('.primary .md-viewer-body p[data-md-anchor-id]')]
    .find((el) => el.textContent.trim() === text).getAttribute('data-md-anchor-id'), ALONE);
  p = await charBox(alone, 'stands', 2);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(300);
  await comment('fine');
  thread = await sent(SEEDED.length + 3);
  assert.deepEqual(thread.anchor, { snippet: ALONE, context: '', wholeBlock: true, heading: 'Proposals' }, 'nor does a line said once');
  console.log('PASS a line told by its heading, or said once, carries no count');

  // --- a word quoted from the middle one ---
  p = await charBox(ids[1], 'waiting', 3);
  await page.mouse.dblclick(p.x, p.y);
  await page.waitForTimeout(350);
  await comment('how long?');
  thread = await sent(SEEDED.length + 4);
  assert.deepEqual(thread.anchor, { snippet: 'waiting', context: LINE, wholeBlock: false, heading: 'Proposals', occurrence: 1 },
    'a quote from one of the like lines counts its line the same way');
  await page.waitForSelector(`.primary [data-md-keep-key="thread:${thread.id}"]`);
  assert.equal(await under(thread.id), 1, 'and is drawn under it');
  console.log('PASS a quote from one of the like lines stays with its line');
  await shot('repeated-comments-sent');

  // --- an edit to the last of the three: the agent is told which to change ---
  p = await charBox(ids[2], '.', 0);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(300);
  await page.keyboard.type('soon');
  await page.waitForTimeout(200);
  // Sent from the page: the keyboard stays in the document.
  await page.keyboard.press(`${MOD}+Shift+Enter`);
  thread = await sent(SEEDED.length + 5);
  assert.match(thread.messages[0].body, /^\[Edit\]/, 'the edit went as a thread');
  assert.deepEqual(thread.anchor, { snippet: LINE, context: '', wholeBlock: false, heading: 'Proposals', occurrence: 2 },
    'an edit\'s anchor counts its line as it reads in the document, the words waiting in it left out');
  await page.waitForTimeout(600);
  const marked = await page.evaluate(() => [...document.querySelectorAll('.primary .md-viewer-body [data-md-anchor-id]')]
    .filter((el) => el.querySelector('ins.md-sent-ins')).map((el) => el.getAttribute('data-md-anchor-id')));
  assert.deepEqual(marked, [ids[2]], 'sent, the words wait in the line they were typed in');
  console.log('PASS an edit to one of the like lines names that line');
  await shot('repeated-edit-sent');

  assert.deepEqual(errors, [], 'no page error');
  console.log('\nALL PASS');
} finally {
  await app.close().catch(() => {});
  fs.rmSync(ROOT, { recursive: true, force: true });
}
