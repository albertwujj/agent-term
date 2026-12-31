// End-to-end: a session worked through sends is named by the user's words.
//
// A Send from a document, a review or the terminal reaches the CLI as a
// pointer in the host's wording, written by the main process, so the prompt
// capture, which reads the user's keystrokes, never saw it. A window whose
// prompts were all sends had no first prompt: no name in the window, the
// taskbar or Dock, the picker or the phone, and no entry in the sessions log
// to resume it from. Each send now counts as a prompt of the user's own words
// (src/sent-words.js). This drives the real IPC path against a fake CLI:
//
//   1. a document's first send, an edit with a note: the note names the
//      session, and the picker lists it
//   2. a later comment on the document is the next prompt
//   3. a terminal comment gives the words of its comment, not the output it
//      quotes
//   4. and so does a comment on a web page
//   5. a send left in the prompt is no prompt until the user's Enter
//
// Run: node test/e2e/send-names-session.mjs

import { launchElectron } from './electron.mjs';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as url from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const sessionsLog = require(path.join(APP_DIR, 'src', 'sessions-log.js'));
const { commentsMessage } = require(path.join(APP_DIR, 'src', 'page-comment.js'));
const ELECTRON_BIN = process.platform === 'darwin'
  ? path.join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  : path.join(APP_DIR, 'node_modules/electron/dist/electron');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failures.push(name); console.log(`  ✗ ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`); }
}

const NOTE = 'This doc should be about all copy, every source and destination.';
const COMMENT = 'This paragraph is too detailed for a user doc.';
const TERMINAL_WORDS = 'yes, all three, and keep the README line short';
const PAGE_WORDS = 'say who this is for';
const LEFT_WORDS = 'cut the last sentence too';

async function waitFor(fn, ms = 8000) {
  for (const until = Date.now() + ms; Date.now() < until; await sleep(100)) {
    const v = fn();
    if (v) return v;
  }
  return fn();
}

async function main() {
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'send-names-')));
  const doc = path.join(scratch, 'copy.md');
  fs.writeFileSync(doc, '# Copy a doc into a message\n\nThe opening paragraph.\n', 'utf8');
  fs.mkdirSync(path.join(scratch, 'ai', 'agent-threads', 'md'), { recursive: true });
  fs.writeFileSync(path.join(scratch, 'ai', 'agent-threads', 'md', 'user-intent.md'), '# user intent (stub)\n');
  const UD = path.join(scratch, 'userdata');

  const app = await launchElectron({
    executablePath: ELECTRON_BIN,
    args: ['--no-sandbox', `--user-data-dir=${UD}`, APP_DIR],
    env: { ...process.env, AGENT_TERM_START_CWD: scratch, TMUX: '', STY: '', ZELLIJ: '' },
    timeout: 45_000,
  });
  const page = await app.firstWindow();
  await page.waitForSelector('.xterm-helper-textarea', { timeout: 30_000 });
  await sleep(1500);
  if (await page.evaluate(() => !!document.querySelector('.at-picker-overlay'))) {
    await page.keyboard.press('Escape');
    await sleep(200);
  }
  await page.evaluate(() => document.querySelector('.xterm-helper-textarea').focus());

  const prompts = () => sessionsLog.readLog(UD).filter((e) => e.e === 'prompt').map((e) => e.prompt);
  try {
    // A fake claude: its banner title, then it reads whatever it is sent.
    // `claude() {` is no launch (no space after the name), so defining it is
    // an ordinary shell command; running it is.
    // A program of its own, or a comment on a web page would be refused: the
    // shell itself is not to get what a site wrote.
    await page.keyboard.type(`claude() { sh -c 'printf "\\033]0;Claude Code\\007"; while read -r line; do :; done'; }`);
    await page.keyboard.press('Enter');
    await sleep(400);
    await page.keyboard.type('claude');
    await page.keyboard.press('Enter');
    await sleep(1500);

    console.log('1 — a document\'s first send names the session');
    check('no prompt before the send', prompts().length === 0, prompts());
    const first = await page.evaluate(async (docPath) => window.pty.mdAddThreads({
      docPath,
      threads: [{
        body: '[Edit]\n# <del>Copy a doc into a message</del><ins>Smart copy</ins>\n[/Edit]',
        note: 'This doc should be about all copy, every source and destination.',
        anchor: { snippet: 'Copy a doc into a message', heading: 'Copy a doc into a message' },
      }],
      batchKind: 'edits',
    }), doc);
    check('the send went', first && first.success, first);
    await waitFor(() => prompts().length >= 1);
    check('the note is the session\'s first prompt', prompts()[0] === NOTE, prompts());
    const session = sessionsLog.listSessions(UD)[0];
    check('the picker lists the session by it', session && session.prompt === NOTE, session);

    console.log('2 — a later comment is the next prompt');
    const second = await page.evaluate(async ({ docPath, body }) => window.pty.mdAddThreads({
      docPath,
      threads: [{ body, anchor: { snippet: 'The opening paragraph.', heading: 'Copy a doc into a message' } }],
      batchKind: 'comments',
    }), { docPath: doc, body: COMMENT });
    check('the send went', second && second.success, second);
    await waitFor(() => prompts().length >= 2);
    check('the comment is the next prompt', prompts()[1] === COMMENT, prompts());

    console.log('3 — a terminal comment gives its own words');
    // What is quoted looks like a comment itself, as one sent before does on the screen.
    const quoted = ['[Comment on selection]', 'not what the user says', '[/Comment]'];
    const message = commentsMessage([{
      kind: 'selection', comment: TERMINAL_WORDS, createdAt: 1, selectedText: quoted.join('\n'),
      contextLines: quoted.map((text, row) => ({ row, text })), selection: { start: { row: 0, column: 0 }, end: { row: 2, column: 10 } },
    }]);
    const third = await page.evaluate(async (body) => window.pty.submitInlineComment(body), message);
    check('the send went', third && third.success, third);
    await waitFor(() => prompts().length >= 3);
    check('the comment\'s words are the prompt', prompts()[2] === TERMINAL_WORDS, prompts());

    console.log('4 — and so does one on a web page');
    await sleep(1500);
    const onPage = await page.evaluate(async (body) => window.pty.submitInlineComment(body), commentsMessage([{
      kind: 'page', comment: PAGE_WORDS, createdAt: 1, selectedText: quoted.join('\n'), page: { key: 'k', url: 'https://a.example/', title: 'A page', before: '', after: '' },
    }]));
    check('the send went', onPage && onPage.success, onPage);
    await waitFor(() => prompts().length >= 4);
    check('the comment\'s words are the prompt', prompts()[3] === PAGE_WORDS, prompts());

    console.log('5 — a send left in the prompt waits for the Enter');
    // The last send's Enter follows its echo, a moment after it returns.
    await sleep(1500);
    const fourth = await page.evaluate(async (body) => window.pty.submitInlineComment(body, { toPrompt: true }),
      commentsMessage([{ kind: 'line', targetLine: { row: 1, text: 'line' }, comment: LEFT_WORDS, createdAt: 1 }]));
    check('the send went to the prompt', fourth && fourth.success, fourth);
    await sleep(1200);
    check('no prompt yet', prompts().length === 4, prompts());
    await page.keyboard.press('Enter');
    await waitFor(() => prompts().length >= 5);
    check('the Enter submits the words', prompts()[4] === LEFT_WORDS, prompts());
  } finally {
    await app.close();
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) { console.log('failures:', failures); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
