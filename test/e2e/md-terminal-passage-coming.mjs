// End-to-end: a thread's reply that leads to the terminal waits for what it
// leads to.
//
// An agent that talks about a thread in the terminal writes a reply on the
// thread with the way there (`reply --terminal`), and prints what it says
// under the thread's reference alone on a line. The order is its own. A
// reply written first used to show its row at once, and a press on it was
// told the reference was not in the terminal's output, as of output that is
// gone. Now the window watches its terminal for reference lines
// (src/ref-line-watch.js) and the row says the passage is coming until the
// thread's own reference is printed (src/agent-journal.js, passageToCome).
//
// The store, the journal's merge, the terminal and its watch are the app's.
// The agent's side is written here as an agent writes it, and its being at
// work is said to the window as main says it (the shell here is no CLI).
import assert from 'node:assert/strict';
import { launchElectron } from './electron.mjs';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as url from 'node:url';

const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const ELECTRON_BIN = process.platform === 'darwin'
  ? path.join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  : path.join(APP_DIR, 'node_modules/electron/dist/electron');
const SHOTS = process.env.AT_SHOTS || '';

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-coming-')));
const DOC = path.join(ROOT, 'plan.md');
const STORE = path.join(ROOT, '.agent-threads', 'plan-comments.json');
const JOURNAL = path.join(ROOT, '.agent-threads', 'plan-agent.jsonl');
fs.writeFileSync(DOC, ['# Launch plan', '', 'The retry budget is three attempts.', '', 'The fallback covers the offline case.', '',
  'The rollout is staged over a week.'].join('\n'));
// Three threads the user sent a minute ago, each with its number. The third
// was talked about in the terminal before: its reference is printed below,
// before the window's agent is at work again.
const sentAt = Date.now() - 60_000;
const THREADS = [
  ['t-first', 71, 'The retry budget is three attempts.', 'Per request, or per session?'],
  ['t-second', 72, 'The fallback covers the offline case.', 'Do we still need this?'],
  ['t-again', 73, 'The rollout is staged over a week.', 'Why a week?'],
];
fs.mkdirSync(path.dirname(STORE), { recursive: true });
fs.writeFileSync(STORE, JSON.stringify({ version: 1, turn: 1, threads: THREADS.map(([id, ref, snippet, body]) => ({
  id, ref, anchor: { snippet, wholeBlock: true }, anchor_status: 'ok', messages: [{ author: 'user', body, ts: sentAt, turn: 1 }],
})) }));
const journal = (event) => fs.appendFileSync(JOURNAL, `${JSON.stringify({ ts: Date.now(), turn: 1, ...event })}\n`);
const addUserWord = (id, body) => {
  const store = JSON.parse(fs.readFileSync(STORE, 'utf8'));
  store.turn += 1;
  store.threads.find((t) => t.id === id).messages.push({ author: 'user', body, ts: Date.now(), turn: store.turn });
  fs.writeFileSync(STORE, JSON.stringify(store));
};

const app = await launchElectron({ executablePath: ELECTRON_BIN, args: ['--no-sandbox', APP_DIR], timeout: 45_000 });
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.xterm-helper-textarea');
  await page.waitForTimeout(1200);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1500, height: 900 });
  const send = (channel, ...args) => app.evaluate(({ BrowserWindow }, [channel, args]) => BrowserWindow.getAllWindows()[0].webContents.send(channel, ...args), [channel, args]);
  const shot = async (name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
  // The agent at work or not, as main tells the window (chrome-state).
  const agent = (atWork) => send('chrome-state', { cli: 'agent', isWorking: atWork, isAtWork: atWork });
  // What the agent prints, as a shell prints it: the reference alone on its
  // line, then what it says. (`$R` keeps the reference out of the command.)
  const print = (number, words) => page.evaluate(([number, words]) => window.pty.write(`R=anchor; echo; echo "$R:${number}"; echo; echo "${words}"\r`), [number, words]);

  await page.locator('.xterm-helper-textarea').focus();
  await page.waitForTimeout(800);
  // An earlier talk about the third thread, from before the work below: its
  // passage, and the reply that leads to it.
  await print(73, 'A week covers one full release train.');
  await page.waitForTimeout(600);
  journal({ thread: 't-again', via: 'terminal' });
  await page.keyboard.type(`echo ${DOC}`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  await send('open-recent-viewer-url');
  await page.waitForSelector('.vb-shell.vb-md.open .md-viewer-body h1');
  await page.waitForSelector('.primary [data-md-keep-key="thread:t-first"]');
  await page.waitForTimeout(600);

  // A thread's row: folded to its line or open as its card, and the way to
  // the terminal on it.
  const thread = (id) => page.evaluate((id) => {
    const row = document.querySelector(`.primary [data-md-keep-key="thread:${id}"]`);
    if (!row) return null;
    const via = row.querySelector('.md-thread-via');
    return {
      kind: row.classList.contains('md-thread-card') ? 'card' : 'line',
      text: row.textContent,
      via: via ? { tag: via.tagName, text: via.textContent, title: via.title } : null,
    };
  }, id);
  const until = async (id, test, what, ms = 6000) => {
    const end = Date.now() + ms;
    let t = await thread(id);
    while (!t || !test(t)) {
      if (Date.now() > end) assert.fail(`${what}: ${JSON.stringify(t)}`);
      await page.waitForTimeout(80);
      t = await thread(id);
    }
    return t;
  };
  const open = async (id) => {
    if ((await thread(id)).kind === 'card') return;
    await page.evaluate((id) => {
      const row = document.querySelector(`.primary [data-md-keep-key="thread:${id}"]`);
      row.scrollIntoView({ block: 'center' });
      row.click();
    }, id);
    await until(id, (t) => t.kind === 'card', `${id} opens as its card`);
  };
  const press = (id) => page.evaluate((id) => document.querySelector(`.primary [data-md-keep-key="thread:${id}"] .md-thread-via`).click(), id);
  const toasts = () => page.evaluate(() => [...document.querySelectorAll('.md-full-view-toast')].map((t) => t.textContent)
    .concat([...document.body.children].filter((el) => el.style && el.style.position === 'fixed' && /anchor:\d+ is/.test(el.textContent)).map((el) => el.textContent)));
  const marked = () => page.evaluate(() => document.querySelectorAll('#terminal .terminal-thread-ref-shown, .at-terminal-side mark.find.current').length);

  // --- the reply first, what it leads to after ---
  await agent(true);
  await page.waitForTimeout(150);
  journal({ thread: 't-first', via: 'terminal' });
  // Answered while the document is up, the thread stands as its card.
  await until('t-first', (x) => x.kind === 'card' || /coming in the terminal/.test(x.text), 'the thread is answered');
  await open('t-first');
  let t = await until('t-first', (x) => x.via && x.via.text === 'Coming in the terminal', 'the row says the passage is coming');
  // Folded to its line, it says the same.
  await page.evaluate(() => document.querySelector('.primary [data-md-keep-key="thread:t-first"] .md-thread-msg').click());
  await until('t-first', (x) => x.kind === 'line' && /agent\s*coming in the terminal/.test(x.text), 'folded, the thread\'s line says the passage is coming');
  await open('t-first');
  t = await until('t-first', (x) => x.via && x.via.text === 'Coming in the terminal', 'and its card again');
  assert.equal(t.via.tag, 'SPAN', 'and is not a way yet');
  assert.equal(t.via.title, 'anchor:71 is not in the terminal yet');
  await press('t-first');
  await page.waitForTimeout(300);
  assert.equal((await thread('t-first')).kind, 'card', 'a press on it leaves the card open');
  assert.deepEqual(await toasts(), [], 'and says nothing: the row has said it');
  await shot('01-coming');

  // --- another thread sent, and answered, while the first waits ---
  // The store's turn moves on. The first thread's card, opened by hand, folds
  // at that Send, as any card opened to read does; its line still waits.
  addUserWord('t-second', 'And the cost?');
  journal({ thread: 't-second', via: 'terminal', turn: 2 });
  await until('t-second', (x) => /coming in the terminal/i.test(x.text), 'the second thread waits too');
  await until('t-first', (x) => x.kind === 'line' && /agent\s*coming in the terminal/.test(x.text),
    'the first, folded at the Send, still waits, whatever was sent meanwhile');
  await open('t-first');
  t = await thread('t-first');
  assert.equal(t.via.text, 'Coming in the terminal', 'and its card says so');
  // The second thread's reference is printed first: its row alone has its way.
  await print(72, 'Yes: it is the only offline path.');
  await open('t-second');
  t = await until('t-second', (x) => x.via && x.via.tag === 'BUTTON' && x.via.text === 'In the terminal', 'the second thread\'s row is the way to its passage');
  assert.equal((await thread('t-first')).via.text, 'Coming in the terminal', 'the first waits for its own reference, not another thread\'s');
  await print(71, 'Per session. The two read differently.');
  t = await until('t-first', (x) => x.via && x.via.tag === 'BUTTON' && x.via.text === 'In the terminal', 'printed, the first thread\'s row is the way there');
  assert.equal(t.via.title, 'Show anchor:71 in the terminal');
  await press('t-first');
  {
    const end = Date.now() + 5000;
    while (!(await marked()) && Date.now() < end) await page.waitForTimeout(100);
  }
  assert.ok(await marked(), 'and a press marks the reference in the terminal');
  assert.deepEqual(await toasts(), []);
  await shot('02-there');

  // --- a thread talked about before: its old passage is not the new one ---
  // The reference of the third thread is in the terminal from the earlier
  // talk. The user sends a word on it, and the reply waits for a reference
  // printed since.
  addUserWord('t-again', 'And if a train slips?');
  await page.waitForTimeout(100);
  journal({ thread: 't-again', via: 'terminal', turn: 3 });
  await open('t-again');
  const ways = (id) => page.evaluate((id) => [...document.querySelectorAll(`.primary [data-md-keep-key="thread:${id}"] .md-thread-via`)]
    .map((via) => `${via.tagName} ${via.textContent}`), id);
  const untilWays = async (id, want, what) => {
    const end = Date.now() + 6000;
    let got = await ways(id);
    while (got.join('|') !== want.join('|')) {
      if (Date.now() > end) assert.fail(`${what}: ${JSON.stringify(got)}`);
      await page.waitForTimeout(80);
      got = await ways(id);
    }
  };
  await untilWays('t-again', ['BUTTON In the terminal', 'SPAN Coming in the terminal'],
    'the earlier reply has its passage, and the new one waits for a reference printed since the user\'s word');
  await print(73, 'Then the week starts over from the slip.');
  await untilWays('t-again', ['BUTTON In the terminal', 'BUTTON In the terminal'], 'its own passage, printed, is the way');

  // --- the agent stops without printing ---
  addUserWord('t-second', 'One more thing.');
  await page.waitForTimeout(100);
  journal({ thread: 't-second', via: 'terminal', turn: 4 });
  await untilWays('t-second', ['BUTTON In the terminal', 'SPAN Coming in the terminal'], 'the second thread\'s new reply waits');
  await agent(false);
  await untilWays('t-second', ['BUTTON In the terminal', 'BUTTON In the terminal'], 'once the agent stops, nothing is coming');
  // At work again on something else: what it did not print is not waited for.
  await agent(true);
  await page.waitForTimeout(600);
  assert.deepEqual(await ways('t-second'), ['BUTTON In the terminal', 'BUTTON In the terminal'], 'a reply from before the work under way is not waited for again');
  await shot('03-stopped');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('ALL PASS');
} finally {
  await app.close();
  fs.rmSync(ROOT, { recursive: true, force: true });
}
