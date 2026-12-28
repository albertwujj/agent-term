// What the user sends from the window while its terminal is in Chrome's panel: a
// comment on a document, or on a review, sent or put in the prompt, brings the
// terminal back beside it, once the CLI has all of the message. One that waits
// does not. And while the terminal is away, no key pressed in the window reaches it.
//
// Chrome and the panel are run as in chrome-panel.mjs, the panel's page as a tab;
// the review is as in review-terminal-thread.mjs. Nothing of main's is stubbed.
// Run after npm run build: node test/e2e/chrome-panel-send.mjs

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
if (!CHROME || !fs.existsSync(CHROME)) { console.log('SKIP chrome panel send: no Google Chrome here'); process.exit(0); }

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-send-')));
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
  said.push(...Array.from({ length: 9 }, (_, i) => 'message row ' + (i + 1)));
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
    args: ['--no-sandbox', `--user-data-dir=${userData}`, CHECKOUT_DIR],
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

  context = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME, headless: !process.env.AGENT_TERM_E2E_WINDOW, viewport: { width: 380, height: 700 },
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'],
  });
  await context.route('https://example.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<title>One</title><p>one' }));
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: path.join(userData, 'chrome-panel', 'extension') });
  const panel = await context.newPage();
  panel.on('pageerror', (error) => errors.push(`panel: ${error.message}`));
  await panel.goto(`chrome-extension://${id}/panel.html`);

  const send = (channel, ...args) => app.evaluate(({ BrowserWindow }, [name, rest]) => BrowserWindow.getAllWindows()[0].webContents.send(name, ...rest), [channel, args]);
  const inPanel = () => panel.evaluate(() => !!window.agentTermPanel && !document.body.classList.contains('sheet'));
  const covered = () => page.locator('.at-panel-cover').count();
  const hasKeyboard = () => page.evaluate(() => !!document.activeElement.closest('#terminal'));
  const picture = async (name) => { if (shots) { await sleep(500); await page.screenshot({ path: path.join(shots, `send-${name}.png`) }); } };
  // Taken in the panel, and quiet after the change of width.
  const away = async (button) => {
    await panel.click(`text=${button}`);
    await until('the terminal in the panel', async () => (await inPanel()) && (await covered()));
    await sleep(900);
    return told().length;
  };
  // Back in the window, with the panel offering to take it again. What the CLI
  // was told since: all of the message before the change of width.
  const back = async (what, from) => {
    await until(`${what}: the terminal is back`, async () => !(await covered()) && !(await inPanel()));
    await until(`${what}: the width too`, () => told().slice(from).some(([kind]) => kind === 'size'));
    await sleep(400);
    const since = told().slice(from);
    const size = since.findIndex(([kind]) => kind === 'size');
    const message = since.slice(0, size).map(([, text]) => text).join('');
    assert.ok(since.slice(size).every(([kind]) => kind === 'size'), `${what}: nothing after it: ${JSON.stringify(since)}`);
    assert.match(await panel.textContent('#sheet'), /This terminal is in AgentTerm/);
    return message;
  };

  // ---- a document ----

  await panel.evaluate(haveSession());
  await until('the terminal in the panel', async () => (await inPanel()) && (await covered()));
  await sleep(600);
  await page.keyboard.type('lost');
  await sleep(300);
  assert.ok(!told().some(([, text]) => /l|o|s|t/.test(text)), `no key gets there: ${JSON.stringify(told())}`);
  await page.evaluate(() => document.querySelector('.xterm-helper-textarea').focus());
  assert.equal(await hasKeyboard(), false, 'nor has it the keyboard when it is given it');

  await page.locator('.at-panel-words button:text-is("Take back"):visible').first().click();
  await until('back', async () => !(await covered()));
  await sleep(600);
  await send('viewer-shortcut', 'selector');
  await page.locator('.at-vsel-row', { hasText: 'plan.md' }).first().click();
  await page.waitForSelector('.vb-shell.vb-md.open .md-viewer-body h1');
  await page.waitForSelector('.at-terminal-side.right.ready');
  await sleep(800);
  const comment = async (words, opening) => {
    const at = await page.evaluate((start) => {
      const el = [...document.querySelectorAll('.primary .md-viewer-body p')].find((one) => one.textContent.trim().startsWith(start) && one.getClientRects().length);
      const box = el.getBoundingClientRect();
      return { x: box.left + 40, y: box.top + 12 };
    }, opening);
    await page.mouse.click(at.x, at.y);
    await sleep(300);
    await page.keyboard.type(words);
    await page.waitForSelector('.md-comment-card textarea');
  };
  // Every line of the talk, read off the copy the panel has.
  const allThere = async (when) => {
    const rows = await panel.evaluate(() => {
      const buffer = window.agentTermPanel.terminal.buffer.active;
      return Array.from({ length: buffer.length }, (_, y) => buffer.getLine(y).translateToString(true));
    });
    const missing = Array.from({ length: 60 }, (_, i) => `line ${i + 1} of the talk`).filter((line) => !rows.includes(line));
    assert.deepEqual(missing, [], when);
  };
  const card = (label) => page.locator('.md-comment-card').getByRole('button', { name: label }).click();

  let from = await away('Take back');
  await picture('away');
  await comment('Make it shorter.', 'The first');
  await card(/^Send/);
  let message = await back('sent on a document', from);
  assert.match(message, /plan\.md/);
  assert.ok(message.endsWith('\r'), `sent before the width changes: ${JSON.stringify(message)}`);
  assert.equal(await hasKeyboard(), false, 'the document keeps the keyboard');
  assert.ok(await page.locator('.vb-shell.vb-md.open').count(), 'and stays open');
  await picture('sent');

  // One that waits: written, and left for another paragraph.
  from = await away('Take back');
  await allThere('no line went with the message');
  await comment('Say why.', 'The second');
  await page.mouse.click(...await page.evaluate(() => {
    const box = document.querySelector('.primary .md-viewer-body h1').getBoundingClientRect();
    return [box.left + 30, box.top + box.height / 2];
  }));
  await until('it waits', () => page.evaluate(() => /1/.test((document.querySelector('.md-full-view-pending:not([hidden]) .md-full-view-count') || {}).textContent || '')));
  await sleep(1200);
  assert.ok((await inPanel()) && (await covered()), 'the terminal stays in Chrome');
  assert.equal(told().length, from);

  // Put in the prompt, with the one that waited, and gone on with there.
  await comment('And who decides.', 'The first');
  await card('To prompt');
  message = await back('put in the prompt', from);
  assert.match(message, /plan\.md/);
  assert.ok(!message.includes('\r') && message.endsWith('\n\n'), `not sent: ${JSON.stringify(message)}`);
  await until('the terminal has the keyboard', hasKeyboard);
  const before = told().length;
  await page.keyboard.type('k');
  await until('a key reaches the CLI', () => told().slice(before).some(([, text]) => text === 'k'));
  await picture('to-prompt');

  // ---- a review ----

  await send('viewer-shortcut', 'selector');
  await page.locator('.at-vsel-row', { hasText: 'main' }).first().click();
  await page.waitForSelector('.vb-shell.vb-web.open', { timeout: 30_000 });
  await until('its comment to send', () => page.locator('.vb-content .md-full-view-send:visible').count(), 30_000);
  await sleep(1500);
  from = await away('Take back');
  await page.locator('.vb-content .md-full-view-send:visible').click();
  message = await back('sent on a review', from);
  assert.match(message, /review:\/\//);
  assert.ok(message.endsWith('\r'));
  await away('Take back');
  await allThere('nor with the review\'s');

  assert.deepEqual(errors, []);
  console.log('PASS chrome panel send: what is sent in the window brings the terminal back to it');
} catch (error) {
  if (app) console.log((await followMainLog(app).then((log) => log.text, () => '')).split('\n').filter((l) => /\[(panel|submit|to-prompt|cli)\]/.test(l)).slice(-14).join('\n'));
  console.log(JSON.stringify(told().slice(-8)).slice(0, 1200));
  if (app && shots) await (await app.firstWindow()).screenshot({ path: path.join(shots, 'send-failed.png') }).catch(() => {});
  throw error;
} finally {
  if (context) await context.close().catch(() => {});
  if (app) await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
