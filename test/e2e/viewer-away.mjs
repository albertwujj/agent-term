// End-to-end: the viewer band while the user is away, against a fake Claude in
// the real PTY, with the away bound cut to seconds (AGENT_TERM_AWAY_MS).
//
//   - Away from a terminal that printed nothing since their last input, the
//     band stays as they left it.
//   - Away while the agent prints, a full band drops to the split, and not
//     before the bound.
//   - The agent's write to the open doc leaves the split as it is.
//   - The user's return moves nothing; the next write brings the band up full.
//   - A band rolled up by typing comes out on the split when the agent writes
//     while the user is away.
//   - A handoff the agent prints while the user is away opens on the split.
//
// Playwright's keys never reach main's input watchers (its clicks do), so the
// user's presence is given through `present` and `movePointer` below, which
// send input the way the window gets it, and each typed line counts as one.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { launchElectron } from './electron.mjs';

const require = createRequire(import.meta.url);
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const AWAY_MS = 5000;

let failures = 0;
function check(name, ok, detail) {
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${ok || detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
  if (!ok) failures++;
}

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-viewer-away-')));
const repo = path.join(tmp, 'repo');
fs.mkdirSync(repo);
execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo, stdio: 'pipe' });
const conversation = path.join(repo, '.git', 'conversation');
fs.mkdirSync(conversation, { recursive: true });
const doc = (title) => `# ${title}\n\nThe first paragraph of this conversation doc.\n`;
for (const name of ['first', 'late']) fs.writeFileSync(path.join(conversation, `${name}.md`), doc(name));
const firstDoc = path.join(conversation, 'first.md');

// The fake prints only what a line asks for, so the terminal is quiet between.
const fake = path.join(tmp, 'fake-claude.cjs');
fs.writeFileSync(fake, `
  const path = require('node:path');
  const conversation = ${JSON.stringify(conversation)};
  process.stdout.write('\\x1b]0;✳ Fake session\\x07');
  // A stretch of the agent's work: lines enough to count as real content, and
  // none repeating one on screen, which would read as a repaint.
  let lines = 0;
  const talk = () => {
    for (let i = 0; i < 8; i++) setTimeout(() => process.stdout.write('line ' + (++lines) + ' of the agent at work\\r\\n'), 1500 + i * 250);
  };
  function onLine(line) {
    if (/open please/.test(line)) {
      setTimeout(() => process.stdout.write('\\r\\n' + path.join(conversation, 'first.md') + '\\r\\n'), 300);
    } else if (/post late/.test(line)) {
      talk();
      setTimeout(() => process.stdout.write('\\r\\n' + path.join(conversation, 'late.md') + '\\r\\n'), ${AWAY_MS} + 3000);
    } else if (/talk/.test(line)) {
      talk();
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
  env: { ...process.env, AGENT_TERM_START_CWD: repo, AGENT_TERM_AWAY_MS: String(AWAY_MS), TMUX: '', STY: '', ZELLIJ: '' },
  timeout: 45_000,
});
try {
  const page = await app.firstWindow();
  await page.waitForSelector('.xterm-helper-textarea', { timeout: 30_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 950));
  // On a desktop in use the real pointer crossing this window is input too,
  // and would restart the bound. The test's own input does not come through
  // the window system, so the window can let the pointer through.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true));
  await sleep(1000);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  const terminal = page.locator('.xterm-helper-textarea');
  // The user, as main sees them: a key, or the pointer moving over the window.
  const present = () => app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Shift' });
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Shift' });
  });
  const movePointer = () => app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    contents.sendInputEvent({ type: 'mouseMove', x: 400, y: 300 });
    contents.sendInputEvent({ type: 'mouseMove', x: 420, y: 310 }); // a second spot: the pointer moved
  });
  // A typed line is the user here, as their own keys would say.
  const typeLine = async (text) => {
    await terminal.focus();
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
    await present();
  };
  const band = () => page.evaluate(() => {
    const shell = document.querySelector('.vb-shell.vb-md');
    if (!shell) return 'none';
    if (shell.classList.contains('open')) return shell.classList.contains('vb-full') ? 'full' : 'golden';
    return shell.classList.contains('hidden') ? 'hidden' : 'closed';
  });
  const waitBand = async (state, timeout) => {
    const until = Date.now() + timeout;
    let now;
    while ((now = await band()) !== state && Date.now() < until) await sleep(100);
    return now;
  };
  // Every size the band shows over a stretch.
  const sizesOver = async (ms) => {
    const sizes = new Set();
    const until = Date.now() + ms;
    while (Date.now() < until) { sizes.add(await band()); await sleep(100); }
    return [...sizes];
  };
  const bar = page.locator('.vb-shell.vb-md .vb-bar');
  const clickBar = async () => {
    await bar.click({ position: { x: 300, y: 10 } });
    await sleep(450); // a step swallows clicks off the bar for a beat
  };
  let writes = 0;
  const agentWrites = () => {
    writes += 1;
    fs.appendFileSync(firstDoc, `\nThe agent wrote this, write ${writes}.\n`);
    return `The agent wrote this, write ${writes}.`;
  };
  const shows = (text) => page.evaluate((text) => {
    const body = document.querySelector('.primary .md-viewer-body');
    return !!body && body.textContent.includes(text);
  }, text);
  const waitShows = async (text, timeout) => {
    const until = Date.now() + timeout;
    while (!(await shows(text)) && Date.now() < until) await sleep(100);
    return shows(text);
  };

  await typeLine(`claude() { ${quote(process.execPath)} ${quote(fake)} "$@"; }`);
  await sleep(300);
  await typeLine('claude');
  await sleep(1500);

  // Away from a quiet terminal: nothing to come back to, so nothing moves.
  await typeLine('open please');
  check('the doc opens full', await waitBand('full', 8000) === 'full', await band());
  await sleep(1500); // the path has printed
  await present();
  check('away from a quiet terminal, the band stays full', (await sizesOver(AWAY_MS + 2000)).join() === 'full', await band());

  // Away while the agent prints: the split, once the bound has run.
  await typeLine('talk');
  await waitBand('hidden', 2000);
  await clickBar();
  check('the handle brings it back at full', await waitBand('full', 2000) === 'full', await band());
  await present();
  check('the band holds full until the bound has run', (await sizesOver(AWAY_MS - 1500)).join() === 'full', await band());
  check('going away while the agent prints drops it to the split', await waitBand('golden', 4000) === 'golden', await band());

  // The agent's write while away: the split holds.
  const first = agentWrites();
  check("the agent's write lands in the doc", await waitShows(first, 5000));
  check('and leaves the split as it is', (await sizesOver(3000)).join() === 'golden', await band());

  // Back: nothing moves, and the next write brings the band up as it always has.
  await movePointer();
  check('the return moves nothing', (await sizesOver(1000)).join() === 'golden', await band());
  agentWrites();
  check('the next write brings the band up full', await waitBand('full', 6000) === 'full', await band());

  // Rolled up by typing, then away: the agent's write brings it out on the split.
  await typeLine('talk');
  check('typing a prompt rolls the viewer up', await waitBand('hidden', 2000) === 'hidden', await band());
  await sleep(AWAY_MS + 1000);
  agentWrites();
  check('a write while away brings it out on the split', await waitBand('golden', 6000) === 'golden', await band());
  check('and no further', (await sizesOver(2500)).join() === 'golden', await band());

  // A handoff printed while away opens on the split.
  await present();
  await page.locator('.vb-shell.vb-md .vb-close').click({ force: true });
  await waitBand('closed', 2000);
  await typeLine('post late');
  check('a handoff printed while away opens on the split', await waitBand('golden', AWAY_MS + 3000 + 8000) === 'golden', await band());
  const title = await page.locator('.vb-shell.vb-md .vb-title').textContent();
  check('it is the doc the agent printed', title.endsWith('late.md'), title);
  check('and stays there', (await sizesOver(2000)).join() === 'golden', await band());

  // Back, the bar works as ever.
  await present();
  await clickBar();
  check('back, a click on the bar takes it full', await waitBand('full', 2000) === 'full', await band());
} finally {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
