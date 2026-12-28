// One Send for all that waits (src/renderer.js, takeForView): comments on the
// terminal, in the document or the review that is open though rolled up, and in
// Chrome's panel. Every bar counts all of it, and a Send, a To prompt or a Discard
// from any of them takes it.
//
// Set up as chrome-panel-send.mjs is, which has what a Send does to where the
// terminal is. Without Google Chrome the part with the panel is left out.
// Run after npm run build: node test/e2e/send-all.mjs

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { launchElectron, followMainLog, CHECKOUT_DIR } from './electron.mjs';
import { haveSession } from './panel-session.mjs';

const require = createRequire(import.meta.url);
const CHROME = process.env.AGENT_TERM_CHROME || {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  linux: '/usr/bin/google-chrome',
}[process.platform];

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-all-')));
const userData = path.join(tmp, 'app');
const profile = path.join(tmp, 'chrome');
const [bin, project] = ['bin', 'project'].map((name) => path.join(tmp, name));
for (const dir of [bin, path.join(project, 'docs')]) fs.mkdirSync(dir, { recursive: true });
const shots = process.env.AGENT_TERM_SHOTS;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, check, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(50);
  }
}

// ---- a project with a document, a review, and a CLI that notes what it is told ----

const git = (...args) => execFileSync('git', args, { cwd: project, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'e2e');
git('config', 'user.email', 'e2e@example.invalid');
const code = (word) => ['def limit(tenant):', ...Array.from({ length: 12 }, (_, i) => `    ${word}_${i} = ${i}`), ''].join('\n');
fs.writeFileSync(path.join(project, 'docs/plan.md'), `# The plan\n\n${'The first paragraph has some words in it to read. '.repeat(6)}\n\nThe second one is short.\n`);
fs.writeFileSync(path.join(project, 'limits.py'), code('a'));
for (const guide of ['md/user-intent.md', 'code/produce-review.md']) {
  fs.mkdirSync(path.join(project, 'ai/agent-threads', path.dirname(guide)), { recursive: true });
  fs.writeFileSync(path.join(project, 'ai/agent-threads', guide), '# A guide (stub)\n');
}
git('add', '.');
git('commit', '-qm', 'Base');
const base = git('rev-parse', 'HEAD');
fs.writeFileSync(path.join(project, 'limits.py'), code('b'));
git('commit', '-qam', 'Rename');
const reviews = path.join(project, '.git/review/main');
fs.mkdirSync(reviews, { recursive: true });
const review = path.join(reviews, 'main.md');
fs.writeFileSync(review, `---\nrange: ${base}..${git('rev-parse', 'HEAD')}\n---\n\n## The names\n\nThe names are new.\n\n:::diff limits.py L1-13\n`);
fs.writeFileSync(path.join(reviews, 'main-comments.json'), JSON.stringify({ version: 1, turn: 0, threads: [
  { id: 'names', anchor: { path: 'limits.py', side: 'new', line: '3', snippet: '    b_1 = 1' }, anchor_status: 'ok',
    messages: [{ author: 'user', body: 'Why b?', ts: Date.now() - 60_000 }] },
] }));

const LINK = 'https://example.com/c/1';
const toldFile = path.join(tmp, 'told');
fs.writeFileSync(toldFile, '');
const told = () => fs.readFileSync(toldFile, 'utf8').split('\n').filter(Boolean).map((one) => JSON.parse(one));
fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}
const note = (what) => require('fs').appendFileSync(${JSON.stringify(toldFile)}, JSON.stringify(what) + '\\n');
process.stdout.write('\\x1b]0;✳ Claude Code\\x07\\x1b[?2004h');
// Drawn inline, as Claude Code is: a message it is sent shows a moment later, and
// pushes rows off the screen; for a new width it clears the screen and prints the
// last rows of all it has by then.
const said = Array.from({ length: 60 }, (_, i) => 'line ' + (i + 1) + ' of the talk');
said.push('Wrote docs/plan.md', 'review://${review}', 'See ${LINK}');
let drawn = 0;
const draw = () => { process.stdout.write(said.slice(drawn).map((row) => row + '\\r\\n').join('')); drawn = said.length; };
draw();
process.stdin.setRawMode(true);
process.stdin.on('data', (data) => {
  note(['told', String(data)]);
  process.stdout.write('.\\b');
  if (!String(data).endsWith('\\r')) return;
  said.push(...Array.from({ length: 2 }, (_, i) => 'message row ' + (i + 1)));
  setTimeout(draw, 150);
});
process.stdout.on('resize', () => {
  note(['size', process.stdout.columns]);
  process.stdout.write('\\x1b[2J\\x1b[H');
  drawn = Math.max(0, said.length - process.stdout.rows);
  draw();
});
`, { mode: 0o755 });

let app;
let context;
try {
  app = await launchElectron({
    executablePath: require('electron'),
    args: ['--no-sandbox', '--disable-gpu', `--user-data-dir=${userData}`, CHECKOUT_DIR],
    env: {
      ...process.env, AGENT_TERM_CHROME_PANEL: '1',
      AGENT_TERM_CHROME_HOSTS_DIR: path.join(profile, 'NativeMessagingHosts'), AGENT_TERM_START_CWD: project,
    },
    timeout: 45_000,
  });
  const log = await followMainLog(app);
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(`window: ${error.message}`));
  page.setDefaultTimeout(10_000);
  await page.waitForSelector('.xterm-helper-textarea', { timeout: 30_000 });
  await until('panel server', () => /\[panel\] ready/.test(log.text));
  await app.evaluate(({ app: electron, BrowserWindow }) => { // a test takes no focus
    const win = BrowserWindow.getAllWindows()[0];
    win.setContentSize(1600, 900);
    win.show = () => {};
    win.focus = () => {};
    electron.focus = () => {};
  });
  await sleep(1200);
  await page.keyboard.press('Escape');
  await page.keyboard.type(`PATH='${bin}':"$PATH"\n`);
  await page.keyboard.type('claude\n');
  await until('the CLI', () => page.evaluate((link) => document.querySelector('.xterm-rows').textContent.includes(link), LINK));

  const send = (channel, ...args) => app.evaluate(({ BrowserWindow }, [name, rest]) => BrowserWindow.getAllWindows()[0].webContents.send(name, ...rest), [channel, args]);
  const picture = async (target, name) => { if (shots) { await sleep(500); await target.screenshot({ path: path.join(shots, `all-${name}.png`) }); } };
  const drafts = () => { try { return JSON.parse(fs.readFileSync(path.join(project, 'docs/.agent-threads/plan-comments.json'), 'utf8')).threads.filter((t) => !t.messages.some((m) => m.turn)).map((t) => t.messages[0].body); } catch { return []; } };

  // The bar that counts, wherever it is: its words in full, and its buttons.
  const bar = (target) => target.evaluate(() => {
    const el = [...document.querySelectorAll('.at-waiting')].find((one) => one.getClientRects().length);
    if (!el) return '';
    const count = el.querySelector('.at-waiting-count');
    return /waiting$/.test(count.textContent) ? count.title.split('. ')[0] : count.textContent;
  });
  const says = (target, words) => until(`a bar that says "${words}"`, async () => (await bar(target)) === words)
    .catch(async (error) => { throw new Error(`${error.message}, not "${await bar(target)}"`); });
  const press = (target, name) => target.locator('.at-waiting button:visible', { hasText: name }).first().click();
  // What the CLI got since: one message with all of `parts`, each once.
  let from = 0;
  const got = async (what, parts, { end = '\r' } = {}) => {
    const text = () => told().slice(from).filter(([kind]) => kind === 'told').map(([, one]) => one).join('');
    await until(`${what}: the message`, () => text().endsWith(end));
    await sleep(500);
    for (const part of parts) assert.equal(text().split(part).length, 2, `${what}: "${part}" once in ${JSON.stringify(text())}`);
    assert.equal(text().split('\r').length, end === '\r' ? 2 : 1, `${what}: one message`);
    from = told().length;
  };

  // The middle of a word that is on a page, in either kind of the terminal's rows.
  const find = (target, row, word) => target.evaluate(([start, wanted]) => {
    for (const el of document.querySelectorAll('#above > div, .xterm-rows > div')) {
      if (!el.textContent.replace(/\u00a0/g, ' ').startsWith(start)) continue;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      let left = nodes.map((node) => node.data).join('').indexOf(wanted) + 1;
      for (const node of nodes) {
        if (left < node.length) {
          const range = document.createRange();
          range.setStart(node, left);
          range.setEnd(node, left + 1);
          const box = range.getBoundingClientRect();
          const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          if (document.elementFromPoint(at.x, at.y)?.closest('button, .at-waiting, .at-terminal-row, .terminal-comment-footer')) break; // under a bar
          return at;
        }
        left -= node.length;
      }
    }
    return null;
  }, [row, word]);
  const onTerminal = async (target, words, { leave = true } = {}) => {
    const at = await until('a line of the talk', () => find(target, 'line 5', 'talk'));
    await target.mouse.dblclick(at.x, at.y);
    await target.waitForSelector('.terminal-comment-selection-hint');
    await target.keyboard.type(words);
    await target.waitForSelector('.terminal-comment-bubble textarea');
    if (!leave) return;
    await target.mouse.click(at.x + 120, at.y);
    await target.waitForSelector('.terminal-comment-bubble', { state: 'detached' });
  };
  const inDocument = async (words) => {
    const at = await until('the paragraph', () => page.evaluate(() => {
      const el = [...document.querySelectorAll('.primary .md-viewer-body p')].find((one) => one.textContent.trim().startsWith('The first') && one.getClientRects().length);
      if (!el) return null;
      // Inside a word, whatever the font: between two, typing edits the text.
      const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
      const range = document.createRange();
      const at = text.data.indexOf('paragraph');
      range.setStart(text, at); range.setEnd(text, at + 'paragraph'.length);
      const box = range.getBoundingClientRect();
      return box.top > 0 && { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    }));
    await page.mouse.click(at.x, at.y);
    await sleep(300);
    await page.keyboard.type(words);
    await page.waitForSelector('.md-comment-card textarea');
    await page.mouse.click(...await page.evaluate(() => {
      const box = document.querySelector('.primary .md-viewer-body h1').getBoundingClientRect();
      return [box.left + 30, box.top + box.height / 2];
    }));
    await page.waitForSelector('.md-comment-card', { state: 'detached' });
    await until(`"${words}" is kept`, () => drafts().includes(words));
  };
  const pick = async (row) => {
    await send('viewer-shortcut', 'selector');
    await page.locator('.at-vsel-row', { hasText: row }).first().click();
  };
  const shown = () => page.waitForSelector('.vb-shell.vb-md.open .md-viewer-body h1').then(() => sleep(900));
  const rollUp = async () => { // a press on the bar of the three columns
    const at = await page.evaluate(() => {
      const box = [...document.querySelectorAll('.md-full-view-bar')].find((el) => el.getClientRects().length).getBoundingClientRect();
      return { x: box.left + box.width * 0.3, y: box.top + box.height / 2 };
    });
    await page.mouse.click(at.x, at.y);
    await page.waitForSelector('.vb-shell.hidden');
    await sleep(700);
  };
  const show = async () => { await send('viewer-shortcut', 'toggle'); await shown(); };

  // ---- the terminal's row, with a document rolled up ----

  await pick('plan.md');
  await shown();
  await inDocument('Make it shorter.');
  await says(page, '1 comment');
  await rollUp();
  await says(page, '1 in plan.md');
  await onTerminal(page, 'About this line.');
  await says(page, '1 comment · 1 in plan.md');
  await picture(page, 'row');
  // Its count goes through both.
  await press(page, 'comment');
  await page.waitForSelector('.terminal-comment-bubble textarea');
  assert.ok(await page.locator('.terminal-comment-bubble button', { hasText: 'Send all (2)' }).count(), 'a composer counts both too');
  await press(page, 'plan.md');
  await shown();
  assert.equal(await page.locator('.terminal-comment-bubble').count(), 0, 'the one that was open waits again');
  await says(page, '1 comment · 1 on the terminal');
  await rollUp();
  from = told().length;
  await press(page, 'Send');
  await got('from the row', ['About this line.', 'plan.md']);
  await says(page, '');
  await until('the document\'s is sent', () => drafts().length === 0);
  assert.ok(await page.locator('.vb-shell.hidden').count(), 'the document stays rolled up');
  console.log('PASS the terminal\'s row counts and sends what waits in a document that is rolled up');

  await show();
  assert.equal(await bar(page), '', 'nothing waits in the document');
  await inDocument('Say why.');
  await rollUp();
  await onTerminal(page, 'And this one.');
  await press(page, 'Discard');
  await until('it asks', () => page.locator('.at-waiting-discard', { hasText: 'Discard all 2?' }).count());
  await sleep(450); // no double click
  await press(page, 'Discard');
  await says(page, '');
  await until('the draft is gone', () => drafts().length === 0);
  assert.deepEqual(told().slice(from).filter(([kind]) => kind === 'told'), [], 'nothing was sent');
  console.log('PASS and takes both back');

  // ---- with a review ----

  await pick('main');
  await page.waitForSelector('.vb-shell.vb-web.open', { timeout: 30_000 });
  await until('its comment to send', () => page.locator('.vb-content .md-full-view-send:visible').count(), 30_000);
  await sleep(1200);
  await rollUp();
  await says(page, '1 in the review');
  await onTerminal(page, 'On the talk.', { leave: false });
  from = told().length;
  await page.keyboard.press('Enter');
  await got('from a composer', ['On the talk.', 'review://']);
  await says(page, '');
  assert.match(JSON.stringify(JSON.parse(fs.readFileSync(path.join(reviews, 'main-comments.json'), 'utf8')).threads[0].messages[0]), /"turn":1/, 'the review\'s is recorded as sent');
  assert.equal(await page.locator('.terminal-comment-bubble').count(), 0);
  console.log('PASS and what waits in a review, from a comment\'s own Send');

  // ---- Chrome's panel ----

  if (!CHROME || !fs.existsSync(CHROME)) console.log('SKIP the panel: no Google Chrome here');
  else {
    await pick('plan.md');
    await shown();
    await inDocument('From the window.');
    context = await chromium.launchPersistentContext(profile, {
      executablePath: CHROME, headless: !process.env.AGENT_TERM_E2E_WINDOW, viewport: { width: 380, height: 700 },
      ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'],
    });
    const cdp = await context.browser().newBrowserCDPSession();
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: path.join(userData, 'chrome-panel', 'extension') });
    const panel = await context.newPage();
    panel.on('pageerror', (error) => errors.push(`panel: ${error.message}`));
    await panel.goto(`chrome-extension://${id}/panel.html`);
    const inPanel = () => panel.evaluate(() => !!window.agentTermPanel && !document.body.classList.contains('sheet'));
    const covered = () => page.locator('.at-panel-cover').count();
    const away = async () => { await until('the terminal in the panel', async () => (await inPanel()) && (await covered())); await sleep(900); };
    await panel.evaluate(haveSession());
    await away();

    await says(panel, '1 in plan.md');
    await says(page, '1 comment');
    await onTerminal(panel, 'From the panel.');
    await says(panel, '1 comment · 1 in plan.md');
    await says(page, '1 comment · 1 on the terminal');
    await picture(panel, 'panel');
    from = told().length;
    await press(panel, 'Send');
    await got('from the panel', ['From the panel.', 'plan.md']);
    await says(panel, '');
    await says(page, '');
    assert.ok((await inPanel()) && (await covered()), 'the terminal stays in the panel');
    await until('the document\'s is sent', () => drafts().length === 0);
    console.log('PASS the panel counts and sends what waits in the window');

    await inDocument('Another one.');
    await onTerminal(panel, 'Not sent yet.', { leave: false });
    await says(page, '1 comment · 1 on the terminal');
    await picture(page, 'window');
    from = told().length;
    await press(page, 'Send');
    await until('the terminal is back', async () => !(await covered()) && !(await inPanel()));
    await got('from the window', ['Not sent yet.', 'plan.md']);
    await sleep(800);
    await says(page, '');
    assert.equal(await page.locator('.terminal-comment-mark').count(), 0, 'and the panel\'s did not come back with it');
    console.log('PASS the window counts and sends what waits in the panel, one being written too');

    await panel.click('text=Take back');
    await away();
    await inDocument('Never mind.');
    await says(panel, '1 in plan.md');
    await press(panel, 'Discard');
    await says(panel, '');
    await says(page, '');
    await until('the draft is gone', () => drafts().length === 0);
    await onTerminal(panel, 'Nor this.');
    await inDocument('Or that.');
    await press(page, 'Discard');
    await until('it asks', () => page.locator('.at-waiting-discard', { hasText: 'Discard all 2?' }).count());
    await sleep(450);
    await press(page, 'Discard');
    await says(page, '');
    await says(panel, '');
    assert.equal(await panel.locator('.terminal-comment-mark').count(), 0);
    assert.ok(await inPanel(), 'a Discard brings no terminal back');
    console.log('PASS and each takes back the other\'s');
  }

  assert.deepEqual(errors, []);
  console.log('PASS one Send for all that waits');
} catch (error) {
  if (app) console.log((await followMainLog(app).then((log) => log.text, () => '')).split('\n').filter((l) => /\[(panel|submit|to-prompt|cli)\]/.test(l)).slice(-14).join('\n'));
  console.log(JSON.stringify(told().slice(-6)).slice(0, 1500));
  if (app && shots) await (await app.firstWindow()).screenshot({ path: path.join(shots, 'all-failed.png') }).catch(() => {});
  if (context && shots) await context.pages().at(-1).screenshot({ path: path.join(shots, 'all-failed-panel.png') }).catch(() => {});
  throw error;
} finally {
  if (context) await context.close().catch(() => {});
  if (app) await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
