// The text in Chrome's side panel, in a side panel taller than the terminal it
// shows: the rows above the terminal's own are drawn, and a reader sees one
// text. A link opens from either kind of row and from any row it is broken
// over, a drag runs from one kind to the other, and a comment on what it picks
// out reaches the window, with output held while it is written.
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
let title = null; // no session picked yet
let refuse = false;
const server = createPanelServer({
  dir: path.join(tmp, 'panel'),
  describe: () => ({ title, cwd: '/a/project' }),
  onInput: (data) => typed.push(data), onReturn() {},
  onComment: (text, options) => { if (refuse) return { ok: false, error: 'No active terminal process' }; comments.push({ text, ...options }); return { ok: true }; },
  onTake({ id, cols }) {
    const terminal = new Terminal({ cols, rows: ROWS, scrollback: 500, allowProposedApi: true });
    const serializer = new SerializeAddon();
    terminal.loadAddon(serializer);
    terminal.write(said.join('\r\n'), () => server.copy({ id, cols, rows: ROWS, after: 0, data: serializer.serialize(), links: linksIn(terminal, 500) }));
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
  assert.equal(await read('agentTermPanel.terminal.getSelection()'), passage);
  await until('the hint', () => read('!!document.getElementById("hint")'));
  await sleep(100);
  assert.ok(await read('document.querySelectorAll("#above mark.sel").length') >= 1, 'the drawn rows show it');
  await shoot('surface-picked.png');
  for (const letter of 'why?') await key(letter);
  assert.equal(await read('document.querySelector("#bubble textarea").value'), 'why?');
  assert.deepEqual(typed, [], 'none of it goes to the CLI');
  server.output('\r\nmore from the agent');
  await sleep(300);
  assert.equal(await find('more from the agent'), null, 'output waits while the comment is written');
  await shoot('surface-comment.png');

  // Not sent, and then the panel's page is loaded again: it is still there.
  refuse = true;
  await key('Enter', enter);
  await until('why it was not sent', () => read('document.querySelector("#bubble p").textContent === "No active terminal process"'));
  refuse = false;
  await say('Page.reload');
  await until('the list of windows', () => read('!!document.querySelector("#sheet button")').catch(() => false));
  title = 'another prompt';
  await until('the list to follow', () => read('document.querySelector("#sheet button").textContent.startsWith("another prompt")'));
  await read('document.querySelector("#sheet button").click()');
  await until('the terminal again', live);
  await until('the comment again', () => read('!!document.querySelector("#bubble textarea") && document.querySelector("#bubble textarea").value === "why?"'));
  await key('Enter', enter);
  await until('the comment sent', () => comments.length === 1);
  assert.equal(comments[0].toPrompt, false);
  assert.match(comments[0].text, /\[selected\]row 26 of what[\s\S]*row 29 of what\[\/selected\] the agent said[\s\S]*why\?/);
  await until('the composer gone', () => read('!document.getElementById("bubble")'));

  // Picked out and let go: nothing is left over, and output goes on.
  await drag('row 30 of', 'row 30 of what');
  await until('the hint', () => read('!!document.getElementById("hint")'));
  server.output('\r\nthe latest line');
  await key('Escape', { code: 'Escape', windowsVirtualKeyCode: 27 });
  await until('the output held', () => find('the latest line'));
  assert.equal(await read('agentTermPanel.terminal.hasSelection() || !!document.getElementById("hint")'), false);
  assert.deepEqual(typed, []);
  await key('k');
  await until('a key for the CLI', () => typed.join('') === 'k');
  assert.deepEqual(await read('chrome.storage.session.get()'), {}, 'no draft is left');
  console.log('PASS chrome panel surface: links, a passage and a comment, in the drawn rows and the terminal\'s own');
} finally {
  if (context) await context.close().catch(() => {});
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
