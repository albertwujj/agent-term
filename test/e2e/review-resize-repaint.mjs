// End-to-end regression: a CLI's repaint after a change of the grid's size
// leaves a rolled-up review where it is; a print of the link after it still
// reveals the review.
//
// The three columns give the terminal another width on their way in and
// out (terminal-dock.js). A CLI that draws inline answers a change of size by
// repainting its screen, and with long lines on it the repaint leaves a stale
// copy of them in the scrollback (docs/dev/maintainer/md-editing-design.md
// measures Claude Code doing so). A review link on the screen then has one
// copy more after the resize than before, which the survey of its copies
// read as the agent printing it again: a press on the columns' bar rolled the
// band up, and a second later the review came back up in the columns.
//
// The CLI here is a stand-in that does what was measured: told of a resize,
// it repaints a beat later, and the copy of its long line printed before
// stays where it was, the repaint's under it. It also prints the line again
// when the test asks, well after any resize: the agent's "look at this".

import { launchElectron } from './electron.mjs';
import { pressViewBar } from './view-switch.mjs';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as url from 'node:url';

const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const ELECTRON_BIN = process.platform === 'darwin'
  ? path.join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  : path.join(APP_DIR, 'node_modules/electron/dist/electron');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let failures = 0;
function check(name, ok, detail) {
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${ok || detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
  if (!ok) failures++;
}

// A two-commit repo with a real package: the review renders and the band opens
// on a genuine page, the same path a session takes.
function makeReviewRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'at-review-resize-'));
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' }).toString().trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'e2e@example.com');
  git('config', 'user.name', 'e2e');
  fs.writeFileSync(path.join(repo, 'f.py'), 'a = 1\n');
  git('add', '.');
  git('commit', '-qm', 'one');
  fs.appendFileSync(path.join(repo, 'f.py'), 'a = 2\n');
  git('commit', '-qam', 'two');
  const range = `${git('rev-parse', 'HEAD~1')}..${git('rev-parse', 'HEAD')}`;
  const dir = path.join(repo, '.git', 'review', 'main');
  fs.mkdirSync(dir, { recursive: true });
  const pkg = path.join(dir, 'main.md');
  fs.writeFileSync(pkg, `---\nrange: ${range}\n---\n\n# Review\n\nA change to f.py.\n\n:::diff f.py L1-2\n`);
  return { repo, pkg };
}

// The stand-in CLI. Its line is longer than the terminal is wide beside the
// review, as a reply's line naming the review is. It notes each repaint in
// `repaints`, and prints the line again once `again` appears.
const CLI = `
import os, signal, sys, time
link, repaints, again = sys.argv[1], sys.argv[2], sys.argv[3]
line = ('I added a section to the open review package, before its one unconfirmed '
        'decision, so you can read the change there: ' + link)
def out(text):
    sys.stdout.write(text)
    sys.stdout.flush()
resized = [False]
def on_winch(signum, frame):
    resized[0] = True
signal.signal(signal.SIGWINCH, on_winch)
out(line + '\\n')
deadline = time.time() + 120
while time.time() < deadline:
    if resized[0]:
        resized[0] = False
        time.sleep(0.06)
        out(line + '\\n')
        with open(repaints, 'a') as f:
            f.write('x')
    if os.path.exists(again):
        os.remove(again)
        out(line + '\\n')
    time.sleep(0.05)
`;

async function run() {
  const { repo, pkg } = makeReviewRepo();
  const cli = path.join(repo, 'cli.py');
  const repaints = path.join(repo, 'repaints');
  const again = path.join(repo, 'again');
  fs.writeFileSync(cli, CLI);
  const repaintCount = () => { try { return fs.readFileSync(repaints, 'utf8').length; } catch { return 0; } };

  const app = await launchElectron({
    executablePath: ELECTRON_BIN,
    args: ['--no-sandbox', APP_DIR],
    timeout: 45_000,
  });
  const page = await app.firstWindow();
  try {
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('.xterm-helper-textarea', { timeout: 30_000 });
    await sleep(1200);
    await page.keyboard.press('Escape'); // the startup session picker
    await sleep(300);

    const bandState = () => page.evaluate(() => {
      const shell = document.querySelector('.vb-shell.vb-web');
      if (!shell) return 'none';
      return shell.classList.contains('open') ? 'open' : shell.classList.contains('hidden') ? 'hidden' : 'closed';
    });
    const heldAt = async (state, ms) => {
      const until = Date.now() + ms;
      while (Date.now() < until) {
        const s = await bandState();
        if (s !== state) return s;
        await sleep(100);
      }
      return state;
    };
    const until = async (test, ms) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await test()) return true;
        await sleep(100);
      }
      return false;
    };

    await page.locator('.xterm-helper-textarea').focus();
    // Not typed, or its echo is what is seen first, before Enter arms the opening.
    fs.writeFileSync(`${pkg}.link`, `review://${pkg}`);
    await page.keyboard.type(`python3 ${cli} "$(cat '${pkg}.link')" ${repaints} ${again}`);
    await page.keyboard.press('Enter');

    await page.waitForSelector('.vb-shell.vb-web.open', { timeout: 15_000 });
    check('the printed review:// opens the review', true);
    await page.waitForSelector('.web-column-view', { state: 'attached', timeout: 8000 });
    check('in the three columns', true);

    // The terminal is given the columns' width once it is shown in them,
    // and the CLI repaints for it.
    const enteredRepaint = await until(() => repaintCount() >= 1, 8000);
    check('the CLI repaints for the columns\' width', enteredRepaint, repaintCount());
    await sleep(2500); // the survey of that repaint has run

    // Out to the terminal alone: the band rolls up and the terminal has its
    // own width again, which the CLI repaints for, leaving a copy more.
    const before = repaintCount();
    await pressViewBar(page);
    await page.waitForSelector('.vb-shell.vb-web.hidden', { state: 'attached', timeout: 3000 });
    check('a press on the columns\' bar rolls the band up', true);
    const leftRepaint = await until(() => repaintCount() > before, 5000);
    check('the CLI repaints for the terminal\'s own width', leftRepaint, { before, after: repaintCount() });
    const afterRepaint = await heldAt('hidden', 4000);
    check('the repaint leaves the band rolled up', afterRepaint === 'hidden', afterRepaint);

    // Well after the resize, the link printed again is the agent's ping.
    fs.writeFileSync(again, '');
    await page.waitForSelector('.vb-shell.vb-web.open', { timeout: 6000 })
      .then(() => check('the link printed again reveals the band', true))
      .catch(async () => check('the link printed again reveals the band', false, await bandState()));
    await page.waitForSelector('.web-column-view', { state: 'attached', timeout: 6000 })
      .then(() => check('in the three columns', true))
      .catch(() => check('in the three columns', false));
  } finally {
    await app.close();
    fs.rmSync(repo, { recursive: true, force: true });
  }
  if (failures) {
    console.error(`${failures} check(s) failed`);
    process.exit(1);
  }
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
