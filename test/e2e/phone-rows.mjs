// The phone view can have every row the terminal has: what was there before the first
// prompt, output faster than the terminal is read, and all of it again once a new
// width has laid it out anew. Real app, shell and IPC; the hub here keeps rows by
// their numbers, and asks for those it lacks, as agent-stream-hub does.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { launchElectron, CHECKOUT_DIR } from './electron.mjs';

const require = createRequire(import.meta.url);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-phone-rows-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const held = { gen: null, rows: new Map(), base: 0, oldest: 0, screen: [], pushes: 0 };
let isReading = false; // someone goes back through all of it
const put = (first, end, rows) => { for (let n = first; n < end; n += 1) held.rows.set(n, rows[n - first]?.text || ''); };
function lacks() {
  if (!isReading || held.gen === null) return undefined;
  let to = held.base;
  while (to > held.oldest && held.rows.has(to - 1)) to -= 1;
  return to > held.oldest ? { gen: held.gen, from: Math.max(held.oldest, to - 500), to } : undefined;
}
const hub = http.createServer(async (req, res) => {
  let text = '';
  for await (const chunk of req) text += chunk;
  const body = JSON.parse(text || '{}');
  if (req.url.endsWith('/snapshot')) {
    const { gen, oldest, first, base, rows } = body.payload;
    if (gen !== held.gen) held.rows.clear();
    for (const n of held.rows.keys()) if (n >= base || n < oldest) held.rows.delete(n);
    put(first, base, rows);
    Object.assign(held, { gen, oldest, base, screen: rows.slice(base - first).map((row) => row.text), pushes: held.pushes + 1 });
  } else if (req.url.endsWith('/rows') && body.gen === held.gen) put(body.first, body.end, body.rows);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ viewerAgeMs: 0, want: lacks() }));
});
await new Promise((resolve) => { hub.listen(0, '127.0.0.1', resolve); });

async function until(what, met, timeout = 20_000) {
  const start = Date.now();
  while (!met()) {
    assert.ok(Date.now() - start < timeout, `${what}: ${JSON.stringify({ ...held, rows: held.rows.size, screen: held.screen.slice(-4) })}`);
    await sleep(60);
  }
}
// The numbers of the fake CLI's lines, in the order of the rows.
const printed = () => [...held.rows.keys()].sort((a, b) => a - b).map((n) => held.rows.get(n)).concat(held.screen)
  .map((text) => /^line (\d+) of the answer/.exec(text)).filter(Boolean).map((match) => Number(match[1]));
const oneTo = (count) => Array.from({ length: count }, (_, i) => i + 1);

const fake = path.join(tmp, 'fake.cjs');
fs.writeFileSync(fake, `
  let n = 0;
  const say = (count) => { for (let i = 0; i < count; i += 1) process.stdout.write('line ' + (n += 1) + ' of the answer\\r\\n'); process.stdout.write('> '); };
  process.stdin.on('data', () => say(2500)); // a line at a time, which the terminal shows as it is typed
  process.stdout.write('\\x1b]0;Claude Code\\x07'); // that a CLI runs
  say(1500);
`);

const app = await launchElectron({
  executablePath: require('electron'),
  args: ['--no-sandbox', `--user-data-dir=${path.join(tmp, 'userdata')}`, CHECKOUT_DIR],
  env: { ...process.env, AGENT_STREAM_HUB_URL: `http://127.0.0.1:${hub.address().port}`, TMUX: '', STY: '', ZELLIJ: '' },
  timeout: 45_000,
});
try {
  const page = await app.firstWindow();
  await page.waitForSelector('.xterm-helper-textarea');
  await sleep(1000);
  if (await page.locator('.at-picker-overlay').count()) await page.keyboard.press('Escape');
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type(`claude() { '${process.execPath}' '${fake}' "$@"; }`);
  await page.keyboard.press('Enter');
  await sleep(300);
  await page.evaluate(() => window.pty.pickerStartNew('claude'));
  await sleep(2500);
  assert.equal(held.pushes, 0, 'nothing is sent before the first prompt');
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('please go on');
  await page.keyboard.press('Enter');

  await until('the answer', () => printed().at(-1) === 4000);
  await sleep(700);
  assert.ok(printed().length >= 500, 'a page is there without being asked for');
  isReading = true;
  await until('all rows', () => !lacks());
  assert.deepEqual(printed(), oneTo(4000));
  console.log(`PASS each of ${held.base + held.screen.length} rows, those from before the first prompt too`);

  const { gen } = held;
  isReading = false;
  await app.evaluate(({ BrowserWindow }) => {
    const [win] = BrowserWindow.getAllWindows();
    const [width, height] = win.getContentSize();
    if (win.isMaximized()) win.unmaximize();
    win.setContentSize(Math.round(width * 0.6), height);
  });
  await until('the new width', () => held.gen !== gen);
  await sleep(4000); // regrid.js looks for an old copy so long
  isReading = true;
  await until('all rows again', () => !lacks());
  assert.deepEqual(printed(), oneTo(4000));
  console.log('PASS and all again in the new width');
} finally {
  await app.close();
  hub.closeAllConnections();
  await new Promise((resolve) => { hub.close(resolve); });
  fs.rmSync(tmp, { recursive: true, force: true });
}
