// End-to-end tests for a window's identity title — the name the picker shows
// for the conversation. The original case is a window attached to a
// conversation started outside agent-term: the user starts the CLI here,
// resumes it in the CLI's own dialog, and only then types a prompt. By then
// the CLI has already re-emitted the conversation's topic title, before the
// first prompt, so the boot vocabulary would have swallowed it. The rest
// cover the CLIs whose default OSC title is not a conversation name at all.
// Each fake CLI is a shell function named for the CLI it stands in for,
// playing that CLI's real OSC title sequence back against typed lines.
//
//   1. claude attach: banner, /resume, topic title, pick, prompt, spinner
//      re-emission → exactly one title event, logged after the prompt, and
//      the fold takes it as the identity title; the re-emission is not
//      logged twice
//   2. claude fresh start: banner, prompt, topic title
//      → the banner is never logged; the topic is the identity title
//   3. cursor fresh start: the "Cursor Agent" banner, prompt, topic title
//      → the banner reads as a brand label and is never logged
//   4. codex picker start-new: the launch is `codex --no-alt-screen` and
//      nothing more (no -c, which would leave the shared daemon), and codex
//      emits its default title: the project, then "<thread> | <project>"
//      → the project label is never logged, the named thread is
//      → the macOS window/Dock title stays "codex" until the thread is named
//      → spinner frames in front of the name do not log churn
//   5. codex picker resume: the resume launch is the same line, and saved
//      project/UUID spinner labels from older builds are skipped in favor of
//      the named thread in both the picker and its "Filter for" hint
//   6. codex typed by hand: the project label and its spinner frames never
//      become a conversation title
//   7. codex after a shell command: the launcher strip stays up, a
//      Shift-click on its codex chip types the line, an option is typed
//      with its value pasted, Enter runs it
//      → the launch line reached codex, and the named thread is the title
//   8. mention completion: one Enter picks the @ query, the next submits
//      the target URL → only the submitted target names the session
//   9. a rendered composer recovers only the picked prompt references,
//      which feed the preview and deep search through the same saved text
//  10. a new Codex window resumes inside the CLI, then the user inserts a
//      prefix: the identity must match the submitted line, not typing order
//  11. a real clipboard-image paste crosses renderer/main IPC as structured
//      attachment metadata, while adjacent prose alone names the session
//  12. a paste at the armed resume intercept is the user's own line: the Enter
//      after it submits the paste, with no /resume run on from it
//
// Run: npm run test:e2e

import { launchElectron } from './electron.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import url from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const sessionsLog = require(path.join(APP_DIR, 'src', 'sessions-log.js'));
const ELECTRON_BIN = process.platform === 'darwin'
  ? path.join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  : path.join(APP_DIR, 'node_modules/electron/dist/electron');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let passed = 0; const failures = [];
const check = (name, cond, extra = '') => { if (cond) { passed++; console.log(`  ✓ ${name}`); } else { failures.push(name); console.log(`  ✗ ${name} ${extra}`); } };

const osc = (title) => `printf '\\033]0;%s\\007' '${title}'`;
const PROMPT = 'please add retry logic to the uploader';

// Launch the app on a fresh userData dir, define the fake CLI, start it, play
// the typed lines with a pause after each, and return the log events of the
// session the window recorded. How it starts decides which launch path is
// under test: `seed` pre-writes a past session and picks it (picker-pick,
// with the resume intercept armed), `pickerLaunch` sends picker-start-new,
// `stripLaunch` runs a shell command first and Shift-clicks the launcher
// strip's chip, so the line is typed and the Enter that runs it is the
// user's, and the default types the bare command the way the user would in
// the shell. Only the picker and strip paths go through the launch-command
// rewrite, so the codex scenarios below can tell "we supplied the setting"
// from "we didn't". `args` adds Electron switches to the launch.
async function runScenario(name, fakeBody, lines, { cli = 'claude', pickerLaunch = false, stripLaunch = false, seed = [], args = [] } = {}) {
  const UD = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-attach-e2e-')));
  for (const event of seed) sessionsLog.appendEvent(UD, event);
  // An empty Codex home: a Codex name the app captures or resumes is looked
  // up in Codex's thread store (src/cli-conversation.js), and this machine's
  // own store may hold a thread with the same name, which would resume it by
  // id instead of through the dialog under test.
  const codexHome = path.join(UD, 'codex-home');
  fs.mkdirSync(codexHome);
  const app = await launchElectron({ executablePath: ELECTRON_BIN, args: ['--no-sandbox', ...args, `--user-data-dir=${UD}`, APP_DIR],
    env: { ...process.env, CODEX_HOME: codexHome }, timeout: 45_000 });
  const page = await app.firstWindow();
  await page.waitForSelector('.xterm-helper-textarea', { timeout: 30_000 });
  await sleep(1500);
  if (await page.evaluate(() => !!document.querySelector('.at-picker-overlay'))) {
    await page.keyboard.press('Escape');
    await sleep(200);
  }
  await page.evaluate(() => document.querySelector('.xterm-helper-textarea').focus());
  // `claude() {` does not match the CLI pattern (no space after the name), so
  // defining the function is an ordinary shell command; running it is not.
  await page.keyboard.type(`${cli}() { ${fakeBody} }`);
  await page.keyboard.press('Enter');
  await sleep(400);
  let pickerTitle = null;
  if (seed.length) {
    await page.evaluate(() => window.pty.reopenPicker());
    const row = page.locator(`.at-picker-row[data-id="${seed[0].id}"]`);
    await row.waitFor();
    pickerTitle = await row.locator('.at-picker-title-line').allTextContents();
    await row.click();
    await page.waitForSelector('.at-resume-hint');
  } else if (pickerLaunch) {
    await page.evaluate((command) => window.pty.pickerStartNew(command), cli);
  } else if (stripLaunch) {
    // The Escape above left the launcher strip up; a shell command keeps it.
    await page.keyboard.type('cd .');
    await page.keyboard.press('Enter');
    await sleep(300);
    await page.waitForSelector('.at-launcher', { timeout: 5_000 });
    await page.click(`.at-launcher-chip[data-cli="${cli}"]`, { modifiers: ['Shift'] });   // typed, left at the prompt
    await page.waitForSelector('.at-resume-hint.launch', { timeout: 5_000 });
    await page.waitForFunction(() => !document.querySelector('.at-launcher'), null, { timeout: 5_000 });
    await sleep(300);
    await page.keyboard.type('--model ');
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.setData('text/plain', 'fake');
      document.querySelector('.xterm-helper-textarea')
        .dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.querySelector('.at-resume-hint'), null, { timeout: 5_000 });
  } else {
    await page.keyboard.type(cli);
    await page.keyboard.press('Enter');
  }
  await sleep(1000);
  const nativeWindow = await app.browserWindow(page);
  const windowTitles = [await nativeWindow.evaluate(win => win.getTitle())];
  for (const line of lines) {
    if (typeof line === 'function') await line(page, app);
    else await page.keyboard.type(line);
    await page.keyboard.press('Enter');
    await sleep(700);
    windowTitles.push(await nativeWindow.evaluate(win => win.getTitle()));
  }
  await sleep(1500);
  const resumeHintText = await page.locator('.at-resume-hint-tail').allTextContents();
  await app.close();
  const events = sessionsLog.readLog(UD);
  const ids = [...new Set(events.filter(e => e.e === 'started').map(e => e.id))];
  console.log(`${name}: session ids ${JSON.stringify(ids)}`);
  const id = ids[0];
  return {
    windowTitles,
    pickerTitle,
    resumeHintText,
    events: events.filter(e => e.id === id),
    session: sessionsLog.listSessions(UD).find(s => s.id === id),
  };
}

console.log('1 — attach: topic re-emitted before the first prompt');
{
  const fake = [
    osc('Claude Code'), 'read -r a',            // banner; user types /resume
    osc('Fix window titles'), 'read -r b',      // resume replay; user filters + picks
    'read -r c',                                // first prompt
    osc('* Fix window titles'), 'read -r d',    // spinner re-emission of the topic
  ].join('; ') + ';';
  const { events, session } = await runScenario('attach', fake, ['/resume', 'fix', PROMPT]);
  const promptIdx = events.findIndex(e => e.e === 'prompt');
  const titleIdxs = events.map((e, i) => e.e === 'title' ? i : -1).filter(i => i >= 0);
  check('session recorded with the typed prompt', session && session.prompt === PROMPT, JSON.stringify(session));
  check('exactly one title event', titleIdxs.length === 1, JSON.stringify(events.filter(e => e.e === 'title')));
  check('the title event follows the prompt', titleIdxs.length === 1 && titleIdxs[0] > promptIdx);
  check('identity title is the topic', session && session.title === 'Fix window titles', session && session.title);
  check('lastTitle agrees', session && session.lastTitle === 'Fix window titles', session && session.lastTitle);
}

console.log('2 — fresh start: banner, prompt, then the topic');
{
  const fake = [
    osc('Claude Code'), 'read -r a',            // banner; user types the prompt
    osc('Fix window titles'), 'read -r b',      // the CLI names the conversation
  ].join('; ') + ';';
  const { events, session, windowTitles } = await runScenario('fresh', fake, [PROMPT]);
  const promptIdx = events.findIndex(e => e.e === 'prompt');
  const titles = events.filter(e => e.e === 'title');
  check('session recorded with the typed prompt', session && session.prompt === PROMPT, JSON.stringify(session));
  check('banner never logged', !titles.some(e => /claude code/i.test(e.title)), JSON.stringify(titles));
  check('no title before the prompt', !events.slice(0, promptIdx).some(e => e.e === 'title'));
  check('identity title is the topic', session && session.title === 'Fix window titles', session && session.title);
  if (process.platform === 'darwin') {
    check('Claude window title still follows the topic', windowTitles[1] === 'claude · Fix window titles', JSON.stringify(windowTitles));
  }
}

console.log('3 — Cursor fresh start: startup banner, prompt, then the topic');
{
  const fake = [osc('Cursor Agent'), 'read -r a', osc('Root Cause Triage'), 'read -r b'].join('; ') + ';';
  const { events, session } = await runScenario('cursor-fresh', fake, [PROMPT], { cli: 'agent' });
  check('Cursor records its topic as identity', session && session.title === 'Root Cause Triage', session && session.title);
  check('Cursor banner never logged', !events.some(e => e.e === 'title' && /cursor agent/i.test(e.title)),
    JSON.stringify(events.filter(e => e.e === 'title')));
}

// Codex 0.167's default title once the thread is named: "<thread> | <project>",
// with a braille spinner in front while a turn runs.
const CODEX_TOPIC = 'Investigate WSL launch failures | agent-term-debug';
// Make the fake emit a topic only if the launch path is AgentTerm's line:
// `codex --no-alt-screen`, whatever the user added after it, and never a -c or
// --no-daemon, which run Codex outside the shared daemon. This tests wiring
// through main, not just the helper.
const codexLaunchedByUs = (body) =>
  `case " $* " in *" -c "*|*" --no-daemon "*) ${osc('agent-term-debug')}; read -r missing; return;; esac; `
  + `if [ "$1" != '--no-alt-screen' ]; then ${osc('agent-term-debug')}; read -r missing; return; fi; ${body}`;

console.log('4 — Codex picker launch: project label, prompt, then named thread');
{
  const fake = codexLaunchedByUs([
    osc('agent-term-debug'), 'read -r a',
    osc('⠸ agent-term-debug'),
    osc('⠼ agent-term-debug'), 'read -r b',
    osc(CODEX_TOPIC), osc('⠋ ' + CODEX_TOPIC), osc('⠙ ' + CODEX_TOPIC), 'read -r c',
  ].join('; ') + ';');
  const { events, session, windowTitles } = await runScenario('codex-fresh', fake, [PROMPT, 'continue'], { cli: 'codex', pickerLaunch: true });
  check('Codex picker launch records the named thread from its default title', session && session.title === CODEX_TOPIC, session && session.title);
  check('Codex project label never logged', events.filter(e => e.e === 'title').every(e => e.title === CODEX_TOPIC),
    JSON.stringify(events.filter(e => e.e === 'title')));
  check('Codex spinner frames do not add title events', events.filter(e => e.e === 'title').length === 1);
  if (process.platform === 'darwin') {
    check('Codex window/Dock title hides the UUID before and after the first prompt',
      windowTitles[0] === 'codex' && windowTitles[1] === 'codex', JSON.stringify(windowTitles));
    check('Codex window/Dock title shows the named thread when it arrives',
      windowTitles[2] === 'codex · Investigate WSL launch failures', JSON.stringify(windowTitles));
  }
}

console.log('5 — Codex resume repairs saved spinner UUIDs in the picker and filter hint');
{
  const resumedTopic = 'Resumed WSL launch investigation | agent-term-debug';
  const fake = codexLaunchedByUs([
    osc('codex'), 'read -r a', // intercepted Enter supplies /resume
    osc(resumedTopic), 'read -r b',
  ].join('; ') + ';');
  const { session, pickerTitle, resumeHintText } = await runScenario('codex-resume', fake, [''], {
    cli: 'codex',
    seed: [
      { e: 'started', id: 152, hue: 48 },
      { e: 'cli', id: 152, cli: 'codex' },
      { e: 'prompt', id: 152, prompt: PROMPT },
      { e: 'title', id: 152, title: 'agent-term-debug' },
      { e: 'title', id: 152, title: 'codex | 01a0bacf-9f1a-7c22-926f-1a2db761b353 ⠸' },
      { e: 'title', id: 152, title: 'codex | Investigate WSL launch failures ⠼' },
    ],
  });
  check('Codex resume records the resumed thread from its default title', session && session.lastTitle === resumedTopic, session && session.lastTitle);
  check('Codex saved identity skips the spinner UUID', session && session.title === 'codex | Investigate WSL launch failures ⠼', session && session.title);
  check('Codex picker shows the saved conversation name',
    JSON.stringify(pickerTitle) === JSON.stringify(['Investigate WSL launch failures']), JSON.stringify(pickerTitle));
  check('Codex filter hint shows the picked conversation name without its spinner',
    JSON.stringify(resumeHintText) === JSON.stringify(['Investigate WSL launch failures']), JSON.stringify(resumeHintText));
  check('resuming preserves the first prompt', session && session.prompt === PROMPT, session && session.prompt);
}

console.log('6 — Codex manually launched with default title never claims a project as the topic');
{
  const fake = [osc('agent-term-debug'), 'read -r a', osc('⠙ agent-term-debug'), 'read -r b'].join('; ') + ';';
  const { events, session, windowTitles } = await runScenario('codex-default', fake, [PROMPT], { cli: 'codex' });
  check('manual Codex still captures prompts', session && session.prompt === PROMPT, session && session.prompt);
  check('default project title is not recorded', session && session.title === null && !events.some(e => e.e === 'title'),
    JSON.stringify(events.filter(e => e.e === 'title')));
  if (process.platform === 'darwin') {
    check('Codex window/Dock title hides default project labels and their spinners',
      windowTitles.every(title => title === 'codex'), JSON.stringify(windowTitles));
  }
}

console.log('7 — Codex after a shell command: the launcher strip types the line, an option value is pasted');
{
  const fake = codexLaunchedByUs([
    osc('agent-term-debug'), 'read -r a',
    osc(CODEX_TOPIC), 'read -r b',
  ].join('; ') + ';');
  const { events, session } = await runScenario('codex-strip', fake, [PROMPT], { cli: 'codex', stripLaunch: true });
  check('the strip\'s line reaches codex past a pasted option, and the named thread is the title',
    session && session.title === CODEX_TOPIC, session && session.title);
  check('the session records codex and the typed prompt',
    session && session.cli === 'codex' && session.prompt === PROMPT, JSON.stringify(session));
  check('Codex unnamed ID never logged', events.filter(e => e.e === 'title').every(e => e.title === CODEX_TOPIC),
    JSON.stringify(events.filter(e => e.e === 'title')));
}

console.log('8 — mention-picker Enter followed by the actual prompt submission');
{
  const target = 'https://review.example/c/team/repo/+/10427036/2';
  const fake = [
    osc('Cursor Agent'), 'read -r query',
    "printf '@ai/review.md '", 'read -r submitted',
    osc('Review the proposed change'), 'read -r next',
  ].join('; ') + ';';
  const { events, session } = await runScenario('mention-completion', fake, ['@pr-rev', target], { cli: 'agent' });
  const prompts = events.filter(e => e.e === 'prompt');
  check('completion selection is never logged as a prompt', prompts.length === 1 && prompts[0].prompt === target,
    JSON.stringify(prompts));
  check('the first real submission names the session', session && session.prompt === target, JSON.stringify(session));
  check('the conversation title follows the real submission', session && session.title === 'Review the proposed change',
    session && session.title);
}

console.log('9 — only selected prompt references reach preview and deep search');
{
  const target = 'https://review.example/c/team/repo/+/10427036/2';
  const fixture = path.join(APP_DIR, 'test/fixtures/prompt-completion-cli.py');
  const fake = `python3 '${fixture.replace(/'/g, "'\\''")}';`;
  // Capture samples the rendered composer at the selecting and submitting
  // Enter, and a person presses either one only after seeing the line it
  // acts on. Typing and pressing Enter in the same few milliseconds outruns
  // the echo: the sample shows `→ @`, so the query is rightly dropped. Wait
  // for the row instead. Reading rows needs xterm's DOM renderer, which
  // macOS always uses; denying the GPU makes Windows fall back to it.
  const typeUntilShown = (typed, shown) => async page => {
    await page.keyboard.type(typed);
    await page.waitForFunction(text => [...document.querySelectorAll('.xterm-rows > div')]
      .some(row => (row.textContent || '').replace(/\u00a0/g, ' ').trim() === '→ ' + text), shown, { timeout: 5_000 });
  };
  const expected = ['@ai/gerrit/pr-review.md ' + target, '@docs/guide.md more detail'];
  const { events, session } = await runScenario('rendered-completion', fake, [
    typeUntilShown('@pr-rev', '@pr-rev'), typeUntilShown(target, expected[0]),
    typeUntilShown('@guide', '@guide'), typeUntilShown('more detail', expected[1]),
  ], { cli: 'agent', args: ['--disable-gpu'] });
  const prompts = events.filter(e => e.e === 'prompt');
  check('only the two actual submissions are captured, with selected paths',
    JSON.stringify(prompts.map(p => p.prompt)) === JSON.stringify(expected), JSON.stringify(prompts));
  check('the session is named by what follows the selected path', session && session.prompt === target, JSON.stringify(session));
  const { extractPathsAndUrls } = require(path.join(APP_DIR, 'src/icon-render'));
  const refs = extractPathsAndUrls(session?.identityPrompts[0].prompt).refs;
  check('the preview reference source includes the selected file',
    refs.some(ref => ref.full === '@ai/gerrit/pr-review.md'), JSON.stringify(refs));
  const deep = sessionsLog.searchHiddenPromptMatchesForSession(session, prompts, 'guide.md');
  check('deep search finds the selected filename in the follow-up prompt',
    deep && deep.matches.length === 1 && deep.matches[0].text === expected[1], JSON.stringify(deep));
  for (const excluded of ['never-picked.md', 'output-only.md']) {
    check(excluded + ' never enters saved prompts or deep search',
      !prompts.some(p => p.prompt.includes(excluded)) &&
      !sessionsLog.searchHiddenPromptMatchesForSession(session, prompts, excluded));
  }
}

console.log('10 — Codex start-new, resume inside, then insert a prefix before submitting');
{
  const fixture = path.join(APP_DIR, 'test/fixtures/prompt-edit-cli.py');
  const submittedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-prompt-edit-e2e-'));
  const submittedFile = path.join(submittedDir, 'submitted.json');
  const quote = value => `'${value.replace(/'/g, "'\\''")}'`;
  const fake = codexLaunchedByUs(`python3 ${quote(fixture)} ${quote(submittedFile)};`);
  const expected = 'commit and push using github data api';
  try {
    const { events, session } = await runScenario('codex-resume-edit', fake, [
      '/resume', 'Fix xterm npm vulnerability',
      async page => {
        await page.keyboard.type('push using github data api');
        await page.keyboard.press('Control+a');
        await page.keyboard.type('commit and ');
      },
      'check the result',
    ], { cli: 'codex', pickerLaunch: true });
    const submitted = JSON.parse(fs.readFileSync(submittedFile, 'utf8'));
    check('the CLI actually received the edited prompt', submitted[0] === expected, JSON.stringify(submitted));
    check('saved prompts agree with what the CLI received, in order',
      JSON.stringify(events.filter(e => e.e === 'prompt').map(e => e.prompt)) === JSON.stringify(submitted),
      JSON.stringify(events));
    check('the session identity starts with the inserted prefix', session?.prompt === expected, session?.prompt);
    check('the resumed topic remains the identity title', session?.title === 'Fix xterm npm vulnerability | agent-term-debug', session?.title);
  } finally {
    fs.rmSync(submittedDir, { recursive: true, force: true });
  }
}

console.log('11 — clipboard image path is attachment metadata, not identity text');
{
  const fake = [osc('Cursor Agent'), 'read -r submitted', osc('Review screenshot layout'), 'read -r next'].join('; ') + ';';
  const instruction = 'Review screenshot layout';
  let savedImagePath = null;
  const { events, session } = await runScenario('clipboard-image', fake, [
    async (page, electronApp) => {
      await electronApp.evaluate(({ clipboard, nativeImage }) => {
        // A raw 1x1 BGRA pixel avoids image-decoder differences in headless
        // Electron. Writing only the image exercises save-clipboard-image
        // instead of the ordinary text-paste path.
        const image = nativeImage.createFromBitmap(Buffer.from([0, 0, 255, 255]), {
          width: 1, height: 1, scaleFactor: 1,
        });
        clipboard.clear();
        clipboard.writeImage(image);
      });
      // The E2E Electron binary reports Linux, where AgentTerm deliberately
      // owns neither Windows Ctrl+V nor macOS Cmd+V. Cross the same production
      // renderer/main IPC boundary explicitly, then send the returned path
      // through the same pty-input channel terminal.paste() uses on Windows.
      savedImagePath = await page.evaluate(async () => {
        const imagePath = await window.pty.saveClipboardImage();
        if (imagePath) window.pty.write(imagePath);
        return imagePath;
      });
      await page.keyboard.type(instruction);
    },
  ], { cli: 'agent' });
  const prompts = events.filter(e => e.e === 'prompt');
  const first = prompts[0];
  check('clipboard image is saved through renderer/main IPC',
    typeof savedImagePath === 'string' && /clipboard-\d+\.png$/.test(savedImagePath),
    JSON.stringify(savedImagePath));
  check('clipboard image leaves only adjacent prose in the identity',
    session && session.prompt === instruction, JSON.stringify(session));
  check('prompt event carries one generated image attachment',
    first && first.prompt === instruction && first.attachments?.length === 1 &&
      first.attachments[0].kind === 'image' && /clipboard-\d+\.png$/.test(first.attachments[0].path),
    JSON.stringify(first));
}

console.log('12 — a paste at the armed resume intercept cancels it');
{
  const received = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-attach-paste-'))), 'line');
  const pasted = 'use the second uploader';
  // Bracketed paste on, as any real CLI has it: without it xterm sends raw text,
  // which was never mistaken for terminal protocol.
  const fake = [
    `printf '\\033[?2004h'`, osc('Claude Code'), 'read -r a', `printf '%s' "$a" > "${received}"`, 'read -r b',
  ].join('; ') + ';';
  await runScenario('paste-at-intercept', fake, [
    (page) => page.evaluate((text) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      document.querySelector('.xterm-helper-textarea')
        .dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, pasted),
  ], {
    seed: [
      { e: 'started', id: 171, hue: 48 },
      { e: 'cli', id: 171, cli: 'claude' },
      { e: 'prompt', id: 171, prompt: PROMPT },
    ],
  });
  const line = fs.existsSync(received) ? fs.readFileSync(received, 'utf8') : '';
  check('the CLI got the pasted line', line.includes(pasted), JSON.stringify(line));
  check('with no /resume run on from it', !line.includes('/resume'), JSON.stringify(line));
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) { console.log('failures: ' + failures.join('; ')); process.exit(1); }
