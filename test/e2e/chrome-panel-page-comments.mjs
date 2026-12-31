// Comments on the web page beside the panel, end to end: the app, and Chrome's
// real side panel over pages of the kinds that make it hard. What is picked out
// gets a button only while the panel has a terminal. What is written goes to the
// CLI with the text around it, past the page and its keys; one that is left waits
// with the others wherever the terminal goes; and a page is not loaded again
// under one being written.
//
// Run after npm run build: node test/e2e/chrome-panel-page-comments.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { launchElectron, followMainLog, CHECKOUT_DIR } from './electron.mjs';
import { asClaude } from './fake-cli.mjs';
import { haveSession } from './panel-session.mjs';

const require = createRequire(import.meta.url);
const CHROME = process.env.AGENT_TERM_CHROME || {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  linux: '/usr/bin/google-chrome',
}[process.platform];
if (!CHROME || !fs.existsSync(CHROME)) { console.log('SKIP chrome panel page comments: no Google Chrome here'); process.exit(0); }

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-pagenote-')));
const userData = path.join(tmp, 'app');
const profile = path.join(tmp, 'chrome');
const shots = process.env.AGENT_TERM_SHOTS;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, check, ms = 12_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(25);
  }
}

// A review as Gerrit builds one: trees in trees, closed ones too, text that is
// given to a slot, line numbers that cannot be picked out. It notes every key it
// sees, and how often it was loaded.
const review = `<!DOCTYPE html><title>Change 101  "Shorter"</title>
<style>body { margin: 30px; font: 16px sans-serif; } dialog { width: 400px; }</style>
<p id="intro">Before the review.</p>
<the-diff></the-diff>
<the-comment><p slot="body">The first line of the draft.</p><p slot="body">This sentence is much too long.</p><p slot="body">Its last line.</p></the-comment>
<p id="split">A high<b>ligh</b>ted word.</p>
<p id="mine" contenteditable>Words being written.</p>
<textarea id="edit" rows="2" cols="40">A saved draft open for editing.</textarea>
<button id="ask">reply</button>
<dialog id="reply"><p id="indialog">Words in a dialog.</p></dialog>
<script>
  window.keys = [];
  for (const type of ['keydown', 'keypress', 'input']) addEventListener(type, (event) => keys.push(type + ' ' + (event.key || event.data)), true);
  addEventListener('message', (event) => keys.push('message ' + JSON.stringify(event.data)));
  const tree = (name, mode, html) => customElements.define(name, class extends HTMLElement {
    connectedCallback() { (this.tree = this.attachShadow({ mode })).innerHTML = html; if (mode === 'closed') window[name] = this.tree; }
  });
  tree('the-line', 'open', '<span style="user-select:none">17</span> <code style="white-space:pre"><slot></slot></code>');
  tree('the-diff', 'closed', '<svg width="10" height="10"><path d="M0 0h5v5z"/></svg><the-line style="display:block">  if (ready) {</the-line><the-line style="display:block" class="two">    return parse(token);</the-line><the-line style="display:block">  }</the-line>');
  tree('the-comment', 'open', '<div style="user-select:none">Edit <i style="user-select:text">DRAFT</i></div><div class="body"><slot name="body"></slot></div>');
  document.getElementById('ask').onclick = () => document.getElementById('reply').showModal();
</script>`;
let loads = 0;
const site = http.createServer((request, response) => {
  response.setHeader('content-type', 'text/html');
  if (request.url === '/closed') {
    response.setHeader('content-security-policy', "default-src 'none'; script-src 'unsafe-inline'");
    response.setHeader('cross-origin-embedder-policy', 'require-corp');
    response.end('<title>Closed off</title><p id="intro">A page that lets nothing in.</p>');
    return;
  }
  if (request.url === '/takes') { // the keyboard, for a field of its own, a moment after each press
    response.end(`<title>Takes the keyboard</title><p id="intro">Another page.</p><input id="own">
      <script>addEventListener('mouseup', () => setTimeout(() => own.focus(), 300));</script>`);
    return;
  }
  if (request.url === '/slips') { // out of the frame again as it loads, on a site that lets no frame take it
    response.setHeader('permissions-policy', 'focus-without-user-activation=()');
    response.end(`<title>Slips</title><p id="intro">Another page.</p>
      <script>addEventListener('blur', () => setTimeout(() => window.focus(), 0), { once: true });</script>`);
    return;
  }
  if (request.url.startsWith('/c/')) loads += 1;
  response.end(request.url.startsWith('/c/') ? review : '<title>Elsewhere</title><p id="intro">Another page.</p>');
});
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${site.address().port}`;
const url = `${base}/c/build/+/101`;

const heardFile = path.join(tmp, 'heard');
const sayFile = path.join(tmp, 'say');
const cli = path.join(tmp, 'cli.js');
fs.writeFileSync(cli, `
const fs = require('fs');
process.kill(process.pid, 'SIGSTOP'); // as with Ctrl+Z, until fg
fs.writeFileSync(${JSON.stringify(heardFile)}, '');
fs.writeFileSync(${JSON.stringify(sayFile)}, '');
process.stdout.write('\\x1b[?2004h');
process.stdin.setRawMode(true);
process.stdin.on('data', (data) => {
  if (data.includes(3)) process.exit(0);
  fs.appendFileSync(${JSON.stringify(heardFile)}, data);
  process.stdout.write('.');
});
let said = 0;
setInterval(() => {
  const all = fs.readFileSync(${JSON.stringify(sayFile)}, 'utf8');
  if (all.length > said) { process.stdout.write(all.slice(said).replace(/\\n/g, '\\r\\n')); said = all.length; }
}, 50);
console.log('cli READY');
`);
const heard = () => fs.readFileSync(heardFile, 'utf8');
const message = () => heard().replaceAll('\x1b[201~\x1b[200~', ''); // what is quoted and the words are pastes of their own
const errors = [];
let app;
let context;
try {
  app = await launchElectron({
    executablePath: require('electron'),
    args: ['--no-sandbox', `--user-data-dir=${userData}`, CHECKOUT_DIR],
    env: {
      ...process.env, AGENT_TERM_START_CWD: tmp, AGENT_TERM_CHROME_PANEL: '1',
      AGENT_TERM_CHROME_HOSTS_DIR: path.join(profile, 'NativeMessagingHosts'),
    },
    timeout: 45_000,
  });
  const log = await followMainLog(app);
  const win = await app.firstWindow();
  win.on('pageerror', (error) => errors.push(`window: ${error.message}`));
  await win.waitForSelector('.xterm-helper-textarea', { state: 'attached', timeout: 30_000 });
  await until('panel server', () => /\[panel\] ready/.test(log.text));
  await app.evaluate(({ app: electron, BrowserWindow }) => { // a test takes no focus from whoever is at the screen
    const one = BrowserWindow.getAllWindows()[0];
    one.show = () => {};
    one.focus = () => {};
    electron.focus = () => {};
  });
  await sleep(1000);
  await win.keyboard.press('Escape');
  const waitingInWindow = () => win.evaluate(() => { const el = document.querySelector('.terminal-comment-footer-count'); return el ? el.textContent : ''; });

  context = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME, headless: !process.env.AGENT_TERM_E2E_WINDOW, viewport: null,
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging', '--window-size=1400,900'],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: path.join(userData, 'chrome-panel', 'extension') });
  const page = await context.newPage();
  // As in a browser that is used: Playwright has every frame believe it has the keyboard.
  await (await context.newCDPSession(page)).send('Emulation.setFocusEmulationEnabled', { enabled: false });

  // ---- the page ----

  // What the extension has over the page: the button or the box, by its place.
  const layers = (on = page) => on.evaluate(() => [...document.querySelectorAll('[popover="manual"]')].map((el) => { const { x, y, width, height } = el.getBoundingClientRect(); return { x, y, width, height }; }));
  const button = (on = page) => until('the button', async () => (await layers(on)).find(({ width, height }) => width > 40 && width < 280 && height > 15));
  const theBox = (on = page) => until('the box', async () => (await layers(on)).find(({ width, height }) => width > 280 && height > 110));
  const nothing = (what, on = page) => until(what, async () => (await layers(on)).length === 0);
  // Drags over a word or more, wherever it is in the page.
  async function pick(where, on = page) {
    await on.bringToFront(); // as a real press does, from the panel
    await on.evaluate(() => getSelection().removeAllRanges()); // a drag of what is picked out moves it
    const box = await on.evaluate(where);
    await on.mouse.move(box.left + 1, box.top + box.height / 2);
    await on.mouse.down();
    await on.mouse.move(box.right - 1, box.bottom - 5, { steps: 5 });
    await on.mouse.up();
  }
  const pressButton = async (on = page) => { const at = await button(on); await on.mouse.click(at.x + at.width / 2, at.y + at.height / 2); };
  const inFrame = async (check, on = page) => { const frame = on.frames().find((one) => one.url().includes('box.html')); return frame ? Promise.race([frame.evaluate(check).catch(() => null), sleep(1000)]) : null; }; // one still loading may never answer
  const boxReady = (on = page) => until('the box takes the keys', () => inFrame(() => document.hasFocus() && document.activeElement.localName === 'textarea', on));
  const marked = (on = page) => on.evaluate(() => (CSS.highlights.has('agent-term-comment') ? CSS.highlights.get('agent-term-comment').size : 0));
  const keys = () => page.evaluate(() => { const all = window.keys; window.keys = []; return all; });
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `page-${name}.png`) }); };
  // Of the box, once it is drawn: the page can be before it.
  const boxShot = async (name) => { if (shots) { await inFrame(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))); await sleep(100); await shot(name); } };
  const PASSAGE = `(() => { const range = document.createRange(); const text = document.querySelectorAll('the-comment p')[1].firstChild; range.setStart(text, 7); range.setEnd(text, 11); return range.getBoundingClientRect().toJSON(); })()`; // nten, of sentence
  const TOKEN = `(() => { const range = document.createRange(); const text = window['the-diff'].querySelector('.two').firstChild; range.setStart(text, 18); range.setEnd(text, 21); return range.getBoundingClientRect().toJSON(); })()`; // token
  const INTRO = `(() => { const range = document.createRange(); range.selectNodeContents(document.getElementById('intro').firstChild); return range.getBoundingClientRect().toJSON(); })()`;

  // ---- the panel ----

  await page.goto(`chrome-extension://${id}/panel.html`);
  await page.evaluate(() => {
    document.body.innerHTML = '<button id="open">open</button>';
    document.getElementById('open').onclick = async () => chrome.sidePanel.open({ windowId: (await chrome.windows.getCurrent()).id });
  });
  const opener = page;
  const other = await context.newPage();
  await other.goto(url);
  await pick(PASSAGE, other);
  await sleep(500);
  assert.deepEqual(await layers(other), [], 'no button with no panel');
  assert.equal(await other.evaluate(() => String(getSelection())), 'nten', 'and what is picked out is as it was');
  await opener.bringToFront();
  await opener.click('#open');
  await page.goto(url);
  page.on('pageerror', (error) => errors.push(`page: ${error.message}`));
  const target = await until('the side panel', async () => (await cdp.send('Target.getTargets')).targetInfos.find((one) => one.url.endsWith('/panel.html')));
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: false });
  const answers = new Map();
  let asked = 0;
  cdp.on('Target.receivedMessageFromTarget', ({ message }) => {
    const answer = JSON.parse(message);
    if (answers.has(answer.id)) { answers.get(answer.id)(answer); answers.delete(answer.id); }
  });
  const tell = (method, params = {}) => new Promise((resolve) => {
    asked += 1;
    answers.set(asked, resolve);
    cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: asked, method, params }) });
  });
  const inPanel = async (expression) => {
    const { result } = await tell('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception.description);
    return result.result.value;
  };
  await inPanel(`window.wrong = []; addEventListener('error', (e) => wrong.push(e.message)); addEventListener('unhandledrejection', (e) => wrong.push(String(e.reason))); 0`);
  const isLive = () => inPanel(`!document.body.classList.contains('sheet')`);
  const press = (label) => until(`a button: ${label}`, () => inPanel(`(() => {
    const button = [...document.querySelectorAll('#sheet button, #rows button, #others, .terminal-comment-bubble button')].find((one) => one.textContent.startsWith(${JSON.stringify(label)}));
    if (button) button.click();
    return !!button;
  })()`));
  const waiting = () => inPanel(`(document.querySelector('.terminal-comment-footer-count') || { textContent: '' }).textContent`);
  const panelShot = async (name) => {
    if (!shots) return;
    const { result } = await tell('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, `page-${name}-panel.png`), Buffer.from(result.data, 'base64'));
  };
  await win.keyboard.type(asClaude(tmp, cli));
  await inPanel(haveSession());
  await until('the terminal in the panel', isLive);

  // ---- a drag picks out whole words, as in the terminal, and so does a copy ----

  const chosen = () => page.evaluate(() => String(getSelection()));
  const inText = (from, start, to, end) => `(() => { const range = document.createRange(); range.setStart(${from}, ${start}); range.setEnd(${to}, ${end}); return range.getBoundingClientRect().toJSON(); })()`;
  await pick(inText('split.firstChild', 4, 'split.lastChild', 1)); // ghlight, past an element's ends
  await until('the word, through its elements', async () => (await chosen()) === 'highlighted');
  await button();
  const back = await page.evaluate(inText('intro.firstChild', 2, 'intro.firstChild', 9)); // fore th, from its end
  await page.mouse.move(back.right - 1, back.top + 5);
  await page.mouse.down();
  await page.mouse.move(back.left + 1, back.top + 5, { steps: 5 });
  await page.mouse.up();
  await until('the words, from the end', async () => (await chosen()) === 'Before the');
  // To go on from where it was. On macOS one by the pointer has no direction.
  if (process.platform !== 'darwin') assert.equal(await page.evaluate(() => getSelection().direction), 'backward');
  await pick(inText('mine.firstChild', 1, 'mine.firstChild', 8)); // being written
  await button();
  await sleep(200);
  assert.equal(await chosen(), 'ords be', 'a part of a word can be changed');
  await page.evaluate(() => document.activeElement.blur());
  await keys();

  // ---- a shell at its prompt gets nothing of a page: the CLI is suspended ----

  await pick(PASSAGE);
  await button();
  assert.equal(await chosen(), 'sentence');
  await shot('button');
  await pressButton();
  await theBox();
  await boxReady();
  await page.keyboard.type('make this shorter');
  assert.deepEqual(await inFrame(() => [document.querySelector('textarea').placeholder, document.querySelector('.cu-primary').textContent]), ['Comment to the agent...', 'Send to agent'], 'it says where it goes');
  await boxShot('box');
  assert.equal((await layers()).length, 1, 'no button over it');
  await page.keyboard.press('Enter');
  await until('refused, and said in the box', () => inFrame(() => /No agent is running/.test(document.body.innerText)));
  await sleep(200);
  await boxShot('refused');
  assert.equal(await inFrame(() => document.querySelector('textarea').value), 'make this shorter');
  await until('Send can be pressed again', () => inFrame(() => !document.querySelector('.cu-primary').disabled));
  assert.deepEqual(await keys(), [], 'the page sees no key of it');

  // ---- sent ----

  await inPanel(`agentTermPanel.terminal.input('fg\\r', true)`);
  await until('the CLI', () => fs.existsSync(sayFile) && inPanel(`document.querySelector('.xterm-rows').textContent.includes('cli READY')`));
  await page.keyboard.press('Enter');
  await nothing('the box is gone');
  await until('it is sent', () => heard().includes('\x1b[201~\r'));
  assert.equal(message(), `\x1b[200~${[
    'My selection and comment on a web page:',
    '| Change 101 "Shorter"',
    `| ${url}`,
    '',
    '| This [selected]sentence[/selected] is much too long.',
    '[Comment on selection]',
    'make this shorter',
    '[/Comment]',
  ].join('\n')}\x1b[201~\r`);
  assert.equal(await marked(), 0);

  // ---- left, they wait, and go in one message ----

  await pick(TOKEN);
  await button();
  assert.equal(await chosen(), 'token', 'in closed trees too');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Alt+KeyM' : 'Control+Alt+KeyM');
  await boxReady();
  await keys();
  await page.keyboard.type('c is a key here');
  assert.deepEqual(await keys(), []);
  assert.equal(await waiting(), '', 'it is not yet left');
  await page.mouse.click(700, 20);
  await nothing('left for the page');
  await until('it waits', async () => (await waiting()) === '1 comment');
  await until('its words are marked', async () => (await marked()) === 1);
  await page.click('#edit');
  await page.evaluate(() => document.getElementById('edit').setSelectionRange(3, 6)); // ave, of saved
  await page.keyboard.press('Shift');
  await pressButton();
  await boxReady();
  await until('Send takes both', () => inFrame(() => document.querySelector('.cu-primary').textContent === 'Send all 2 to agent'));
  await page.keyboard.type('is it?');
  await boxShot('waiting');
  // Its buttons are in sight, each on one line, on a narrow page as well, and so is
  // the field with its glow. A display's scaling may leave a part of a pixel over.
  const rows = () => inFrame(() => {
    const buttons = [...document.querySelectorAll('.cu-btn')].map((el) => el.getBoundingClientRect());
    const field = document.querySelector('textarea').getBoundingClientRect();
    const fits = buttons.every(({ left, right, height }) => left >= 0 && right <= innerWidth && Math.abs(height - buttons[0].height) < 1 && height < 34)
      && field.left >= 2 && field.top >= 2 && field.right <= innerWidth - 2;
    return fits && buttons[buttons.length - 1].bottom <= innerHeight + 1 && new Set(buttons.map(({ top }) => Math.round(top))).size;
  });
  await until('its buttons and its field fit', rows);
  const usual = await rows(); // a key's name is longer on Windows
  const width = await context.newCDPSession(page);
  await width.send('Emulation.setDeviceMetricsOverride', { width: 310, height: 700, deviceScaleFactor: 0, mobile: false });
  await until('in more rows on a narrow page', async () => (await rows()) > usual);
  await boxShot('narrow');
  await width.send('Emulation.clearDeviceMetricsOverride');
  await width.detach();
  await until('as they were', async () => (await rows()) === usual);
  await panelShot('waiting');
  fs.writeFileSync(heardFile, '');
  await page.keyboard.press('Enter');
  await until('both are sent', () => heard().includes('\x1b[201~\r'));
  assert.match(message(), /My selections and comments on a web page:\n\| Change 101 "Shorter"\n/);
  assert.match(message(), /\| return parse\(\[selected\]token\[\/selected\]\);\n/);
  assert.match(message(), /\nc is a key here\n\[\/Comment\]\n\n\| A \[selected\]saved\[\/selected\] draft open for editing\.\n\[Comment on selection\]\nis it\?\n/);
  await until('none waits', async () => (await waiting()) === '' && (await marked()) === 0);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'edit', 'the keyboard is where it was');

  // ---- in a dialog that shuts the rest of the page off; Escape gives it up ----

  await page.click('#ask');
  await pick(`(() => { const range = document.createRange(); range.selectNodeContents(document.getElementById('indialog').firstChild); return range.getBoundingClientRect().toJSON(); })()`);
  await pressButton();
  await boxReady();
  await page.keyboard.type('never mind');
  await page.keyboard.press('Escape');
  await nothing('given up');
  assert.equal(await waiting(), '');
  assert.ok(await page.evaluate(() => document.getElementById('reply').open), 'the dialog has not heard of it');
  await page.evaluate(() => document.getElementById('reply').close());

  // ---- a page is not loaded again under one being written ----

  await pick(PASSAGE);
  await pressButton();
  await boxReady();
  await page.keyboard.type('half of ');
  const before = loads;
  await inPanel(`agentTermPanel.terminal.input('a turn', true)`);
  fs.appendFileSync(sayFile, `\nPage updated: ${url}\n`);
  await sleep(2500);
  assert.equal(loads, before, 'it waits for the comment');
  await page.keyboard.type('it');
  await page.mouse.click(700, 20);
  await until('and is loaded once that is left', () => loads === before + 1);
  assert.equal(await waiting(), '1 comment');

  // ---- wherever the terminal goes ----

  await page.waitForFunction(() => window['the-diff']);
  await pick(TOKEN);
  await pressButton();
  await boxReady();
  await page.keyboard.type('and this');
  await panelShot('two');
  await inPanel(`document.getElementById('yield').click()`);
  await until('back in the window', async () => (await waitingInWindow()) === '2 comments');
  await nothing('the box went with it');
  await pick(PASSAGE);
  await sleep(500);
  assert.deepEqual(await layers(), [], 'no button once the terminal is given back');
  assert.equal(await marked(), 0);
  await win.click('.terminal-comment-footer-count');
  const quoted = await until('one opened there', () => win.evaluate(() => { const el = document.querySelector('.terminal-comment-bubble'); return el && [...el.querySelectorAll('.cu-qprev, .cu-anchor')].map((one) => one.textContent); }));
  assert.deepEqual(quoted, ['sentence', 'Change 101 "Shorter"']);
  if (shots) await win.screenshot({ path: path.join(shots, 'page-in-window.png') });
  assert.equal(await win.inputValue('.terminal-comment-bubble textarea'), 'half of it');
  await win.keyboard.press('Escape');

  await press('Take back');
  await until('the terminal in the panel again', isLive);
  await until('both again', async () => (await waiting()) === '2 comments');
  await until('the one on this page is marked again', async () => (await marked()) === 1);

  // ---- a whole line, as three clicks select it ----

  await page.evaluate(() => getSelection().removeAllRanges());
  const middle = await page.evaluate(PASSAGE);
  await page.mouse.click(middle.left + 4, middle.top + 4, { clickCount: 3 });
  await pressButton();
  await boxReady();
  await page.keyboard.type('all of it');
  await page.mouse.click(700, 20);
  await until('it waits too', async () => (await waiting()) === '3 comments');

  // ---- a page that is left, and one that lets nothing in ----

  await pick(PASSAGE);
  await pressButton();
  await boxReady();
  await page.keyboard.type('kept');
  await page.goto(`${base}/elsewhere`);
  await until('what was written waits', async () => (await waiting()) === '4 comments');
  await page.goto(`${base}/closed`);
  await pick(INTRO);
  await pressButton();
  await boxReady();
  await page.keyboard.type('still');
  await shot('closed-off');
  for (const [at, words] of [['takes', 'mine'], ['slips', 'ours']]) {
    await page.goto(`${base}/${at}`);
    await pick(INTRO);
    await pressButton();
    await theBox();
    await sleep(1000); // it has gone by now
    await page.keyboard.type(words);
    assert.equal(await inFrame(() => document.querySelector('textarea').value), words, `the box has the keyboard without a click: ${at}`);
  }
  fs.writeFileSync(heardFile, '');
  await press('Send');
  await until('all are sent', () => heard().includes('\x1b[201~\r'));
  const all = message().replace('\x1b[200~', '');
  assert.equal(all.match(/^My selections? and comments? on a web page:$/gm).length, 4, 'a page is said once');
  assert.match(all, /\n\n\| \[selected\]This sentence is much too long\.\[\/selected\]\n\[Comment on selection\]\nall of it\n/);
  for (const text of ['half of it', 'and this', 'all of it', 'kept', 'still', 'mine', 'ours']) assert.equal(all.split(`\n${text}\n`).length, 2, `${text}, once`);
  assert.match(all, /\| Closed off\n\| http:\/\/127\.0\.0\.1:\d+\/closed\n\n\| \[selected\]A page that lets nothing in\.?\[\/selected\]/);
  await nothing('and the box is gone');
  await sleep(400);
  assert.deepEqual(await layers(), [], 'with no button for the same words');

  // ---- one opened again and sent by itself is still the page's ----

  await page.goto(`${base}/elsewhere`);
  await pick(INTRO);
  await pressButton();
  await boxReady();
  await page.keyboard.type('alone');
  await page.mouse.click(700, 200);
  await until('it waits', async () => (await waiting()) === '1 comment');
  fs.writeFileSync(heardFile, '');
  await inPanel(`document.querySelector('.terminal-comment-footer-count').click()`);
  await until('it is open in the panel', () => inPanel(`(document.querySelector('.terminal-comment-bubble textarea') || {}).value === 'alone'`));
  await inPanel(`document.querySelector('.terminal-comment-bubble .cu-primary').click()`);
  await until('it is sent', () => heard().includes('\x1b[201~\r'));
  assert.match(message(), /My selection and comment on a web page:\n\| Elsewhere\n\| http.*\n\n\| \[selected\]Another page\.?\[\/selected\]\.?\n\[Comment on selection\]\nalone\n/);

  assert.deepEqual(await inPanel('wrong'), []);
  assert.deepEqual(errors, [], 'no exceptions');
  console.log('PASS comments on the page beside the panel go to the agent, past the page');
} finally {
  if (context) await context.close().catch(() => {});
  if (app) await app.close().catch(() => {});
  site.close();
  site.closeAllConnections();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
