// The text in Chrome's side panel, in a side panel taller than the terminal it
// shows: the rows above the terminal's own are drawn, and a reader sees one
// text. A link opens from either kind of row and from any row it is broken
// over, a drag runs from one kind to the other, and a comment on what it picks
// out reaches the window, with output held while it is written. Comments that
// wait go in one message, and outlive the panel's page and a new copy.
//
// The panel is Chrome's own, opened by a press on a page of the extension. A
// window is stood in for: a panel server with a terminal of its own.
// Run after npm run build: node test/e2e/chrome-panel-surface.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const require = createRequire(import.meta.url);
const { Terminal } = require('@xterm/xterm');
const { SerializeAddon } = require('@xterm/addon-serialize');
const { createPanelServer } = require('../../src/panel/server.js');
const { setUpPanel } = require('../../src/panel/setup.js');
const { linksIn } = require('../../src/panel/links.js');
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CHROME = process.env.AGENT_TERM_CHROME || {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  linux: '/usr/bin/google-chrome',
}[process.platform];
if (!CHROME || !fs.existsSync(CHROME)) { console.log('SKIP chrome panel surface: no Google Chrome here'); process.exit(0); }

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-surface-')));
const profile = path.join(tmp, 'chrome');
const shots = process.env.AGENT_TERM_SHOTS;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, check, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(50);
  }
}

// ---- the window ----

const ROWS = 14;
const mark = (id, text) => `\x1b]8;id=${id};https://example.com/marked/${id}\x07${text}\x1b]8;;\x07`;
const said = [];
for (let i = 1; i <= 40; i += 1) said.push(`row ${i} of what the agent said`);
said[9] = `see ${mark('high', 'HIGHHEAD')}`; // broken by the CLI over two rows, both drawn
said[10] = `  ${mark('high', 'HIGHTAIL')} there`;
said[15] = 'plain https://example.com/plain/address/that/wraps/in/a/panel ok';
said[37] = `see ${mark('low', 'LOWHEAD')} there`;
const comments = [];
let waiting = []; // not sent, as the window has them while the panel does not have the terminal
let title = null; // no session picked yet
let refuse = false;
const server = createPanelServer({
  dir: path.join(tmp, 'panel'),
  describe: () => ({ title, cwd: '/a/project' }),
  onInput: (data) => typed.push(data),
  onReturn: (_reason, list) => { if (list) waiting = list; },
  onComment: (text, options) => { if (refuse) return { ok: false, error: 'No active terminal process' }; comments.push({ text, ...options }); return { ok: true }; },
  onTake({ id, cols }) {
    const terminal = new Terminal({ cols, rows: ROWS, scrollback: 500, allowProposedApi: true });
    const serializer = new SerializeAddon();
    terminal.loadAddon(serializer);
    terminal.write(said.join('\r\n'), () => server.copy({ id, cols, rows: ROWS, after: 0, data: serializer.serialize(), links: linksIn(terminal, 500), comments: waiting }));
  },
});
const typed = [];

let context;
try {
  const { extension } = setUpPanel({
    dir: path.join(tmp, 'panel'), srcDir: path.join(repo, 'src'), distDir: path.join(repo, 'dist'),
    electron: require('electron'), registerIn: path.join(profile, 'NativeMessagingHosts'),
  });
  await server.listen();
  context = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME, headless: !process.env.AGENT_TERM_E2E_WINDOW, viewport: null,
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging', '--window-size=1400,1000'],
  });
  await context.route('https://example.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<h1>a page</h1>' }));
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: extension });

  // Chrome's side panel, which Playwright has no page for: spoken to directly.
  const opener = await context.newPage();
  await opener.goto(`chrome-extension://${id}/panel.html`);
  await opener.evaluate(() => {
    document.body.innerHTML = '<button id="open">open</button>';
    document.getElementById('open').onclick = async () => chrome.sidePanel.open({ windowId: (await chrome.windows.getCurrent()).id });
  });
  await opener.click('#open');
  await opener.goto('https://example.com/start');
  const targets = async () => (await cdp.send('Target.getTargets')).targetInfos;
  const target = await until('the side panel', async () => (await targets()).find((one) => one.url.endsWith('/panel.html')));
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: false });
  const answers = new Map();
  let asked = 0;
  cdp.on('Target.receivedMessageFromTarget', ({ message }) => {
    const answer = JSON.parse(message);
    if (answers.has(answer.id)) { answers.get(answer.id)(answer); answers.delete(answer.id); }
  });
  const say = (method, params = {}) => new Promise((resolve) => {
    asked += 1;
    answers.set(asked, resolve);
    cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: asked, method, params }) });
  });
  const read = async (expression) => {
    const { result } = await say('Runtime.evaluate', { expression: `(async () => JSON.stringify(await (${expression})))()`, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception.description);
    return result.result.value === undefined ? undefined : JSON.parse(result.result.value);
  };
  const shoot = async (name) => {
    if (!shots) return;
    const { result } = await say('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, name), Buffer.from(result.data, 'base64'));
  };
  const live = () => read('!document.body.classList.contains("sheet")');
  await until('the panel has the terminal', live);

  // Named by its folder until it has a prompt.
  const name = () => read('document.getElementById("title").textContent');
  assert.equal(await name(), 'project');
  title = 'the first prompt';
  server.tellName();
  await until('the name of the session', async () => (await name()) === title);

  // The middle of a text on the panel, and which kind of row it is in.
  const find = (text) => read(`(() => {
    const cell = document.querySelector('.xterm-screen').getBoundingClientRect().width / agentTermPanel.terminal.cols;
    for (const [kind, rows] of [['drawn', '#above > div'], ['own', '.xterm-rows > div']]) {
      for (const row of document.querySelectorAll(rows)) {
        const at = row.textContent.replace(/\\u00a0/g, ' ').indexOf(${JSON.stringify(text)});
        if (at < 0) continue;
        const box = row.getBoundingClientRect();
        return { kind, left: box.x + (at + 0.5) * cell, right: box.x + (at + ${text.length} - 0.5) * cell, y: box.y + box.height / 2 };
      }
    }
    return null;
  })()`);
  const mouse = (type, x, y, more = {}) => say('Input.dispatchMouseEvent', { type, x, y, ...more });
  const left = { button: 'left', clickCount: 1 };
  const press = async (text) => {
    const at = await find(text);
    assert.ok(at, `${text} is on the panel`);
    const x = (at.left + at.right) / 2;
    await mouse('mouseMoved', x + 30, at.y + 40);
    await mouse('mouseMoved', x, at.y);
    const underlined = await read('document.querySelectorAll("#pick > div").length');
    await mouse('mousePressed', x, at.y, { ...left, buttons: 1 });
    await mouse('mouseReleased', x, at.y, left);
    return { kind: at.kind, underlined };
  };
  const drag = async (from, to) => {
    const [a, b] = [await find(from), await find(to)];
    await mouse('mouseMoved', a.left, a.y);
    await mouse('mousePressed', a.left, a.y, { ...left, buttons: 1 });
    for (const part of [0.3, 0.7, 1]) await mouse('mouseMoved', a.left + (b.right - a.left) * part, a.y + (b.y - a.y) * part, { button: 'left', buttons: 1 });
    await mouse('mouseReleased', b.right, b.y, left);
    return [a.kind, b.kind];
  };
  const key = async (text, more = {}) => {
    await say('Input.dispatchKeyEvent', { type: 'keyDown', key: text, ...(text.length === 1 ? { text } : {}), ...more });
    await say('Input.dispatchKeyEvent', { type: 'keyUp', key: text });
  };
  const enter = { text: '\r', code: 'Enter', windowsVirtualKeyCode: 13 };
  const open = async () => (await targets()).filter((one) => one.type === 'page').map((one) => one.url);

  // ---- links ----

  for (const [text, kind, rows, url] of [
    ['HIGHHEAD', 'drawn', 2, 'https://example.com/marked/high'],
    ['HIGHTAIL', 'drawn', 2, 'https://example.com/marked/high'],
    ['plain https://exam', 'drawn', 2, 'https://example.com/plain/address/that/wraps/in/a/panel'],
    ['LOWHEAD', 'own', 1, 'https://example.com/marked/low'],
  ]) {
    const pages = (await open()).length;
    const again = (await open()).includes(url);
    const pressed = await press(text);
    assert.deepEqual(pressed, { kind, underlined: rows }, text);
    await until(`${url} from ${text}`, async () => (await open()).includes(url));
    await sleep(200);
    assert.equal((await open()).length, pages + (again ? 0 : 1), `${text}: one tab for the page`);
  }
  const pages = await open();
  await press('row 5 of');
  await sleep(300);
  assert.deepEqual(await open(), pages, 'a press on plain text opens nothing');

  // ---- a passage, from the drawn rows into the terminal's own ----

  const kinds = await drag('row 26 of', 'row 29 of what');
  assert.deepEqual(kinds, ['drawn', 'own'], 'the drag crosses from one to the other');
  const passage = 'row 26 of what the agent said\nrow 27 of what the agent said\nrow 28 of what the agent said\nrow 29 of what';
  assert.equal((await read('agentTermPanel.terminal.getSelection()')).replace(/\r\n/g, '\n'), passage); // xterm's line ends on Windows
  await until('the hint', () => read('!!document.querySelector(".terminal-comment-selection-hint")'));
  await sleep(100);
  assert.ok(await read('document.querySelectorAll("#above mark.sel").length') >= 1, 'the drawn rows show it');
  await shoot('surface-picked.png');
  for (const letter of 'why?') await key(letter);
  assert.equal(await read('document.querySelector(".terminal-comment-bubble textarea").value'), 'why?');
  assert.deepEqual(typed, [], 'none of it goes to the CLI');
  server.output('\r\nmore from the agent');
  await sleep(300);
  assert.equal(await find('more from the agent'), null, 'output waits while the comment is written');
  // Only that is said, in the first row: nothing waits to be sent yet.
  assert.deepEqual(await read(`(() => {
    const box = (one) => document.querySelector(one).getBoundingClientRect();
    return { says: document.querySelector('.at-paused').innerText, middle: Math.abs((box('.at-paused').left + box('.at-paused').right) / 2 - innerWidth / 2) < 2, first: box('.at-paused').top - box('#bar').bottom < 10, over: box('.at-paused').bottom <= box('#room').top, bar: !!document.querySelector('.terminal-comment-footer')?.getClientRects().length };
  })()`), { says: 'Output paused — Esc, right-click or click here to resume', middle: true, first: true, over: true, bar: false });
  await shoot('surface-comment.png');

  // Not sent, and then the panel's page is loaded again: it is still there.
  refuse = true;
  await key('Enter', enter);
  await until('why it was not sent', () => read('[...document.querySelectorAll(".cu-toast")].some((one) => one.textContent === "No active terminal process")'));
  refuse = false;
  await say('Page.reload');
  await until('the list of windows', () => read('!!document.querySelector("#sheet button")').catch(() => false));
  title = 'another prompt';
  await until('the list to follow', () => read('document.querySelector("#sheet button").textContent.startsWith("another prompt")'));
  await read('document.querySelector("#sheet button").click()');
  await until('the terminal again', live);
  const count = () => read('(document.querySelector(".terminal-comment-footer-count") || {}).textContent || ""');
  await until('the comment again', async () => (await count()) === '1 comment');
  assert.deepEqual(waiting.map((one) => one.comment), ['why?'], 'the window had it meanwhile');
  assert.ok(await until('its mark in the drawn rows', () => read('document.querySelectorAll("#above mark.sel").length')) >= 1);
  await read('document.querySelector(".terminal-comment-footer-count").click()');
  assert.equal(await read('document.querySelector(".terminal-comment-bubble textarea").value'), 'why?');
  await key('Enter', enter);
  await until('the comment sent', () => comments.length === 1);
  assert.equal(comments[0].toPrompt, false);
  assert.match(comments[0].text, /\[selected\]row 26 of what[\s\S]*row 29 of what\[\/selected\] the agent said[\s\S]*why\?/);
  await until('the composer gone', () => read('!document.querySelector(".terminal-comment-bubble")'));

  // ---- two that wait ----

  const wordsOf = async (from, to, text) => {
    await drag(from, to);
    await until('the hint', () => read('!!document.querySelector(".terminal-comment-selection-hint")'));
    for (const letter of text) await key(letter);
    await read('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(1))))'); // the box is in its place
    const { y } = await find('row 40 of');
    await mouse('mousePressed', 300, y, { ...left, buttons: 1 }); // elsewhere, which sets it aside
    await mouse('mouseReleased', 300, y, left);
    await until('the composer gone', () => read('!document.querySelector(".terminal-comment-bubble")'));
  };
  await wordsOf('row 24 of', 'row 24 of', 'high');
  await wordsOf('row 35 of', 'row 35 of', 'low');
  await until('both to wait', async () => (await count()) === '2 comments');
  const layout = await read(`(() => {
    const [bar, room] = ['.terminal-comment-footer', '#room'].map((one) => document.querySelector(one).getBoundingClientRect());
    return { over: bar.top >= document.querySelector('#bar').getBoundingClientRect().bottom - 1 && bar.bottom <= room.top + 1, wide: document.documentElement.scrollWidth <= innerWidth };
  })()`);
  assert.deepEqual(layout, { over: true, wide: true }, 'the bar is a row over the text');
  await shoot('surface-waiting.png');
  // Discard asks before it takes back both, in words that fit a narrow panel.
  const buttons = () => read(`[...document.querySelectorAll('.terminal-comment-footer button')].map((b) => {
    const box = b.getBoundingClientRect();
    return b.textContent + (box.left < 0 || box.right > innerWidth || b.scrollWidth > b.clientWidth + 1 ? ' (cut)' : '');
  }).join()`);
  await read(`[...document.querySelectorAll('.terminal-comment-footer button')].at(-1).click()`);
  assert.equal(await buttons(), '2 comments,Send,To prompt,Discard all 2?');
  await shoot('surface-discard.png');
  assert.equal(await count(), '2 comments', 'and has taken back neither yet');
  server.output('\r\nsaid while they wait');
  const paused = () => read('!!document.querySelector(".at-paused")?.getClientRects().length');
  await until('the word that output is held', paused);
  assert.deepEqual(await read(`(() => {
    const box = (one) => document.querySelector(one).getBoundingClientRect();
    return { under: box('.at-paused').top >= box('.terminal-comment-footer').bottom, over: box('.at-paused').bottom <= box('#room').top };
  })()`), { under: true, over: true }, 'a row of its own, over no text');
  await shoot('surface-paused.png');
  assert.equal(await find('said while they wait'), null);
  const escape = { code: 'Escape', windowsVirtualKeyCode: 27 };
  await key('Escape', escape);
  await until('the output held', () => find('said while they wait'));
  assert.equal(await paused(), false);
  assert.equal(await count(), '2 comments', 'going on with the output drops none');

  // Copied anew, as for another width: they are on their passages again.
  said.push('said while they wait');
  const markedRows = () => read(`(() => {
    const above = [...document.querySelectorAll('#above > div')].filter((row) => row.querySelector('mark.sel')).map((row) => row.textContent.trim());
    return [above.length ? above[0] : null, document.querySelectorAll('.terminal-comment-mark').length];
  })()`);
  const marked = await until('the marks', async () => { const now = await markedRows(); return now[0] && now; });
  assert.match(marked[0], /^row 24 of/);
  server.refresh();
  await sleep(500);
  assert.deepEqual(await markedRows(), marked, 'the marks are where they were');
  assert.equal(await count(), '2 comments');

  // Escape on one that waited leaves it waiting.
  await read('document.querySelector(".terminal-comment-footer-count").click()');
  await until('a composer', () => read('!!document.querySelector(".terminal-comment-bubble textarea")'));
  await key('Escape', escape);
  await until('the composer gone', () => read('!document.querySelector(".terminal-comment-bubble")'));
  assert.equal(await count(), '2 comments');
  await read('document.querySelector(".terminal-comment-footer-send").click()');
  await until('one message', () => comments.length === 2);
  assert.match(comments[1].text, /\[selected 1\]row 24 of\[\/selected 1\][\s\S]*high[\s\S]*\[selected 2\]row 35 of\[\/selected 2\][\s\S]*low/);
  await until('the bar gone', async () => (await count()) === '');
  assert.deepEqual(typed, []);
  await key('Escape', escape); // nothing is held or picked out: this one is the CLI's
  await until('Escape for the CLI', () => typed.join('') === '\x1b');
  typed.length = 0;

  // Picked out and let go: nothing is left over, and output goes on.
  await drag('row 30 of', 'row 30 of what');
  await until('the hint', () => read('!!document.querySelector(".terminal-comment-selection-hint")'));
  server.output('\r\nthe latest line');
  await key('Escape', escape);
  await until('the output held', () => find('the latest line'));
  assert.equal(await read('agentTermPanel.terminal.hasSelection() || !!document.querySelector(".terminal-comment-selection-hint")'), false);
  assert.deepEqual(typed, []);
  await key('k');
  await until('a key for the CLI', () => typed.join('') === 'k');

  // A press on the word lets it go too. It sets the comment being written aside,
  // whose count takes the word's place: the second press of a double click, now on
  // the count's Send, sends nothing. The keys are the terminal's again.
  const word = () => read('(() => { const { left, top, width, height } = document.querySelector(".at-paused").getBoundingClientRect(); return { x: left + width / 2, y: top + height / 2 }; })()');
  const written = async () => {
    await drag('row 30 of', 'row 30 of');
    await until('the hint', () => read('!!document.querySelector(".terminal-comment-selection-hint")'));
    await key('x');
  };
  await written();
  server.output('\r\nsaid while one is written');
  const at = await until('the word that output is held, with no message over it', async () => {
    if (!(await paused())) return null;
    const { x, y } = await word();
    return (await read(`!!document.elementFromPoint(${x}, ${y}).closest('.at-paused')`)) && { x, y };
  });
  for (const clickCount of [1, 2]) {
    await mouse('mousePressed', at.x, at.y, { ...left, clickCount, buttons: 1 });
    await mouse('mouseReleased', at.x, at.y, { ...left, clickCount });
  }
  await until('the output after a press', () => find('said while one is written'));
  assert.equal(await read(`document.elementFromPoint(${at.x}, ${at.y}).textContent`), 'Send', 'which is there now');
  await sleep(300);
  assert.equal(comments.length, 2, 'nothing is sent');
  assert.equal(await count(), '1 comment', 'what was typed waits');
  await until('the keyboard in the terminal', () => read('document.activeElement.classList.contains("xterm-helper-textarea")'));
  // Nor does a press that began on the text, and has the Send come under it.
  await read('[...document.querySelectorAll(".terminal-comment-footer button")].at(-1).click()');
  await until('none waiting', async () => (await count()) === '');
  await written();
  await mouse('mousePressed', at.x, at.y, { ...left, buttons: 1 });
  await mouse('mouseReleased', at.x, at.y, left);
  await until('it to wait', async () => (await count()) === '1 comment');
  await sleep(300);
  assert.equal(comments.length, 2, 'nothing is sent by that either');

  // A right-click is the window's too (src/right-click.js): it types the word under
  // it, or what is picked out, and output held goes on. While a comment is written it
  // only does that. Where it has nothing to do, Chrome's own menu comes.
  await read('[...document.querySelectorAll(".terminal-comment-footer button")].at(-1).click()');
  await until('none waiting', async () => (await count()) === '');
  await read('(() => { globalThis.menus = []; addEventListener("contextmenu", (event) => setTimeout(() => menus.push(!event.defaultPrevented)), true); })()');
  const right = async (text) => {
    const { left: x, y } = await find(text);
    for (const type of ['mousePressed', 'mouseReleased']) await mouse(type, x, y, { button: 'right', clickCount: 1, buttons: type === 'mousePressed' ? 2 : 0 });
    await until('it to be asked for', () => read('menus.length'));
    return read('menus.splice(0).join()');
  };
  const pasted = () => typed.splice(0).join('').replace(/\x1b\[20[01]~/g, '').trim();
  typed.length = 0;
  assert.equal(await right('said while they'), 'false', 'Chrome\'s menu stays away');
  assert.equal(await until('the word', pasted), 'said');
  await drag('row 30 of', 'row 30 of what');
  server.output('\r\nsaid while it is picked out');
  await until('the word that output is held', paused);
  assert.equal(await right('said while they'), 'false');
  assert.equal(await until('what is picked out', pasted), 'row 30 of what');
  await until('the output held', () => find('said while it is picked out'));
  await written();
  server.output('\r\nsaid while another is written');
  await until('the word that output is held', paused);
  assert.equal(await right('said while it is'), 'false');
  await until('the output held', () => find('said while another is written'));
  assert.equal(await count(), '1 comment', 'and what was written waits');
  assert.deepEqual(typed, [], 'with nothing typed');
  console.log('PASS chrome panel surface: links, a passage and comments, in the drawn rows and the terminal\'s own');
} finally {
  if (context) await context.close().catch(() => {});
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
