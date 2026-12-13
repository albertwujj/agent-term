// The agent's change brings a rolled-up md band up full on the page that
// holds it, a change to the doc or a reply on a thread, once the agent is
// through: a change while a sent thread still waits on the agent holds the
// band until the reply, which lands it on the highest place the two went to.
// A band the user already had up (split or full) comes up full on the page it
// was on. The doc is long, so each change lands off the page the user was
// reading. Drives the real app; main's file and store reads are stubbed so the
// test plays the agent by changing what they return.
//
// Run: npm run test:e2e
import { launchElectron } from './electron.mjs';
import { showPages, pressViewBar } from './view-switch.mjs';
import fs from 'node:fs';
import os from 'node:os';
import * as path from 'node:path';
import * as url from 'node:url';

const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const ELECTRON_BIN = process.platform === 'darwin'
  ? path.join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  : path.join(APP_DIR, 'node_modules/electron/dist/electron');
const DOC = path.join(APP_DIR, 'test/fixtures/md-viewer-test.md');
const paragraphs = Array.from({ length: 60 }, (_, i) =>
  `Paragraph ${i} of the document, long enough to fill lines of a page.`);
const source = (extra = {}) => ['# Doc', ...(extra.top ? [extra.top] : []), ...paragraphs, ...(extra.end ? [extra.end] : [])].join('\n\n');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-land-'));

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { passed += 1; console.log(`  ok  ${name}`); }
  else { failures.push(name + (detail ? ` (${detail})` : '')); console.log(`  FAIL ${name}${detail ? ` (${detail})` : ''}`); }
}

const app = await launchElectron({
  executablePath: ELECTRON_BIN,
  args: ['--no-sandbox', `--user-data-dir=${path.join(tmp, 'userdata')}`, APP_DIR],
  timeout: 45_000,
});
try {
  const page = await app.firstWindow();
  await page.waitForSelector('.xterm-helper-textarea');
  await page.waitForTimeout(1200);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  // The doc main serves, which the test rewrites to play the agent.
  const serve = (content, mtimeMs) => app.evaluate((_, [doc, content, mtimeMs]) => {
    globalThis.__landDoc = { doc, content, mtimeMs };
  }, [DOC, content, mtimeMs]);
  await serve(source(), 1);
  // One thread near the top, waiting on the agent.
  const ANCHOR = 'Paragraph 2 of the document, long enough to fill lines of a page.';
  const store = (agentSaid) => app.evaluate((_, [anchor, agentSaid]) => {
    const messages = [{ author: 'user', body: 'Is this right?', ts: 1, turn: 1 }];
    if (agentSaid) messages.push({ author: 'agent', body: agentSaid, ts: 2, turn: 1 });
    // The merged view main serves: the agent's reply answers the thread.
    globalThis.__landStore = { version: 1, turn: 1, threads: [{ id: 't1', anchor: { snippet: anchor }, messages }] };
  }, [ANCHOR, agentSaid]);
  await store(null);
  await app.evaluate(({ BrowserWindow, ipcMain }) => {
    BrowserWindow.getAllWindows()[0].setSize(1500, 950);
    const d = () => globalThis.__landDoc;
    for (const [channel, handler] of [
      ['read-markdown-file', () => ({ success: true, path: d().doc, content: d().content, mtimeMs: d().mtimeMs, size: d().content.length })],
      ['stat-markdown-file', () => ({ success: true, path: d().doc, mtimeMs: d().mtimeMs, size: d().content.length })],
      // A draft written as it rests stays on the page: this stub store holds none.
      ['md-sync-drafts', () => ({ success: true, ids: {} })],
      ['md-read-threads', () => ({ success: true, data: globalThis.__landStore })],
    ]) { ipcMain.removeHandler(channel); ipcMain.handle(channel, handler); }
  });
  const terminal = page.locator('.xterm-helper-textarea');
  await terminal.focus();
  await page.keyboard.type(`echo ${DOC}`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url'));
  // The document opens in the three columns. The reader takes its two
  // pages, where typing in the terminal rolls the band up.
  await showPages(app, page);
  await page.waitForSelector('.secondary .md-viewer-body p');
  await page.waitForTimeout(600);

  const band = () => page.evaluate(() => {
    const s = document.querySelector('.vb-shell.vb-md');
    if (s.classList.contains('open')) return s.classList.contains('vb-full') ? 'full' : 'golden';
    return s.classList.contains('hidden') ? 'hidden' : 'closed';
  });
  const waitBand = async (want, ms) => {
    const until = Date.now() + ms;
    let got = await band();
    while (got !== want && Date.now() < until) { await page.waitForTimeout(100); got = await band(); }
    return got;
  };
  const unseen = () => page.locator('.vb-shell.vb-md.vb-unseen').count().then(Boolean);
  const waitSeen = async () => {
    const until = Date.now() + 2500;
    while (await unseen() && Date.now() < until) await page.waitForTimeout(100);
    return !(await unseen());
  };
  // On one of the two pages, under nothing: what the user can see.
  const onScreen = (text) => page.evaluate((text) => {
    for (const p of document.querySelectorAll('.md-viewer-body p')) {
      if (!p.textContent.includes(text)) continue;
      const r = p.getBoundingClientRect();
      if (r.height <= 0) continue;
      const hit = document.elementFromPoint(r.left + 12, r.top + r.height / 2);
      if (hit && p.contains(hit)) return true;
    }
    return false;
  }, text);
  // Out of a roll-up the band comes up in the three columns, where what it
  // lands on comes to the middle of the screen.
  const inColumns = async () => {
    const on = await page.waitForFunction(() => document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'), null, { timeout: 5000 })
      .then(() => true, () => false);
    await page.waitForTimeout(2600); // the column has settled on its place
    return on;
  };
  const size = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('viewer-shortcut', 'size'));
  check('the doc is on its pages, full', await band() === 'full', await band());
  check('on its first page', await onScreen('Paragraph 0 '));

  const rollUpByTyping = async () => {
    await terminal.focus();
    await page.keyboard.type('x');
    await page.keyboard.press('Control+U'); // the typing is over
    return waitBand('hidden', 2000);
  };

  // Rolled up by typing in the terminal, the agent changes the doc's end
  // while the thread near the top still waits on it: the band holds until
  // the thread's reply, then comes up on the page holding the thread, the
  // higher of the two.
  console.log('A change while a thread waits, out of a roll-up');
  check('typing rolls the band up', await rollUpByTyping() === 'hidden', await band());
  const END = 'The agent wrote this at the very end.';
  await serve(source({ end: END }), 2);
  await page.waitForTimeout(4000); // the doc poll, and more than the rest after it
  check('the change holds the band while the thread waits', await band() === 'hidden', await band());
  check('the hidden change leaves an unseen indicator', await unseen());
  await page.waitForTimeout(6500); // past the existing nine-second flash
  check('the indicator survives the flash ending', await unseen());
  check('with a persistent edge on the rolled-up handle', await page.locator('.vb-md .vb-bar').evaluate((bar) =>
    getComputedStyle(bar).boxShadow !== 'none' && bar.getAnimations().every((a) => a.playState === 'finished')));
  await store('Yes, it is.');
  check('the reply brings it up full', await waitBand('full', 5000) === 'full', await band());
  check('in the three columns', await inColumns());
  check('where the thread is on the screen', await onScreen('Paragraph 2 '));
  check('which left the change below', !(await onScreen(END)));
  check('an off-page change remains unseen after expansion', await unseen());

  // Nothing waits now: a change at the end brings the band up on its page.
  console.log('A change with nothing waiting, out of a roll-up');
  // In the three columns the terminal is beside the document, and typing
  // in it rolls nothing up: the reader leaves by a press on the view's bar,
  // and a key in the terminal then frees the band to come back.
  await pressViewBar(page);
  check('a press on the columns\' bar rolls the band up', await waitBand('hidden', 3000) === 'hidden', await band());
  await page.waitForTimeout(600);
  check('and a key in the terminal leaves it rolled up', await rollUpByTyping() === 'hidden', await band());
  const LATER = 'The agent wrote this later, at the end.';
  await serve(source({ end: `${END}\n\n${LATER}` }), 3);
  check('the change brings it up full', await waitBand('full', 5000) === 'full', await band());
  check('in the three columns again', await inColumns());
  check('where the change is on the screen', await onScreen(LATER));
  check('which left the first page', !(await onScreen('Paragraph 0 ')));
  check('showing the changes clears the indicator', await waitSeen());

  // At the split the user is reading: the change takes the band full, on the
  // page it was on.
  console.log('From the split');
  // The split is the size chord from the three columns.
  await size();
  check('the size chord leaves the three columns for the split', await page.waitForFunction(() =>
    !document.querySelector('.md-viewer-scroll').classList.contains('md-column-focus'), null, { timeout: 4000 }).then(() => true, () => false)
    && await waitBand('golden', 2000) === 'golden', await band());
  await page.waitForTimeout(1200);
  check('whose pages are on what the column showed', await onScreen(LATER));
  const TOP = 'The agent wrote this at the top.';
  await serve(source({ top: TOP, end: `${END}\n\n${LATER}` }), 4);
  check('the change takes it full', await waitBand('full', 5000) === 'full', await band());
  await page.waitForTimeout(500);
  check('on the page the user was reading', await onScreen(LATER));
  check('which does not turn to the change', !(await onScreen(TOP)));
  check('the off-page update lights the open band too', await unseen());
  await page.locator('.primary .md-page-viewport').evaluate((pane) => { pane.scrollTop = 0; });
  check('turning to that update clears the indicator', await waitSeen());

  // A write arrives during a terminal correction. Its blocked move is consumed,
  // but the notification survives Enter and the typing timeout.
  await terminal.focus();
  await page.keyboard.type('correction draft');
  await serve(source({ top: 'Corrected top paragraph.', end: `${END}\n\n${LATER}` }), 5);
  await page.waitForTimeout(4000);
  check('typing holds the viewer rolled up with an indicator', await band() === 'hidden' && await unseen());
  await page.keyboard.press('Enter');
  await page.waitForTimeout(2500);
  check('Enter does not retry the blocked expansion', await band() === 'hidden' && await unseen());
  await page.locator('.vb-md .vb-bar').click({ position: { x: 300, y: 10 } });
  check('manually displaying the correction clears the indicator', await waitSeen());

  // A new user follow-up is not an agent update. The later agent reply is
  // the folded row's summary, the thread's latest word, so it is seen there.
  await app.evaluate(() => {
    globalThis.__landStore.threads[0].messages.push({ author: 'user', body: 'One correction.', ts: 3, turn: 2 });
  });
  await page.waitForTimeout(1500);
  check('the user follow-up does not mark an agent update', !(await unseen()));
  await app.evaluate(() => {
    globalThis.__landStore.threads[0].messages.push({ author: 'agent', body: 'Captured that correction.', ts: 4, turn: 2 });
  });
  check('a later reply is the folded row\'s summary', await page.locator('.primary .md-thread-resolved-line')
    .filter({ hasText: 'Captured that correction.' }).waitFor({ timeout: 4000 }).then(() => true, () => false));
  check('and is seen there', await waitSeen());
} finally {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
