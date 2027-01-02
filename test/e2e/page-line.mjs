// The line that names the page in the prompt of a session started on one, over the ways a
// CLI starts (fillPageLine in main.js): it is there once the CLI has a prompt, not sent,
// with the cursor under it. A question the CLI starts with does not get it, nor does the
// shell, which sets a title too as it runs the line. A CLI that left to update has it when
// it is started again, and one the user typed into goes without. No Chrome is needed: the
// window starts on the page as one that the panel asked for, with no panel to go to.
//
// Run: npm run build && node test/e2e/page-line.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { launchElectron, followMainLog, CHECKOUT_DIR } from './electron.mjs';

const require = createRequire(import.meta.url);
const sessionsLog = require(path.join(CHECKOUT_DIR, 'src', 'sessions-log.js'));
const URL_12 = 'https://example.com/acme/parser/pull/12';
const TITLE = "Fix the parser's `end` by $(touch owned) · Pull Request #12";
const LINE = `Web page ${URL_12} "${TITLE}":`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, check, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(50);
  }
}

// A window started on the page. titles: its shell names each command it runs. early: it has a
// title just before too, while it still takes pastes, as one on Windows can for AgentTerm's own
// first command. slow: it takes a while to start and has a title before, as ConPTY gives it,
// and one with its prompt, as Ubuntu's does. One starts at a time: each builds dist/, where
// Windows replaces no file that another has open.
let started = Promise.resolve();
function start(...args) {
  const mine = started.then(() => startWindow(...args));
  started = mine.catch(() => {});
  return mine;
}
async function startWindow(cli, { titles = false, early = false, slow = false, first = null, url = URL_12 } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'at-line-')));
  const dir = (name) => { const made = path.join(tmp, name); fs.mkdirSync(made); return made; };
  const [home, bin, work, userData] = ['home', 'bin', 'work', 'app'].map(dir);
  const starting = slow ? `sleep 1; printf '\\033]0;C:\\\\WINDOWS\\\\wsl.exe\\007'; sleep 1\n` : '';
  const zsh = starting + (titles ? `preexec() { printf '\\033]0;%s\\007' "$1"; }\n` : '') + (early ? `zle-line-finish() { printf '\\033]0;echo $$\\007'; }; zle -N zle-line-finish\n` : '')
    + (slow ? `zle-line-init() { printf '\\033]0;me@host: work\\007'; }; zle -N zle-line-init` : '');
  const bash = starting + (titles ? `trap 'printf "${early ? '\\033[?2004h\\033]0;early\\007\\033[?2004l' : ''}\\033]0;%s\\007" "$BASH_COMMAND"' DEBUG\n` : '')
    + (slow ? `PS1='\\[\\e]0;me@host: work\\a\\]$ '` : '');
  for (const [rc, more] of [['.zshrc', zsh], ['.bashrc', bash]]) fs.writeFileSync(path.join(home, rc), `export PATH='${bin}':"$PATH"\n${more}\n`);
  for (const name of ['claude', 'codex']) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n[ -e '${tmp}/${name}.quits' ] && rm '${tmp}/${name}.quits' && echo 'Cannot start' && exit 1\nexec python3 '${path.join(CHECKOUT_DIR, 'test/fixtures/page-cli.py')}' ${name} '${tmp}' "$@"\n`, { mode: 0o755 });
  }
  if (first) fs.writeFileSync(path.join(tmp, `${cli}.${first}`), '');
  const app = await launchElectron({
    executablePath: require('electron'),
    args: ['--no-sandbox', `--user-data-dir=${userData}`, CHECKOUT_DIR],
    env: {
      ...process.env, HOME: home, ZDOTDIR: home, AGENT_TERM_START_CWD: work, AGENT_TERM_CHROME_PANEL: '0',
      AGENT_TERM_START_PAGE: JSON.stringify({ cli, url, title: TITLE }),
    },
    timeout: 45_000,
  });
  const log = await followMainLog(app);
  const page = await app.firstWindow();
  await page.waitForSelector('.xterm-helper-textarea', { state: 'attached', timeout: 30_000 });
  const screen = () => page.evaluate(() => [...document.querySelectorAll('.xterm-rows > div')].map((row) => row.textContent.trimEnd()).join('\n'));
  const win = {
    page, log, screen,
    type: (keys) => page.evaluate((data) => window.pty.write(data), keys),
    args: () => { try { return fs.readFileSync(path.join(tmp, `${cli}.args`), 'utf8').split('\n').slice(0, -1); } catch { return null; } },
    again: () => fs.rmSync(path.join(tmp, `${cli}.args`)),
    heard: () => { try { return fs.readFileSync(path.join(tmp, `${cli}.heard`), 'utf8').split('\n').slice(0, -1).map((one) => JSON.parse(one)); } catch { return []; } },
    sessions: () => sessionsLog.listSessions(userData),
    ready: () => until(`${cli} has a prompt`, async () => (await screen()).includes(`${cli} is here`)),
    filled: (ms) => until('the line is in the prompt', async () => (await screen()).replace(/\s+/g, '').includes(LINE.replace(/\s+/g, '')), ms),
    close: async () => { await app.close().catch(() => {}); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); },
  };
  return win;
}
// The user writes under it, and the CLI has both in one prompt.
async function goOn(win, words = 'review this', line = `${LINE}\n`) {
  assert.deepEqual(win.heard(), [], 'nothing is sent before the user does');
  assert.deepEqual(win.sessions().map(({ prompt }) => prompt), [], 'nor on record');
  await win.type(words);
  await sleep(200);
  await win.type('\r');
  assert.deepEqual(await until('the prompt', () => win.heard().length && win.heard()), [`${line}${words}`]);
  await until('the session has the user\'s words for its name', () => win.sessions().some(({ prompt }) => prompt === words))
    .catch((error) => { throw new Error(`${error.message}: ${JSON.stringify(win.sessions().map(({ prompt }) => prompt))}`); });
}

const cases = {
  async 'each CLI has it in its prompt, and the user\'s words go under it'(run) {
    await Promise.all(['claude', 'codex'].map((cli) => run(cli, {}, async (win) => {
      await win.filled();
      assert.deepEqual(win.args(), cli === 'codex' ? ['--no-alt-screen'] : [], 'the CLI starts on nothing');
      await sleep(1200); // nor a second time, at a later title
      assert.equal((await win.screen()).split('Web page').length, 2);
      await goOn(win);
    })));
  },
  async 'a shell that names what it runs does not get it, nor a question the CLI starts with'(run) {
    await Promise.all(['claude', 'codex'].map((cli) => run(cli, { titles: true, early: true, first: 'asks' }, async (win) => {
      await until('the question', async () => (await win.screen()).includes('Trust this folder?'));
      await sleep(1800);
      assert.ok(!(await win.screen()).includes('Web page'), await win.screen());
      await win.type('\r');
      await win.filled();
      assert.ok(!(await win.screen()).includes('200~'), await win.screen());
      await goOn(win);
    })));
  },
  async 'a CLI that left to update has it when it is started again'(run) {
    await Promise.all([false, true].map((titles) => run('codex', { titles, first: 'updates' }, async (win) => {
      await until('the offer', async () => (await win.screen()).includes('Update available'));
      await sleep(1500);
      win.again();
      await win.type('1');
      await until('the window is a shell again', () => /the window is a shell again/.test(win.log.text), 30_000);
      await sleep(800);
      assert.ok(!(await win.screen()).includes('Web page'), 'the shell does not get it');
      await win.type('codex');
      await win.type('\r');
      await until('it is started again', win.args);
      await win.filled();
      await goOn(win);
    })));
  },
  async 'nor does a shell get it that is still starting'(run) {
    await run('codex', { slow: true, titles: true, early: true, first: 'updates' }, async (win) => {
      await until('the offer', async () => (await win.screen()).includes('Update available'));
      await sleep(3000); // the early title has made it a session, which ends once it was seen to run
      win.again();
      await win.type('1');
      await until('a new shell', () => /fresh shell/.test(win.log.text));
      await win.type('codex'); // before it has its prompt
      await win.type('\r');
      await until('it is started again', win.args);
      assert.ok(!/the page's line/.test(win.log.text), win.log.text);
      await win.filled();
      await goOn(win);
    });
  },
  async 'a CLI that quits at once leaves a shell, and has it when it is started again'(run) {
    await Promise.all([{ slow: true }, { titles: true }].flatMap((shell) => ['later', 'at once'].map((again) => run('codex', { ...shell, first: 'quits' }, async (win) => {
      await until('it has quit', async () => (await win.screen()).includes('Cannot start'));
      await sleep(500);
      if (again === 'later') await until('the window is a shell again', () => /the window is a shell again/.test(win.log.text), 30_000);
      await win.type('codex');
      await win.type('\r');
      await until('it is started again', win.args);
      await win.filled();
      await goOn(win);
    }).catch((error) => { throw new Error(`${again}, ${error.message}`); }))));
  },
  async 'a question answered with a number leaves nothing of it in the name'(run) {
    await run('codex', { first: 'asks' }, async (win) => {
      await until('the question', async () => (await win.screen()).includes('Trust this folder?'));
      await win.type('2');
      await win.filled();
      await goOn(win);
    });
  },
  async 'nor in the name of a session started on no page'(run) {
    await Promise.all(['claude', 'codex'].map((cli) => run(cli, { first: 'asks', url: null }, async (win) => {
      await until('the question', async () => (await win.screen()).includes('Trust this folder?'));
      await win.type('2');
      await win.ready();
      await sleep(cli === 'codex' ? 2200 : 1200);
      await goOn(win, 'review this', '');
    })));
  },
  async 'what is typed before the title is in the prompt and stays in the name'(run) {
    await run('codex', { url: null }, async (win) => {
      await win.ready();
      await win.type('review');
      await sleep(2500); // past the title, a second after the prompt
      await win.type(' this');
      await sleep(200);
      await win.type('\r');
      assert.deepEqual(await until('the prompt', () => win.heard().length && win.heard()), ['review this']);
      await until('the session has all of it for its name', () => win.sessions().some(({ prompt }) => prompt === 'review this'));
    });
  },
  async 'one that the user typed into goes without, and so does the next'(run) {
    await run('codex', {}, async (win) => {
      await win.ready();
      await win.type('my own words');
      await until('it is left out', () => /line is left out/.test(win.log.text));
      await sleep(500);
      await win.type('\r');
      assert.deepEqual(await until('the prompt', () => win.heard().length && win.heard()), ['my own words']);
      win.again();
      await win.type('/exit');
      await win.type('\r');
      await win.page.waitForSelector('.at-picker-input');
      await until('a new shell', () => /fresh shell/.test(win.log.text));
      await sleep(1000);
      await win.page.keyboard.press('Escape');
      await sleep(300);
      await win.type('codex');
      await win.type('\r');
      await until('it is started again', win.args);
      await sleep(2500);
      assert.ok(!(await win.screen()).includes('Web page'), await win.screen());
    });
  },
};

let failed = 0;
await Promise.all(Object.entries(cases).map(async ([name, check]) => {
  const open = [];
  try {
    await check(async (cli, options, use) => {
      const win = await start(cli, options);
      open.push(win);
      try { await use(win); } catch (error) {
        throw new Error(`${cli} ${JSON.stringify(options)}: ${error.message}\n${await win.screen().catch(() => '')}\n${win.log.text.split('\n').filter((line) => /\[(launch|cli)\]/.test(line)).join('\n')}`);
      }
    });
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n${error.stack}`);
  } finally {
    for (const win of open) await win.close();
  }
}));
process.exit(failed ? 1 : 0);
