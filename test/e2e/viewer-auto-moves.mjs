// End-to-end: what moves the viewer band on its own, against a fake Claude in
// the real PTY.
//
//   - A resumed conversation reprints its history; a handoff in it (here a
//     conversation doc's path) does not open. Only output answering a turn the
//     user started opens one.
//   - A conversation doc's path printed in answer opens the doc, full; a second
//     one printed with it does not replace it, and a toast says it arrived.
//   - Any input to the terminal rolls the viewer up, a one-key answer included.
//   - A Send leaves the band at full, through the agent's answer too (going
//     away is what drops it to the split: viewer-away.mjs).
//   - The agent's write to the open doc brings the band up full: out of a
//     roll-up by typing, and out of a split picked by hand. A band rolled up
//     by hand stays up through the next write.
//   - A click on the terminal under the split rolls the viewer up.
//   - Typing in the viewer never resizes it.
//   - A handoff arriving while the user types in the terminal does not open:
//     a toast says it arrived.
//
// The fake CLI echoes nothing of its own beyond its output: the tty driver's
// cooked mode echoes the keystrokes, and its lines arrive on Enter.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { launchElectron } from './electron.mjs';
import { showPages, pressViewBar } from './view-switch.mjs';

const require = createRequire(import.meta.url);
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";

let failures = 0;
function check(name, ok, detail) {
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${ok || detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
  if (!ok) failures++;
}

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-viewer-auto-moves-')));
const repo = path.join(tmp, 'repo');
fs.mkdirSync(repo);
const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' }).toString().trim();
git('init', '-q', '-b', 'main');
const conversation = path.join(repo, '.git', 'conversation');
fs.mkdirSync(conversation, { recursive: true });
const doc = (title) => `# ${title}\n\nThe first paragraph of this conversation doc carries enough words to click on.\n\n`
  + 'The second paragraph is here so the page has more than one block.\n';
for (const name of ['replayed', 'first', 'second']) fs.writeFileSync(path.join(conversation, `${name}.md`), doc(name));
// The runbook the md send preflights, vendored where the host looks first.
fs.mkdirSync(path.join(repo, 'ai', 'agent-threads', 'md'), { recursive: true });
fs.writeFileSync(path.join(repo, 'ai', 'agent-threads', 'md', 'user-intent.md'), '# user intent (stub)\n');
// Two review packages: one in the resumed history, one printed later.
const reviewPkg = (branch) => {
  const pkg = path.join(repo, '.git', 'review', branch, `${branch}.md`);
  fs.mkdirSync(path.dirname(pkg), { recursive: true });
  fs.writeFileSync(pkg, '---\nrange: a..b\n---\n\n# Review\n');
  return pkg;
};
const replayedReview = reviewPkg('main');
const laterReview = reviewPkg('later');
const store = path.join(conversation, '.agent-threads', 'first-comments.json');

const fake = path.join(tmp, 'fake-claude.cjs');
fs.writeFileSync(fake, `
  const fs = require('node:fs');
  const path = require('node:path');
  const conversation = ${JSON.stringify(conversation)};
  const store = ${JSON.stringify(store)};
  const replayedReview = ${JSON.stringify(replayedReview)};
  const laterReview = ${JSON.stringify(laterReview)};
  const title = (t) => process.stdout.write('\\x1b]0;' + t + '\\x07');
  title('✳ Fake session');
  if (process.argv.includes('--resume')) {
    process.stdout.write('Earlier in this conversation:\\r\\n' + path.join(conversation, 'replayed.md') + '\\r\\n'
      + 'Review: review://' + replayedReview + '\\r\\n');
  }
  let working = false;
  let writes = 0;
  function work(then) {
    working = true;
    title('◐ Fake session');
    then(() => { working = false; title('✳ Fake session'); });
  }
  function onLine(line) {
    if (/split please/.test(line)) {
      work((done) => setTimeout(() => {
        process.stdout.write('\\r\\n' + path.join(conversation, 'first.md') + '\\r\\n' + path.join(conversation, 'second.md') + '\\r\\n');
        done();
      }, 300));
    } else if (/comments\\.json/.test(line) && !working) {
      // Answer every thread waiting on the agent in its journal, then keep
      // working a while.
      work((done) => setTimeout(() => {
        const s = JSON.parse(fs.readFileSync(store, 'utf8'));
        const lines = s.threads.filter((t) => t.messages[t.messages.length - 1].author === 'user')
          .map((t) => JSON.stringify({ thread: t.id, body: 'Tightened.', ts: Date.now(), turn: s.turn }) + '\\n');
        fs.appendFileSync(store.replace(/-comments\\.json$/, '-agent.jsonl'), lines.join(''));
        setTimeout(done, 3000);
      }, 500));
    } else if (/work (a while|twice)/.test(line)) {
      // Write to the open doc, once or twice, then finish. Twice, the writes
      // sit further apart than the band's rest, so each moves it on its own.
      const twice = /twice/.test(line);
      const write = (n) => fs.appendFileSync(path.join(conversation, 'first.md'), '\\nThe agent wrote this, write ' + n + '.\\n');
      work((done) => {
        setTimeout(() => write(++writes), 1500);
        if (twice) setTimeout(() => write(++writes), 7000);
        setTimeout(done, twice ? 7500 : 2500);
      });
    } else if (/review later/.test(line)) {
      setTimeout(() => process.stdout.write('\\r\\nReview: review://' + laterReview + '\\r\\n'), 2500);
    }
  }
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\\n')) !== -1) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
  });
`);

const app = await launchElectron({
  executablePath: require('electron'),
  args: ['--no-sandbox', `--user-data-dir=${path.join(tmp, 'userdata')}`, APP_DIR],
  // The shell opens in the repo, so the send finds the runbook vendored above and
  // not one that happens to sit on this machine.
  env: { ...process.env, AGENT_TERM_START_CWD: repo, TMUX: '', STY: '', ZELLIJ: '' },
  timeout: 45_000,
});
try {
  const page = await app.firstWindow();
  await page.waitForSelector('.xterm-helper-textarea', { timeout: 30_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 950));
  await sleep(1000);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  const terminal = page.locator('.xterm-helper-textarea');
  const typeLine = async (text) => {
    await terminal.focus();
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
  };
  const band = (name) => page.evaluate((name) => {
    const shell = document.querySelector(`.vb-shell.vb-${name}`);
    if (!shell) return 'none';
    if (shell.classList.contains('open')) return shell.classList.contains('vb-full') ? 'full' : 'golden';
    return shell.classList.contains('hidden') ? 'hidden' : 'closed';
  }, name);
  const waitBand = async (name, state, timeout) => {
    const until = Date.now() + timeout;
    let now;
    while ((now = await band(name)) !== state && Date.now() < until) await sleep(100);
    return now;
  };
  // A document comes up in the three columns, the terminal beside it, where
  // a key in the terminal rolls nothing up. The band's own moves are its
  // pages', which the reader takes by hand (the modifier on a bar).
  const inColumns = () => page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'), null, { timeout: 5000 })
    .then(() => true, () => false);
  const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
  const pressBandBar = ({ modifier = false } = {}) => page.locator('.vb-shell.vb-md .vb-bar')
    .click({ position: { x: 300, y: 10 }, modifiers: modifier ? [MOD] : [] });
  const toastSeen = (text) => page.evaluate((text) => [...document.body.children]
    .some((el) => el.tagName === 'DIV' && el.textContent.includes(text)), text);
  const waitToast = async (text, timeout) => {
    const until = Date.now() + timeout;
    while (!(await toastSeen(text)) && Date.now() < until) await sleep(100);
    return toastSeen(text);
  };

  await typeLine(`claude() { ${quote(process.execPath)} ${quote(fake)} "$@"; }`);
  await sleep(300);
  await typeLine('claude --resume');
  await sleep(3000);
  check('a resumed conversation\'s reprinted handoffs do not open',
    await band('md') === 'none' && await band('web') === 'none', [await band('md'), await band('web')]);

  await typeLine('split please');
  check('a conversation doc printed in answer to a prompt opens, full', await waitBand('md', 'full', 8000) === 'full', await band('md'));
  const title = await page.locator('.vb-shell.vb-md .vb-title').textContent();
  check('it is the first doc printed', title.endsWith('first.md'), title);
  check('the second doc toasts instead of replacing it', await waitToast('Agent posted a doc', 3000));
  await sleep(500);
  check('and the first stays on stage', (await page.locator('.vb-shell.vb-md .vb-title').textContent()).endsWith('first.md'));
  check('it opened in the three columns', await inColumns());
  await showPages(app, page);
  await sleep(600);

  await terminal.focus();
  await page.keyboard.press('1');
  check('a one-key answer in the terminal rolls the viewer up', await waitBand('md', 'hidden', 2000) === 'hidden', await band('md'));
  await page.keyboard.press('Control+U'); // clear the fake's line

  await pressBandBar({ modifier: true });
  check('a modifier-click on the handle brings the two pages back, at full', await waitBand('md', 'full', 2000) === 'full'
    && !(await page.locator('.md-column-focus').count()), await band('md'));
  await sleep(450); // a step swallows clicks off the bar for a beat

  // A Send at full moves nothing: the band is full while the agent works and
  // once it is done. A click on a word arms its block for a comment (one near
  // a space would open an edit there).
  const onWord = await page.evaluate(() => {
    const p = [...document.querySelectorAll('.primary .md-viewer-body p')].find((el) => el.textContent.includes('first paragraph'));
    const node = p.firstChild;
    const at = node.data.indexOf('paragraph') + 4;
    const r = document.createRange();
    r.setStart(node, at);
    r.setEnd(node, at + 1);
    const b = r.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  });
  await page.mouse.click(onWord.x, onWord.y);
  await page.keyboard.type('Tighten this.');
  await page.waitForSelector('.md-comment-card textarea');
  await page.keyboard.press('Enter');
  const answeredAt = Date.now() + 8000;
  const answered = () => {
    try { return /"body":"Tightened\."/.test(fs.readFileSync(store.replace(/-comments\.json$/, '-agent.jsonl'), 'utf8')); }
    catch { return false; }
  };
  // Every size the band shows from the Send until the answer has landed.
  const sizes = new Set();
  while (!answered() && Date.now() < answeredAt) { sizes.add(await band('md')); await sleep(100); }
  check('the fake agent answered', answered());
  const landedAt = Date.now() + 3500; // the store poll, then the band's rest; the fake's turn runs out
  while (Date.now() < landedAt) { sizes.add(await band('md')); await sleep(100); }
  check('a Send leaves the band at full, through the answer', [...sizes].join() === 'full', [...sizes]);

  // The agent's write to the open doc is new content: full. Out of a roll-up
  // by typing, since the write answers what was typed.
  const docText = () => fs.readFileSync(path.join(conversation, 'first.md'), 'utf8');
  await typeLine('work a while');
  check('typing a prompt rolls the viewer up', await waitBand('md', 'hidden', 2000) === 'hidden', await band('md'));
  check("the agent's write brings it up full", await waitBand('md', 'full', 6000) === 'full', await band('md'));
  check('in the three columns', await inColumns());
  await sleep(1500);

  // Out of a split picked by hand to watch the agent: from the three
  // columns the reader leaves for the terminal by a press on their bar,
  // and the split is the modifier on the handle and again on the bar.
  await pressViewBar(page);
  check('a press on the columns\' bar rolls the viewer up', await waitBand('md', 'hidden', 3000) === 'hidden', await band('md'));
  await sleep(450);
  await typeLine('work a while');
  await pressBandBar({ modifier: true });
  check('a modifier-click on the handle opens the two pages', await waitBand('md', 'full', 2000) === 'full', await band('md'));
  await sleep(450);
  await pressBandBar({ modifier: true });
  check('and one on their bar the split', await waitBand('md', 'golden', 2000) === 'golden', await band('md'));
  check("the split gives way to the agent's write", await waitBand('md', 'full', 6000) === 'full', await band('md'));
  check('which leaves the pages up', !(await page.locator('.md-column-focus').count()));
  await sleep(1500);

  // A band rolled up by hand stays up through the agent's next write.
  await typeLine('work twice');
  await waitBand('md', 'hidden', 2000);
  check('the first write brings it up', await waitBand('md', 'full', 6000) === 'full', await band('md'));
  await inColumns();
  await sleep(450); // a step swallows clicks off the bar for a beat
  await pressViewBar(page);
  check('the bar rolls it up by hand', await waitBand('md', 'hidden', 2000) === 'hidden', await band('md'));
  const secondAt = Date.now() + 8000;
  const writesInDoc = () => (docText().match(/The agent wrote this/g) || []).length;
  while (writesInDoc() < 4 && Date.now() < secondAt) await sleep(100); // this turn's second, the fourth in all
  await sleep(2500); // the doc poll has seen the second write
  check('a roll-up by hand holds through the next write', await band('md') === 'hidden', await band('md'));

  // A click on the terminal under the split rolls the viewer up. A click
  // on the handle brings the document back in the three columns, and the
  // size chord from them is the two pages, then the split.
  await pressBandBar();
  check('a click on the handle brings it back in the three columns', await waitBand('md', 'full', 2000) === 'full' && await inColumns(), await band('md'));
  await sleep(1500);
  await showPages(app, page);
  await sleep(450);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('viewer-shortcut', 'size'));
  await waitBand('md', 'golden', 2000);
  // The band has stopped shrinking: from full it reaches the window's edge.
  let bandBottom = -1;
  for (let i = 0; i < 20; i++) {
    const now = await page.evaluate(() => document.querySelector('.vb-shell.vb-md').getBoundingClientRect().bottom);
    if (now === bandBottom) break;
    bandBottom = now;
    await sleep(100);
  }
  // Halfway down the terminal below the band (a laptop clamps the window's height).
  const terminalY = await page.evaluate(() => (document.querySelector('.vb-shell.vb-md').getBoundingClientRect().bottom + window.innerHeight) / 2);
  await page.mouse.click(300, terminalY);
  check('a click on the terminal rolls the split up', await waitBand('md', 'hidden', 2000) === 'hidden', await band('md'));
  await pressBandBar({ modifier: true });
  await waitBand('md', 'full', 2000);
  await sleep(450);

  // Typing in the viewer never resizes it.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('viewer-shortcut', 'size'));
  check('the size chord drops to golden', await waitBand('md', 'golden', 2000) === 'golden', await band('md'));
  await page.locator('.primary .md-viewer-body p').filter({ hasText: 'second paragraph' }).click();
  await page.keyboard.type('Another thought.');
  await sleep(800);
  check('typing a comment at golden leaves the size alone', await band('md') === 'golden', await band('md'));
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // A handoff while the user types in the terminal: a toast, not a band.
  await page.locator('.vb-shell.vb-md .vb-close').dispatchEvent('click');
  await waitBand('md', 'closed', 2000);
  await typeLine('review later');
  await page.keyboard.type('abc'); // still typing when the link lands
  check('a review link arriving mid-typing toasts', await waitToast('a review', 5000));
  check('and opens nothing', await band('web') === 'none', await band('web'));
} finally {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
