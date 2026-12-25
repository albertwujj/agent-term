// A link to a section shows the section, in this document or another, and a
// match of a search is on the page, also in a window so narrow that one page
// fits: what would be on the page beside it does not count as shown.
//   node test/e2e/md-one-page-links.mjs
import assert from 'node:assert/strict';
import { launchElectron } from './electron.mjs';
import { showPages } from './view-switch.mjs';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as url from 'node:url';

const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const ELECTRON_BIN = process.platform === 'darwin'
  ? path.join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  : path.join(APP_DIR, 'node_modules/electron/dist/electron');
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'one-page-')));
const home = path.join(scratch, 'home');
const proj = path.join(scratch, 'proj');
fs.mkdirSync(home); fs.mkdirSync(proj);
const shell = path.join(scratch, 'shell.sh'); // takes what is typed, and does nothing
fs.writeFileSync(shell, '#!/bin/sh\nwhile IFS= read -r line; do :; done\n');
fs.chmodSync(shell, 0o755);
// A section every few lines, so that some stand on the page that would be the
// right one, whatever the window's height.
const STEPS = [4, 6, 8, 10];
const sections = (name) => Array.from({ length: 40 }, (_, i) =>
  `## ${name} step ${i}\n\nWhat step ${i} takes is said here in a few words, and the word quartz${i} marks it.`).join('\n\n');
const links = STEPS.map((i) => `[here ${i}](#first-step-${i}), [there ${i}](second.md#second-step-${i})`).join(', ');
const doc = path.join(proj, 'first.md');
fs.writeFileSync(doc, `# First\n\n${links}\n\n${sections('First')}\n`);
fs.writeFileSync(path.join(proj, 'second.md'), `# Second\n\n${sections('Second')}\n`);

const app = await launchElectron({
  executablePath: ELECTRON_BIN,
  args: ['--no-sandbox', `--user-data-dir=${path.join(scratch, 'ud')}`, APP_DIR],
  env: { ...process.env, HOME: home, SHELL: shell, AGENT_TERM_START_CWD: proj },
  timeout: 45_000,
});
try {
  const page = await app.firstWindow();
  await page.waitForSelector('.xterm-helper-textarea', { state: 'attached', timeout: 30_000 });
  await sleep(1500);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  page.setDefaultTimeout(8000);

  // Whether the words can be seen, on a page that is shown.
  const seen = (selector, words) => page.evaluate(([selector, words]) => [...document.querySelectorAll('.md-spread-pane')].some((pane) => {
    const clip = pane.getBoundingClientRect();
    return [...pane.querySelectorAll(selector)].some((el) => {
      const r = el.getBoundingClientRect();
      if (el.textContent.trim() !== words || !r.width || r.top < clip.top || r.bottom > clip.bottom) return false;
      const at = document.elementFromPoint(r.left + Math.min(8, r.width / 2), r.top + r.height / 2);
      return !!at && (el.contains(at) || at.contains(el));
    });
  }), [selector, words]);
  const until = async (fn) => { for (let i = 0; i < 30; i += 1) { if (await fn()) return true; await sleep(100); } return false; };
  const title = (words) => page.waitForFunction((words) => {
    const h = document.querySelector('.vb-shell.vb-md.open .md-viewer-body h1');
    return !!h && h.textContent === words;
  }, words);
  const open = async () => {
    await page.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type(`echo ${doc}`);
    await page.keyboard.press('Enter');
    await sleep(500);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url'));
    await title('First');
    if (await page.locator('.md-column-focus').count()) await showPages(app, page);
    await sleep(300);
  };
  const follow = (words) => page.locator('.md-spread-pane.primary a').getByText(words, { exact: true }).click({ modifiers: [MOD] });
  const close = async () => { await page.locator('.vb-shell.vb-md .vb-close').dispatchEvent('click'); await sleep(200); };

  for (const [width, one] of [[900, true], [1500, false]]) {
    await page.setViewportSize({ width, height: 860 });
    await sleep(400);
    const at = `${width} wide`;
    for (const i of STEPS) {
      await open();
      assert.equal(await page.evaluate(() => !!document.querySelector('.md-spread-one')), one, `${at} shows ${one ? 'one page' : 'two pages'}`);
      await follow(`here ${i}`);
      assert.ok(await until(() => seen('h2', `First step ${i}`)), `${at}: the link goes to step ${i} of this document`);
      await close();
      await open();
      await follow(`there ${i}`);
      await title('Second');
      if (await page.locator('.md-column-focus').count()) await showPages(app, page);
      assert.ok(await until(() => seen('h2', `Second step ${i}`)), `${at}: the link goes to step ${i} of the other document`);
      await close();
    }
    for (const i of [5, 7, 9, 11]) {
      await open();
      await page.evaluate(() => document.querySelector('.vb-shell.vb-md').focus());
      await page.keyboard.press(`${MOD}+f`);
      await page.waitForFunction(() => document.activeElement.id === 'search-input');
      await page.keyboard.type(`quartz${i} `);
      assert.ok(await until(() => seen('mark.md-search-match.current', `quartz${i}`)), `${at}: the match quartz${i} is on the page`);
      await page.keyboard.press('Escape');
      await close();
    }
  }
  console.log('PASS a link to a section and a match of a search are on the page, with one page and with two');
} finally {
  await app.close().catch(() => {});
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
}
