// End-to-end regression for a doc path a CLI wrapped across rows, printed with
// a line reference.
//
// Codex word-wraps its own prose: a long `path.md:67` breaks at a hyphen and
// the rest, line reference included, hangs on the next row behind a gutter.
// The renderer joins the two fragments into one target. This drives the REAL
// app: it prints that two-row layout for a real md doc, asserts both fragments
// are underlined, and asserts a click on the head, on the tail's path, or on
// its `:67` opens the doc in the viewer landed on line 67.
//
// Claude Code's echo of a sent prompt breaks a long path over three rows or
// more, each continuation a whole row under the indent. The second layout
// prints a real doc that way and asserts every fragment is underlined and a
// click on the middle one opens the doc.
//
// A URL longer than the row is left for xterm to wrap, so it is one match on
// one logical line. The third layout asserts it is underlined on both rows it
// covers and that hovering either row lights up both.
//
// Codex wraps the line above a change at the left edge ("• Edited path-",
// then "rest.md (+1 -1)"). The fourth layout prints one for a doc and one for a
// file named from the project's folder, and asserts that both halves are
// underlined and that a click on either, or on a changed line below, opens it.
//
// In a narrow window, a command with an address that zsh shows over rows, and the
// message that Claude Code broke for that width. The window is made wide then, and
// the fifth layout asserts that the address is one link in each: a click on any
// piece of it opens all of it.
//
// Run: npm run test:e2e   (builds the renderer first, then this)

import { launchElectron } from './electron.mjs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';
import * as url from 'node:url';

const APP_DIR = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const ELECTRON_BIN = process.platform === 'darwin'
  ? path.join(APP_DIR, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  : path.join(APP_DIR, 'node_modules/electron/dist/electron');

let passed = 0;
const failures = [];
function check(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failures.push(name); console.log(`  ✗ ${name} ${extra}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One paragraph per odd line, so the block at line 67 names its own line.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wrapped-line-'));
const docPath = path.join(tmp, 'essays', 'files-in-terminal.md');
fs.mkdirSync(path.dirname(docPath));
fs.writeFileSync(docPath, Array.from({ length: 140 }, (_, i) => (
  i === 0 ? '# Wrapped line fixture' : (i % 2 === 0 ? `Paragraph at line ${i + 1}.` : '')
)).join('\n') + '\n');
const split = docPath.indexOf('wrapped-') + 'wrapped-'.length;
const rows = [
  `• I moved the link into the closing paragraph (\x1b[32m${docPath.slice(0, split)}`,
  `  ${docPath.slice(split)}:67\x1b[39m), made it explicit, and removed the overlapping landing-`,
  '  page entry.',
];

const promptDocPath = path.join(tmp, 'agentterm-launch', 'reddit', 'claudecode-tip-combined-view.md');
fs.mkdirSync(path.dirname(promptDocPath), { recursive: true });
fs.writeFileSync(promptDocPath, '# Three-row fixture\n\nThe sent prompt named this doc.\n');
const middleStart = promptDocPath.indexOf('agentterm-launch');
const tailStart = promptDocPath.indexOf('combined-view.md');
const promptRows = [
  '› My edits on markdown document:',
  `  ${promptDocPath.slice(0, middleStart)}`,
  `  ${promptDocPath.slice(middleStart, tailStart)}`,
  `  ${promptDocPath.slice(tailStart)}`,
];

const changedPath = path.join(tmp, 'agentterm-launch', 'reddit', 'codex-tip-combined-view.md');
fs.writeFileSync(changedPath, '# Changed fixture\n\n\n\nHow I weave doc editing and Codex chats together\n');
const changeRows = (printed, at) => [
  `• Edited ${printed.slice(0, at)}`,
  `${printed.slice(at)} (+1 -1)`,
  '    4',
  '    5 -Why I weave doc editing into my Codex chats',
  '    5 +How I weave doc editing and Codex chats together',
];

const longUrl = `https://example.com/${'a-long-path-segment/'.repeat(12)}end`;

async function visibleDecorations(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('.xterm-decoration'))
    .map((el) => {
      const r = el.getBoundingClientRect();
      return {
        x: r.left, y: r.top, w: r.width, h: r.height,
        border: el.style.borderBottom, background: el.style.backgroundColor,
      };
    })
    .filter((r) => r.w > 0 && r.h > 0).sort((a, b) => a.y - b.y));
}

async function main() {
  const app = await launchElectron({ executablePath: ELECTRON_BIN, args: ['--no-sandbox', APP_DIR], timeout: 45_000 });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('.xterm-helper-textarea', { timeout: 30_000 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1750, 980));
    await sleep(1200);
    await page.keyboard.press('Escape');   // skip the session picker
    await sleep(300);

    // Hard rows straight into the terminal, as the CLI writes them.
    await app.evaluate(({ BrowserWindow }, data) => BrowserWindow.getAllWindows()[0].webContents
      .send('pty-output', data), `\x1b[2J\x1b[H${rows.join('\r\n')}\r\n\r\n`);
    await sleep(1500);                      // let the decoration loop run

    const decos = await visibleDecorations(page);
    check('both fragments are decorated as one target', decos.length === 2, `(got ${decos.length})`);
    check('and underlined at rest', decos.every((d) => /dotted/.test(d.border)), JSON.stringify(decos));
    if (decos.length !== 2) return;

    const [head, tail] = decos;
    const targets = {
      'the head fragment': [head.x + head.w / 2, head.y + head.h / 2],
      "the tail's path": [tail.x + 4, tail.y + tail.h / 2],
      "the tail's :67": [tail.x + tail.w - 4, tail.y + tail.h / 2],
    };
    for (const [name, [x, y]] of Object.entries(targets)) {
      await page.evaluate(() => document.querySelector('.vb-shell.vb-md.open .vb-close')?.click());
      await sleep(400);
      await page.mouse.move(x, y);
      await sleep(150);
      await page.mouse.click(x, y);
      await page.waitForSelector('.vb-shell.vb-md.open .md-landing-target', { timeout: 10_000 }).catch(() => {});
      const landed = await page.evaluate(() => document.querySelector('.md-landing-target')?.textContent.trim() || null);
      check(`a click on ${name} lands on line 67`, landed === 'Paragraph at line 67.', `(landed on ${landed})`);
    }

    await page.evaluate(() => document.querySelector('.vb-shell.vb-md.open .vb-close')?.click());
    await sleep(400);
    await app.evaluate(({ BrowserWindow }, data) => BrowserWindow.getAllWindows()[0].webContents
      .send('pty-output', data), `\x1b[2J\x1b[H${promptRows.join('\r\n')}\r\n\r\n`);
    await sleep(1500);

    const promptDecos = await visibleDecorations(page);
    check('all three fragments of the sent path are decorated', promptDecos.length === 3, `(got ${promptDecos.length})`);
    if (promptDecos.length !== 3) return;
    const middle = promptDecos[1];
    await page.mouse.move(middle.x + middle.w / 2, middle.y + middle.h / 2);
    await sleep(150);
    await page.mouse.click(middle.x + middle.w / 2, middle.y + middle.h / 2);
    await page.waitForSelector('.vb-shell.vb-md.open', { timeout: 10_000 }).catch(() => {});
    await sleep(500);
    const opened = await page.evaluate(() => document.querySelector('.vb-shell.vb-md.open')?.textContent || '');
    check('a click on the middle fragment opens the doc', opened.includes('The sent prompt named this doc.'), `(viewer: ${opened.slice(0, 120)})`);

    await page.evaluate(() => document.querySelector('.vb-shell.vb-md.open .vb-close')?.click());
    await sleep(400);
    await page.mouse.move(5, 5);
    await app.evaluate(({ BrowserWindow }, data) => BrowserWindow.getAllWindows()[0].webContents
      .send('pty-output', data), `\x1b[2J\x1b[HSee (${longUrl}) for it.\r\n\r\n`);
    await sleep(1500);
    const urlRows = await visibleDecorations(page);
    check('a URL xterm wraps is underlined on both its rows', urlRows.length === 2, JSON.stringify(urlRows));
    if (urlRows.length !== 2) return;
    await page.mouse.move(urlRows[1].x + 8, urlRows[1].y + urlRows[1].h / 2);
    await sleep(300);
    const lit = (await visibleDecorations(page)).filter((d) => d.background && d.background !== 'transparent');
    check('hovering its second row lights up both rows', lit.length === 2, JSON.stringify(lit));

    const changes = {
      'a doc by its whole path': [changeRows(changedPath, changedPath.indexOf('combined-view.md')), 'Changed fixture'],
      "a doc in the project's folder": [changeRows('docs/dev/mac-windows-collab.md', 'docs/dev/mac-'.length),
        fs.readFileSync(path.join(APP_DIR, 'docs/dev/mac-windows-collab.md'), 'utf8').match(/^# (.*)$/m)[1]],
    };
    for (const [name, [printed, title]] of Object.entries(changes)) {
      await page.evaluate(() => document.querySelector('.vb-shell.vb-md.open .vb-close')?.click());
      await sleep(400);
      await page.mouse.move(5, 5);
      await app.evaluate(({ BrowserWindow }, data) => BrowserWindow.getAllWindows()[0].webContents
        .send('pty-output', data), `\x1b[2J\x1b[H${printed.join('\r\n')}\r\n\r\n`);
      await sleep(1500);
      const marks = await visibleDecorations(page);
      const halves = marks.filter((d) => /dotted/.test(d.border));
      check(`Codex's change line, ${name}: both halves are underlined`, halves.length === 2, JSON.stringify(marks));
      if (halves.length !== 2) continue;
      const added = marks[marks.length - 1];
      const spots = { 'the first half': halves[0], 'the second half': halves[1], 'the changed line': added };
      for (const [spot, d] of Object.entries(spots)) {
        await page.evaluate(() => document.querySelector('.vb-shell.vb-md.open .vb-close')?.click());
        await page.mouse.move(5, 5);
        // Closing gives the terminal its width back, which moves its rows.
        const place = (all) => JSON.stringify(all.map(({ x, y, w }) => [x, y, w]));
        for (let i = 0; i < 40 && place(await visibleDecorations(page)) !== place(marks); i++) await sleep(100);
        await sleep(300);
        await page.mouse.move(d.x + d.w / 2, d.y + d.h / 2);
        await sleep(150);
        await page.mouse.click(d.x + d.w / 2, d.y + d.h / 2);
        // In the page, not on screen: the changed line may land below the title.
        const heading = await page.waitForSelector('.vb-shell.vb-md.open .md-viewer-body h1', { state: 'attached', timeout: 5_000 })
          .then((el) => el.textContent()).catch(() => null);
        check(`a click on ${spot} opens it`, heading?.trim() === title, `(opened ${heading})`);
        if (spot === 'the first half' && process.env.AGENT_TERM_SHOTS) {
          await page.screenshot({ path: path.join(process.env.AGENT_TERM_SHOTS, `change-line-${title.split(' ')[0]}.png`) });
        }
      }
    }

    // Which address a press leads to, without a page of it being opened.
    await app.evaluate(({ shell }) => {
      globalThis.handed = [];
      shell.openExternal = (address) => { globalThis.handed.push(address); return Promise.resolve(); };
    });
    await page.evaluate(() => document.querySelector('.vb-shell.vb-md.open .vb-close')?.click());
    const size = (width) => app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 980), width);
    const print = async (data) => {
      await app.evaluate(({ BrowserWindow }, text) => BrowserWindow.getAllWindows()[0].webContents.send('pty-output', text), data);
      await sleep(1500);
    };
    await size(520);
    await sleep(1000);
    const ruler = 'https://example.com/ruler';
    await print(`\x1b[2J\x1b[H${ruler}\r\n\r\n`);
    const cell = (await visibleDecorations(page))[0].w / ruler.length;
    const narrow = Math.round(await page.evaluate(() => document.querySelector('.xterm-screen').getBoundingClientRect().width) / cell);
    const shown = 'https://example.com/a-project/of-some-kind/security/dependabot-alerts/of-this-project';
    const typed = `user@mac agent-term % claude --prefill 'Web page ${shown} "Alerts":'`;
    const command = typed.match(new RegExp(`.{1,${narrow}}`, 'g')).map((row, i) => (i ? ` \r\x1b[K${row[0]}\r${row}` : row)).join('');
    const message = [`❯ Web page ${shown.slice(0, narrow - 12)} `, `  ${shown.slice(narrow - 12)}`, '  "Alerts":handle it.'];
    await print(`\x1b[2J\x1b[H${command}\r\r\n\r\n${message.join('\r\n')}\r\n\r\n`);
    await size(1750);
    await sleep(2500);
    if (process.env.AGENT_TERM_SHOTS) await page.screenshot({ path: path.join(process.env.AGENT_TERM_SHOTS, 'made-wide.png') });
    const pieces = await visibleDecorations(page);
    check('an address in a command and in a message, once the window is wide: one piece, and two', pieces.length === 3, JSON.stringify(pieces));
    for (const [index, piece] of pieces.entries()) {
      await page.mouse.move(5, 5);
      await page.mouse.move(piece.x + piece.w / 2, piece.y + piece.h / 2);
      await sleep(300);
      const together = (await visibleDecorations(page)).filter((d) => d.background && d.background !== 'transparent');
      check(`piece ${index + 1} lights up with the rest of it`, together.length === (index ? 2 : 1), JSON.stringify(together));
      await page.mouse.click(piece.x + piece.w / 2, piece.y + piece.h / 2);
      await sleep(600);
    }
    const handed = await app.evaluate(() => globalThis.handed);
    check('and a click on any opens the whole address', handed.length === 3 && handed.every((address) => address === shown), JSON.stringify(handed));
  } finally {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main()
  .then(() => {
    console.log(`\n--- Results: ${passed} passed, ${failures.length} failed ---`);
    if (failures.length) { for (const f of failures) console.log(`  FAILED: ${f}`); process.exit(1); }
  })
  .catch((err) => { console.error(err); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(1); });
