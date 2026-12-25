// End-to-end: a review that cannot render because markdown-it-py does not
// import for the Python AgentTerm renders it with offers to have the agent
// install it. The offer stands under the chrome bar in place of the error
// toast, names the interpreter, and its button carries the prompt it sends.
// The ask submits that prompt to the terminal and the strip waits; once the
// import works the review opens on its own. The ✕ ends an offer and its wait.
//
// Drives the real app and the real review render. The module is hidden by a
// package on PYTHONPATH that raises ImportError, ahead of the installed one,
// and the "install" takes it away, so the interpreter's own markdown-it-py
// must be there (as review e2e tests need). The pty's shell is a tiny script
// that appends every submitted line to a file, so what the terminal typed on
// the user's behalf is read back exactly.
//
// Run: npm run test:e2e
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchElectron } from './electron.mjs';

const require = createRequire(import.meta.url);
const { reviewDepInstallPrompt } = require('../../src/review-python-dep.js');
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHOT_DIR = process.env.AGENT_TERM_E2E_SHOTS || path.join(os.tmpdir(), 'agent-term-e2e');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-review-dep-')));

const probe = execFileSync('bash', ['-lc', 'python3 -c "import sys, markdown_it; print(sys.executable)" 2>&1 || true'], { encoding: 'utf8' }).trim();
if (!probe.startsWith('/')) {
  console.error(`markdown-it-py must import for the python3 a login shell finds, to stand for the install: ${probe}`);
  process.exit(1);
}
const python = probe.split('\n').pop();

const stub = path.join(tmp, 'pystub');
const hide = () => {
  fs.mkdirSync(path.join(stub, 'markdown_it'), { recursive: true });
  fs.writeFileSync(path.join(stub, 'markdown_it', '__init__.py'), 'raise ImportError("hidden by the test")\n');
};
const install = () => fs.rmSync(path.join(stub, 'markdown_it'), { recursive: true, force: true });
hide();

const repo = path.join(tmp, 'repo');
fs.mkdirSync(repo);
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'e2e');
git('config', 'user.email', 'e2e@example.invalid');
fs.writeFileSync(path.join(repo, 'f.js'), 'export const a = 1;\n');
git('add', '.');
git('commit', '-qm', 'Base');
const base = git('rev-parse', 'HEAD');
fs.appendFileSync(path.join(repo, 'f.js'), 'export const b = 2;\n');
git('commit', '-qam', 'Add b');
const dir = path.join(repo, '.git', 'review', 'main');
fs.mkdirSync(dir, { recursive: true });
const pkg = path.join(dir, 'main.md');
fs.writeFileSync(pkg, `---\nrange: ${base}..${git('rev-parse', 'HEAD')}\n---\n\n# Review\n\nThe reviewed prose.\n\n:::diff f.js L1-2\n`);

const typed = path.join(tmp, 'typed.txt');
const shell = path.join(tmp, 'shell.sh');
fs.writeFileSync(shell, '#!/bin/sh\nwhile IFS= read -r line; do printf \'%s\\n\' "$line" >> "$AT_E2E_TYPED"; done\n');
fs.chmodSync(shell, 0o755);
const unbracket = (s) => s.replace(/\x1b\[200~/g, '').replace(/\x1b\[201~/g, '');
const typedLines = () => (fs.existsSync(typed) ? fs.readFileSync(typed, 'utf8').split('\n').filter(Boolean) : []);
const promptLines = () => typedLines().filter((l) => /Install markdown-it-py for it\./.test(unbracket(l)));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let failures = 0;
function check(name, ok, detail) {
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${ok || detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
  if (!ok) failures++;
}
const waitFor = async (fn, ms = 15_000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { const v = await fn(); if (v) return v; } catch {}
    await sleep(150);
  }
  return null;
};

const app = await launchElectron({
  executablePath: require('electron'),
  args: ['--no-sandbox', `--user-data-dir=${path.join(tmp, 'userdata')}`, APP_DIR],
  env: {
    ...process.env, PYTHONPATH: stub, SHELL: shell, AT_E2E_TYPED: typed,
    AGENT_TERM_START_CWD: repo, AGENT_STREAM_HUB_URL: '/', TMUX: '', STY: '', ZELLIJ: '',
  },
  timeout: 45_000,
});
try {
  const page = await app.firstWindow();
  // The recording shell prints no prompt; the helper textarea's attachment
  // says the terminal is up.
  await page.waitForSelector('.xterm-helper-textarea', { state: 'attached', timeout: 30_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 720));
  await sleep(1000);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');

  const openReview = async () => {
    await page.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type(`echo review://${pkg}`);
    await page.keyboard.press('Enter');
    await sleep(700);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url'));
  };
  const strip = () => page.evaluate(() => {
    const n = document.querySelector('.at-notice-standalone');
    if (!n) return null;
    const action = n.querySelector('.at-notice-action');
    const link = n.querySelector('.at-notice-link');
    const r = n.getBoundingClientRect();
    return {
      text: n.querySelector('.at-notice-text').textContent,
      link: link ? link.textContent : null,
      action: action ? action.textContent : null,
      title: action ? action.title : null,
      height: r.height,
    };
  });
  const errorToasts = () => page.evaluate(() => [...document.body.children]
    .filter((el) => /markdown-it-py is required/.test(el.textContent)).length);
  const bandOpen = () => page.evaluate(() => !!document.querySelector('.vb-shell.vb-web.open'));
  const inReview = (code) => app.evaluate(({ webContents }, code) => {
    const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview'
      && /[/\\]review[/\\]main[/\\]main\.html(?:$|[?#])/.test(w.getURL()));
    return guest ? guest.executeJavaScript(code) : null;
  }, code);

  console.log('a review whose render cannot import markdown-it-py');
  await openReview();
  const offered = await waitFor(strip);
  check('an offer stands under the chrome bar, naming the interpreter',
    !!offered && offered.text.startsWith(`Reviews need markdown-it-py, which is not installed for ${python}.`), offered);
  check('it links the setup step', !!offered && offered.link === 'setup', offered);
  check("its button asks the agent, and carries the prompt it sends",
    !!offered && offered.action === 'Ask the agent to install it' && offered.title === reviewDepInstallPrompt(python), offered);
  check('in place of the error toast', (await errorToasts()) === 0, await errorToasts());
  check('and the band stays closed: there is no page', !(await bandOpen()));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOT_DIR, 'review-dep-offer.png') });

  console.log('the setup page');
  await page.click('.at-notice-standalone .at-notice-link');
  check("it opens at the step, from AgentTerm's own checkout", !!(await waitFor(() => page.evaluate(() => {
    const el = [...document.querySelectorAll('.md-viewer-body h3')].find((h) => h.textContent.trim() === 'Install the terminal' && h.getClientRects().length);
    const top = el && el.getBoundingClientRect().top;
    return !!el && top >= 0 && top < innerHeight / 2;
  }))));
  await sleep(600);
  await page.screenshot({ path: path.join(SHOT_DIR, 'review-dep-setup-page.png') });
  check('the offer stays', (await strip()) !== null);

  console.log('the ✕ ends it');
  await page.click('.at-notice-standalone .at-notice-close');
  check('the strip is gone', (await strip()) === null);
  check('and nothing went to the terminal', promptLines().length === 0, typedLines());

  console.log('asked again, and taken');
  await openReview();
  check('the offer is back', !!(await waitFor(strip)));
  check('one strip, not two', await page.locator('.at-notice-standalone').count() === 1);
  await page.click('.at-notice-standalone .at-notice-action');
  const line = await waitFor(() => promptLines()[0] || null);
  check('the terminal submitted the prompt, word for word, as one bracketed paste',
    !!line && line.startsWith('\x1b[200~') && line.endsWith('\x1b[201~') && unbracket(line) === reviewDepInstallPrompt(python), line);
  const waiting = await waitFor(async () => {
    const s = await strip();
    return s && /^Waiting for the agent to install markdown-it-py\./.test(s.text) ? s : null;
  });
  check('the strip waits, with no second ask', !!waiting && waiting.action === null, waiting);
  await page.screenshot({ path: path.join(SHOT_DIR, 'review-dep-waiting.png') });
  await sleep(1800); // the two before it are counted
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type(`echo review://${pkg}`); // the link printed again meanwhile
  await page.keyboard.press('Enter');
  await sleep(2500);
  const held = await strip();
  check('the review is still held, and the strip still waits', !(await bandOpen()) && !!held && held.action === null, held);

  install();
  check('once the import works, the review opens on its own',
    !!(await waitFor(() => inReview('/The reviewed prose/.test(document.body.textContent)'))));
  check('the strip is gone', (await strip()) === null);
  check('one prompt in all', promptLines().length === 1, promptLines().length);
} finally {
  await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
}
if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log('review-dep-install passed');
