// The open viewer in the list of viewers (Cmd/Ctrl+Shift+U): always its first row, marked.
// Enter opens the last viewer that is not in front of the user. A hidden one comes back as
// it was left, at its place in the document and with a comment not yet sent. From one on
// the screen it goes to the one before, and the next Enter back. For a document and a review.
//
// Run after npm run build: node test/e2e/viewer-list-open.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { launchElectron, CHECKOUT_DIR } from './electron.mjs';
import { pressViewBar } from './view-switch.mjs';

const require = createRequire(import.meta.url);
const shots = process.env.AGENT_TERM_SHOTS;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-openrow-')));
const repo = path.join(tmp, 'repo');
fs.mkdirSync(repo);
const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' }).toString().trim();
git('init', '-q', '-b', 'main');
git('config', 'user.email', 'e2e@example.com');
git('config', 'user.name', 'e2e');
const text = (name) => `# The ${name}\n\n${Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1} of the ${name}, a line of it.`).join('\n\n')}\n`;
for (const name of ['notes', 'plan']) fs.writeFileSync(path.join(repo, `${name}.md`), text(name));
fs.writeFileSync(path.join(repo, 'f.py'), 'a = 1\n');
git('add', '.');
git('commit', '-qm', 'one');
fs.appendFileSync(path.join(repo, 'f.py'), 'a = 2\n');
git('commit', '-qam', 'two');
const pkgDir = path.join(repo, '.git', 'review', 'main');
fs.mkdirSync(pkgDir, { recursive: true });
fs.writeFileSync(path.join(pkgDir, 'main.md'), `---\nrange: ${git('rev-parse', 'HEAD~1')}..${git('rev-parse', 'HEAD')}\n---\n\n# Review\n\nA change.\n\n:::diff f.py L1-2\n`);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, fn, ms = 20_000) {
  let last;
  for (const by = Date.now() + ms; Date.now() < by; await sleep(100)) {
    last = await fn();
    if (last) return last;
  }
  throw new Error(`${what}: ${JSON.stringify(last)}`);
}

const app = await launchElectron({
  executablePath: require('electron'),
  args: ['--no-sandbox', `--user-data-dir=${path.join(tmp, 'userdata')}`, CHECKOUT_DIR],
  env: { ...process.env, AGENT_TERM_START_CWD: repo, AGENT_STREAM_HUB_URL: '/', TMUX: '', STY: '', ZELLIJ: '' },
  timeout: 45_000,
});
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.xterm-helper-textarea');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1500, 860));
  await sleep(1000);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  const picture = async (name) => { if (shots) { await sleep(300); await page.screenshot({ path: path.join(shots, `openrow-${name}.png`) }); } };
  const list = async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('viewer-shortcut', 'selector'));
    await page.waitForSelector('.at-vsel-overlay');
    await until('its keyboard', () => page.evaluate(() => document.activeElement.classList.contains('at-vsel-input')));
    return page.evaluate(() => [...document.querySelectorAll('.at-vsel-row')].map((row) => {
      const mark = row.querySelector('.at-vsel-state');
      const name = row.querySelector('.at-vsel-key').textContent.split('/').pop();
      return `${row.classList.contains('at-vsel-row-selected') ? '> ' : ''}${name}${mark ? ` (${mark.textContent})` : ''}`;
    }));
  };
  const enter = async () => { await page.keyboard.press('Enter'); await until('the list closes', async () => !(await page.locator('.at-vsel-overlay').count())); };
  const showing = () => page.evaluate(() => {
    if (document.querySelector('.vb-shell.vb-web.open')) return 'review';
    const title = document.querySelector('.vb-shell.vb-md.open .md-viewer-body h1');
    return title ? title.textContent : '';
  });
  const shows = (what) => until(`${what} on the screen`, async () => (await showing()) === what, 30_000);
  const hide = async () => { await pressViewBar(page); await until('nothing on the screen', async () => (await showing()) === ''); };
  const find = async (name, what) => {
    await list();
    await page.keyboard.type(name);
    await page.locator('.at-vsel-row', { hasText: name }).first().waitFor();
    await enter();
    await shows(what);
    await sleep(1000);
  };

  await find('notes.md', 'The notes');
  assert.equal((await list())[0], '> notes.md (open)', 'the one there is, with nothing to go to');
  await page.keyboard.press('Escape');
  await until('the list closes', async () => !(await page.locator('.at-vsel-overlay').count()));
  assert.equal(await showing(), 'The notes', 'Esc closes the list alone');
  await find('plan.md', 'The plan');

  // ---- on the screen ----

  assert.deepEqual((await list()).slice(0, 2), ['plan.md (open)', '> notes.md']);
  await picture('open');
  await enter();
  await shows('The notes');
  await sleep(600);
  assert.deepEqual((await list()).slice(0, 2), ['notes.md (open)', '> plan.md'], 'and back');
  await enter();
  await shows('The plan');
  await sleep(600);
  await list();
  await page.keyboard.press('ArrowUp');
  await enter();
  await sleep(500);
  assert.equal(await showing(), 'The plan', 'its own row leaves it there');

  // ---- hidden ----

  const scroller = '.primary .md-page-viewport';
  await page.evaluate((at) => { document.querySelector(at).scrollTop = 700; }, scroller);
  await sleep(400);
  const place = await page.evaluate((at) => document.querySelector(at).scrollTop, scroller);
  assert.ok(place > 300, 'the document is long enough');
  const spot = await page.evaluate((at) => {
    const view = document.querySelector(at).getBoundingClientRect();
    const one = [...document.querySelectorAll('.primary .md-viewer-body p')].find((el) => el.getBoundingClientRect().top > view.top + 80);
    const box = one.getBoundingClientRect();
    return { x: box.left + 40, y: box.top + 12 };
  }, scroller);
  await page.mouse.click(spot.x, spot.y);
  await sleep(300);
  await page.keyboard.type('Half a thought');
  await page.waitForSelector('.md-comment-card textarea');
  await sleep(400);
  await hide();
  assert.deepEqual((await list()).slice(0, 2), ['> plan.md (hidden)', 'notes.md']);
  await picture('hidden');
  await enter();
  await shows('The plan');
  await sleep(800);
  const back = await page.evaluate((at) => document.querySelector(at).scrollTop, scroller);
  assert.ok(Math.abs(back - place) < 30, `at the place it was left (${back}, ${place})`);
  assert.match(await page.locator('.primary .md-anno-text').first().textContent(), /Half a thought/, 'with the comment typed there');

  // ---- a review ----

  await find('main.md', 'review');
  assert.equal((await list()).slice(0, 2).join(), 'main.md (open),> plan.md');
  await page.keyboard.press('Escape');
  await sleep(500);
  await hide();
  assert.equal((await list()).slice(0, 2).join(), '> main.md (hidden),plan.md');
  await enter();
  await shows('review');

  assert.deepEqual(errors, []);
  console.log('PASS viewer list, the open one: first and marked, and Enter opens the last that is not on the screen');
} finally {
  await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
