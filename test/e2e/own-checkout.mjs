// A checkout for a test to change under a running window. The window still runs
// the code it was launched from; this is where it looks for newer code, so no
// other window of the real checkout hears of it, and nothing there is touched.
//
// Launch `entry` with `env`, or an entry of the test's own that loads main: the
// package's own names the checkout it is in.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CHECKOUT_DIR } from './electron.mjs';

export function ownCheckout() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-checkout-e2e-')));
  const code = path.join(dir, 'src', 'code.js');
  const entry = path.join(dir, 'entry.cjs');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@localhost',
    '-c', 'commit.gpgsign=false', ...args], { cwd: dir, stdio: 'ignore' });
  fs.mkdirSync(path.dirname(code));
  fs.writeFileSync(code, '// 0\n');
  for (const name of ['package.json', 'package-lock.json']) fs.writeFileSync(path.join(dir, name), '{}\n');
  fs.writeFileSync(entry, `require(${JSON.stringify(path.join(CHECKOUT_DIR, 'src', 'main.js'))});\n`);
  git('init', '-q');
  git('add', '.');
  git('commit', '-q', '-m', 'start');
  let edits = 0;
  const edit = () => { edits += 1; fs.appendFileSync(code, `// ${edits}\n`); };
  return {
    entry,
    env: { AGENT_TERM_DEV_SOURCE_WIN: dir },
    edit,
    commit() { edit(); git('commit', '-q', '-a', '-m', 'change'); },
    remove() { fs.rmSync(dir, { recursive: true, force: true }); },
  };
}
