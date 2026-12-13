// End-to-end: a paragraph whose sent edit awaits the agent takes a comment,
// and the comment reaches the store saying the user began it before the
// agent's reply on that paragraph was shown (`unseen_replies`,
// agent-threads format.md). Once the reply has shown, a new comment there
// carries no such stamp. Drives the real path: click and keys in the viewer,
// renderer -> main -> the store file, and the agent's journal read back by
// the viewer's poll.

import { launchElectron } from './electron.mjs';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as url from 'node:url';

const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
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

const P1 = 'The poller reads the file once a second.';

async function main() {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'md-unseen-'));
  const doc = path.join(scratch, 'plan.md');
  fs.writeFileSync(doc, `# Plan\n\n${P1}\n\nA second paragraph stays apart.\n`, 'utf8');
  fs.mkdirSync(path.join(scratch, 'ai', 'agent-threads', 'md'), { recursive: true });
  fs.writeFileSync(path.join(scratch, 'ai', 'agent-threads', 'md', 'user-intent.md'), '# user intent (stub)\n');
  const storePath = path.join(scratch, '.agent-threads', 'plan-comments.json');
  const journalPath = storePath.replace('-comments.json', '-agent.jsonl');
  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  // An edit of the first paragraph, sent and not yet answered: it seals it.
  fs.writeFileSync(storePath, JSON.stringify({ version: 1, turn: 1, threads: [{
    id: 't-edit', ref: 1, anchor: { snippet: P1 }, anchor_status: 'ok',
    messages: [{ author: 'user', body: '[Edit]\nThe poller <del>reads</del><ins>polls</ins> the file once a second.\n[/Edit]', ts: Date.now() - 5000, turn: 1 }],
  }] }));

  const app = await launchElectron({
    executablePath: ELECTRON_BIN,
    args: ['--no-sandbox', `--user-data-dir=${path.join(scratch, 'userdata')}`, APP_DIR],
    env: { ...process.env, AGENT_TERM_START_CWD: scratch, TMUX: '', STY: '', ZELLIJ: '' },
    timeout: 45_000,
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.xterm-helper-textarea', { timeout: 30_000 });
  await sleep(1200);
  if (await page.evaluate(() => !!document.querySelector('.at-picker-overlay'))) {
    await page.keyboard.press('Escape');
    await sleep(200);
  }
  await page.setViewportSize({ width: 1500, height: 900 });

  try {
    await page.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type(`echo ${doc}`);
    await page.keyboard.press('Enter');
    await sleep(700);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open-recent-viewer-url'));
    await page.waitForSelector('.vb-md.open .primary p.md-sealed');
    await sleep(400);

    // The middle of a word of the sealed paragraph, on the left page.
    const wordPoint = (word) => page.evaluate(([word]) => {
      const p = [...document.querySelectorAll('.primary .md-viewer-body p')].find((el) => el.textContent.includes('the file'));
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walker.nextNode())) {
        const at = n.data.indexOf(word);
        if (at < 0) continue;
        const r = document.createRange();
        r.setStart(n, at + 1);
        r.setEnd(n, at + 2);
        const b = r.getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      }
      return null;
    }, [word]);
    const comment = async (text) => {
      const at = await wordPoint('second');
      await page.mouse.click(at.x, at.y);
      await sleep(250);
      await page.keyboard.type(text);
      await sleep(150);
      const open = await page.evaluate(() => !!document.querySelector('.md-comment-card textarea'));
      await page.keyboard.press('Enter');
      await sleep(600);
      return open;
    };
    const newest = () => {
      const store = JSON.parse(fs.readFileSync(storePath, 'utf8'));
      return store.threads[store.threads.length - 1];
    };

    console.log('a sealed paragraph takes a comment, stamped with the edit it waits on');
    check('typing on the sealed paragraph opens a comment', await comment('Also say why once a second.'));
    let sent = newest();
    check('the comment reached the store', sent.id !== 't-edit' && /why once a second/.test(sent.messages[0].body), sent);
    check('naming the edit whose reply was not shown', JSON.stringify(sent.messages[0].unseen_replies) === '["t-edit"]', sent.messages[0]);

    console.log('once the replies have shown, a new comment carries no stamp');
    const now = Date.now();
    fs.writeFileSync(journalPath, [
      { thread: 't-edit', body: 'Changed it to polls.', ts: now, turn: 2 },
      { thread: sent.id, body: 'Added the reason.', ts: now, turn: 2 },
    ].map((e) => JSON.stringify(e) + '\n').join(''));
    await sleep(1600); // the viewer's poll shows them
    check('typing there still opens a comment', await comment('Thanks, that reads well.'));
    sent = newest();
    check('the new comment reached the store', /reads well/.test(sent.messages[0].body), sent);
    check('with no stamp', !('unseen_replies' in sent.messages[0]), sent.messages[0]);
    check('no renderer errors', errors.length === 0, errors);
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(scratch, { recursive: true, force: true });
  }

  console.log(`\n--- Results: ${passed} passed, ${failures.length} failed ---`);
  if (failures.length) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
