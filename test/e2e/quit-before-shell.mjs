// A window told to quit before its page has asked for a shell starts none. One
// started then crashed the app: node-pty reports the shell's end while Node is
// being torn down, and the process aborts. The shell is counted here, not
// started, so a failure shows as one and not as a crash.
//
// Usage: node test/e2e/quit-before-shell.mjs   (exits non-zero on failure)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CHECKOUT_DIR, launchElectron } from './electron.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-quit-'));
const answer = path.join(tmp, 'shells');
const app = await launchElectron({
  cwd: tmp,
  args: ['--no-sandbox', `--user-data-dir=${path.join(tmp, 'userdata')}`, CHECKOUT_DIR],
  env: { ...process.env, AGENT_STREAM_HUB_URL: 'http://localhost:9' },
});
try {
  const page = await app.firstWindow();
  await page.waitForSelector('.xterm-helper-textarea', { timeout: 30_000 });
  const exited = new Promise((resolve) => app.process().once('exit', (code, signal) => resolve({ code, signal })));
  await app.evaluate(({ app: electronApp, ipcMain }, { file, nodePty }) => {
    const load = process.mainModule.require;
    const pty = load(nodePty); // the copy main starts its shells with
    electronApp.on('will-quit', () => {
      let started = 0;
      pty.spawn = () => { started += 1; throw new Error('no shell in this test'); };
      try { ipcMain.emit('pty-start', {}, { cols: 80, rows: 24 }); } catch {}
      load('fs').writeFileSync(file, String(started));
    });
    setTimeout(() => electronApp.quit(), 50);
  }, { file: answer, nodePty: path.join(CHECKOUT_DIR, 'node_modules', 'node-pty') });
  let timer;
  const end = await Promise.race([exited, new Promise((resolve) => { timer = setTimeout(resolve, 20_000); })]);
  clearTimeout(timer);
  assert.ok(end, 'the window quits');
  assert.equal(fs.readFileSync(answer, 'utf8'), '0', 'a window that is quitting starts no shell');
  assert.deepEqual(end, { code: 0, signal: null }, 'and it ends normally');
  console.log('PASS quit before the shell');
} finally {
  await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
