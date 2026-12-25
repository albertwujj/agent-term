// A comment kept from before (the document was left, or the click went
// elsewhere) is sent with no composer open: by the chord, and by the bar's Send
// in the three columns. Without agent-threads the choice then stands under the
// comment, on the screen, wherever the reader had scrolled to.
//   node test/e2e/runbook-kept-comment.mjs
import { launchElectron } from './electron.mjs';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as url from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { agentThreadsClonePrompt } = require('../../src/loop-install.js');
const { checkoutPointer } = require('../../src/checkout-pointer.js');

const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
// The prompt this checkout sends: at its stable pointer, or the plain clone on main.
const AGENT_THREADS_CLONE_PROMPT = agentThreadsClonePrompt(APP_DIR, checkoutPointer(APP_DIR));
const ELECTRON_BIN = process.platform === 'darwin'
  ? path.join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  : path.join(APP_DIR, 'node_modules/electron/dist/electron');
const SHOT_DIR = process.env.AGENT_TERM_E2E_SHOTS || path.join(os.tmpdir(), 'agent-term-e2e');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failures.push(name); console.log(`  ✗ ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`); }
}

async function waitFor(fn, ms = 8000) {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) return null;
    await sleep(150);
  }
}

async function main() {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'runbook-kept-'));
  const home = path.join(scratch, 'home');
  const proj = path.join(scratch, 'proj');
  fs.mkdirSync(home); fs.mkdirSync(proj);
  const doc = path.join(proj, 'plan.md');
  const lines = (from, n) => Array.from({ length: n }, (_, k) => `Paragraph ${from + k} says a little about step ${from + k} of the plan, so that the page has some length.`).join('\n\n');
  fs.writeFileSync(doc, `# Plan\n\nThe opening paragraph.\n\n${lines(1, 12)}\n\n| Step | Owner |\n| --- | --- |\n| Build | Kestrel |\n| Ship | Osprey |\n\n${lines(13, 60)}\n`);
  const store = path.join(proj, '.agent-threads', 'plan-comments.json');
  const sent = () => (fs.existsSync(store) ? JSON.parse(fs.readFileSync(store, 'utf8')).threads : []).filter((t) => t.messages.some((m) => m.ts && !m.draft));
  const typed = path.join(scratch, 'typed.txt');
  const shell = path.join(scratch, 'shell.sh');
  fs.writeFileSync(shell, '#!/bin/sh\nwhile IFS= read -r line; do printf \'%s\\n\' "$line" >> "$AT_E2E_TYPED"; done\n');
  fs.chmodSync(shell, 0o755);
  const clones = () => (fs.existsSync(typed) ? fs.readFileSync(typed, 'utf8').split('\n') : []).filter((l) => l.includes(AGENT_THREADS_CLONE_PROMPT)).length;
  const pointers = () => (fs.existsSync(typed) ? fs.readFileSync(typed, 'utf8').split('\n') : []).filter((l) => /My comments on markdown document/.test(l)).length;

  const app = await launchElectron({
    executablePath: ELECTRON_BIN,
    args: ['--no-sandbox', `--user-data-dir=${path.join(scratch, 'ud')}`, APP_DIR],
    env: { ...process.env, HOME: home, SHELL: shell, AT_E2E_TYPED: typed, AGENT_TERM_START_CWD: proj },
    timeout: 45_000,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  // The recording shell prints no prompt, so xterm's helper textarea can
  // remain zero-sized. Its attachment, not visibility, signals initialization.
  await page.waitForSelector('.xterm-helper-textarea', { state: 'attached', timeout: 30_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1400, 900));
  await sleep(1500);
  if (await page.evaluate(() => !!document.querySelector('.at-picker-overlay'))) {
    await page.keyboard.press('Escape');
    await sleep(200);
  }
  await app.evaluate(({ dialog }) => {
    globalThis.__dialogs = 0;
    dialog.showMessageBox = () => { globalThis.__dialogs++; return Promise.resolve({ response: 1, checkboxChecked: false }); };
  });
  page.setDefaultTimeout(6000);
  // The choices, and whether all of them can be seen, under what they are about.
  const notice = () => page.evaluate(() => {
    const all = [...document.querySelectorAll('.md-runbook-notice')];
    if (!all.length) return null;
    const box = all[0].getBoundingClientRect();
    const pane = all[0].closest('.md-spread-pane');
    const clip = (pane || document.querySelector('.md-full-view') || document.body).getBoundingClientRect();
    const at = (x, y) => { const el = document.elementFromPoint(x, y); return !!el && all[0].contains(el); };
    const under = all[0].previousElementSibling;
    return {
      count: all.length,
      buttons: [...all[0].querySelectorAll('.cu-btn')].map((b) => b.textContent),
      // The comment itself is on the screen too.
      about: !!under && under.getBoundingClientRect().top >= clip.top - 1,
      pages: document.querySelectorAll('.md-spread-pane').length && !document.querySelector('.md-full-view-send')?.getClientRects().length,
      seen: box.top >= clip.top && box.bottom <= Math.min(clip.bottom, innerHeight) && at(box.left + 14, box.top + 12) && at(box.left + 14, box.bottom - 12),
      under: under ? `${under.tagName}.${under.className}` : '',
      spacers: document.querySelectorAll('.md-runbook-notice-spacer').length,
    };
  });
  // A Send while the choices are up puts its own in their place, as soon as it
  // has looked for the guide, which takes longer on some machines.
  const askedAgain = async (again) => {
    await page.evaluate(() => { document.querySelector('.md-runbook-notice').dataset.before = ''; });
    await again();
    await waitFor(() => page.evaluate(() => !!document.querySelector('.md-runbook-notice:not([data-before])')));
    return notice();
  };
  const press = (label) => page.locator('.md-runbook-notice .cu-btn', { hasText: label }).click();
  const word = (needle) => page.evaluate((needle) => {
    for (const pane of document.querySelectorAll('.md-spread-pane')) {
      const clip = pane.getBoundingClientRect();
      const walker = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.nodeValue.indexOf(needle);
        if (at < 0) continue;
        const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + needle.length);
        const r = range.getBoundingClientRect();
        if (r.width && r.top >= clip.top && r.bottom <= clip.bottom && r.left >= clip.left && r.right <= clip.right) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
    }
    return null;
  }, needle);
  // Written, and then left with a click elsewhere: it rests as a mark.
  const keep = async (on, text, away) => {
    const p = await word(on);
    await page.mouse.dblclick(p.x, p.y);
    await sleep(200);
    await page.keyboard.type(text);
    await waitFor(() => page.evaluate(() => !!document.querySelector('.md-comment-card textarea')));
    const q = await word(away);
    await page.mouse.click(q.x, q.y);
    await waitFor(() => page.evaluate(() => !document.querySelector('.md-comment-card textarea')));
    await page.keyboard.press('Escape');
    await sleep(200);
  };
  const waiting = () => page.evaluate(() => document.querySelector('.vb-shell.vb-md').textContent);
  const shot = (name) => page.screenshot({ path: path.join(SHOT_DIR, name) });
  const CHOICES = JSON.stringify(['Ask the agent to clone it into ai/', 'Send anyway', 'Cancel']);
  const chord = () => page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+Enter' : 'Control+Shift+Enter');

  try {
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    await page.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type(`echo ${doc}`);
    await page.keyboard.press('Enter');
    await sleep(700);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url'));
    check('the document is open', !!(await waitFor(() => page.evaluate(() => !!document.querySelector('.vb-shell.vb-md.open .md-viewer-body h1')))));
    if (!(await page.evaluate(() => !!document.querySelector('.vb-shell.vb-md.open.vb-full')))) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('viewer-shortcut', 'size'));
      await sleep(400);
    }

    console.log('a comment on a cell, in the three columns, by the bar');
    const send = page.locator('.md-full-view-send');
    await page.evaluate(() => document.querySelector('.md-spread-pane.primary table').scrollIntoView({ block: 'center' }));
    await sleep(300);
    await keep('Kestrel', 'Who is this?', 'Paragraph 13');
    await page.evaluate(() => { document.querySelector('.md-spread-pane.primary').scrollTop = 1e6; });
    await sleep(300);
    await send.click();
    await waitFor(notice); await sleep(300);
    let n = await notice();
    await shot('kept-cell.png');
    check('the choices stand under its table, where they can be seen', !!n && n.seen && !n.pages && /^TABLE/.test(n.under) && JSON.stringify(n.buttons) === CHOICES, n);
    await press('Cancel');

    console.log('on the pages, scrolled away from the comment');
    await page.evaluate(() => { const b = [...document.querySelectorAll('[aria-label="Two columns"]')].find((el) => el.getClientRects().length); if (b) b.click(); });
    await sleep(500);
    await keep('opening', 'Shorter.', 'Paragraph 2');
    for (let i = 0; i < 3; i += 1) { await page.keyboard.press('PageDown'); await sleep(200); }
    check('the comment is off the screen', !(await word('opening')));
    await chord();
    await waitFor(notice); await sleep(300); n = await notice();
    await shot('kept-pages.png');
    check('the choices are offered', !!n && JSON.stringify(n.buttons) === CHOICES, n);
    check('under the comment, where they can be seen', !!n && n.seen && n.about && n.pages && /md-queued-comment-mark/.test(n.under), n);
    check('nothing is sent yet', pointers() === 0);
    n = await askedAgain(chord);
    check('a second Send asks once', !!n && n.count === 1 && n.spacers <= 1, n);
    await press('Cancel');
    await sleep(200);
    check('cancel takes the choices off both pages, and keeps the comment', !(await notice()) && (await waiting()).includes('Shorter.')
      && await page.evaluate(() => !document.querySelector('.md-runbook-notice-spacer')));

    // One further on, which the reader left behind the other way.
    for (let i = 0; i < 2; i += 1) { await page.keyboard.press('PageDown'); await sleep(200); }
    const far = await page.evaluate(() => {
      const pane = [...document.querySelectorAll('.md-spread-pane')].pop().getBoundingClientRect();
      const all = [...[...document.querySelectorAll('.md-spread-pane')].pop().querySelectorAll('p')].filter((p) => { const r = p.getBoundingClientRect(); return r.top > pane.top + 60 && r.bottom < pane.bottom - 60; });
      return all.map((p) => p.textContent.split(' says')[0]);
    });
    // The click away goes above the card, which pushes down what is under it.
    await keep(`${far[1]} says`, 'And this one.', `${far[0]} says`);
    await chord();
    await waitFor(notice); await sleep(300); n = await notice();
    await shot('kept-right-page.png');
    check('on the right page, under the comment there', !!n && n.seen && n.about && n.pages && /md-queued-comment-mark/.test(n.under), n);
    await press('Cancel');
    await page.keyboard.press('Home'); await sleep(200);
    for (let i = 0; i < 6 && await word('And this one.'); i += 1) { await page.keyboard.press('PageUp'); await sleep(200); }

    console.log('in the three columns, by the bar');
    await page.evaluate(() => document.querySelector('.md-three-columns').click()); // its bar shows on hover
    await send.waitFor();
    await page.evaluate(() => { document.querySelector('.md-spread-pane.primary').scrollTop = 1e6; });
    await sleep(300);
    await send.click();
    await waitFor(notice); await sleep(300); n = await notice();
    await shot('kept-columns.png');
    check('the same choices, where they can be seen', !!n && JSON.stringify(n.buttons) === CHOICES && n.seen && n.about && !n.pages && /md-queued-comment-mark/.test(n.under), n);
    await press('Ask the agent to clone it into ai/');
    const waits = () => page.evaluate(() => { const all = [...document.querySelectorAll('.md-runbook-notice')]; return all.length === 1 && /^Waiting for the agent to clone it\./.test(all[0].textContent); });
    check('the clone is asked for, and the send waits', !!(await waitFor(waits)) && !!(await waitFor(() => clones() === 1)), clones());
    await askedAgain(() => send.click());
    check('a Send meanwhile goes on waiting, and does not ask again', await waits() && clones() === 1 && pointers() === 0, { clones: clones(), pointers: pointers() });
    const runbook = path.join(proj, 'ai', 'agent-threads', 'md', 'user-intent.md');
    fs.mkdirSync(path.dirname(runbook), { recursive: true });
    fs.writeFileSync(runbook, '# runbook\n');
    check('once the clone lands, all three comments go out as one', !!(await waitFor(() => pointers() === 1)) && !!(await waitFor(() => sent().length === 3)), { pointers: pointers(), sent: sent().length });
    check('and the choices are gone', !(await notice()));
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  console.log(`\n--- Results: ${passed} passed, ${failures.length} failed ---`);
  if (failures.length) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
