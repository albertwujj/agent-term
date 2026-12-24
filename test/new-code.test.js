// What a window makes of AgentTerm's code changing under it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CHECK_COMMAND, createNewCode, readCheck } = require('../src/new-code');

// A window that started at 100 on commit a.
function windowOn({ id = 'a', uncommitted = false, changed = 50 } = {}) {
  const now = { id, uncommitted, changed };
  const code = createNewCode({ startedAt: 100, changedAt: async () => now.changed,
    read: async () => (now.id === null ? null : { id: now.id, uncommitted: now.uncommitted }) });
  return { now, code, set: (more) => Object.assign(now, more) };
}

test('a commit is news, and an edit on its way to one is not', async () => {
  const { code, set } = windowOn();
  assert.equal(await code.news(), null);
  set({ uncommitted: true, changed: 200 });
  assert.equal(await code.news(), null);
  set({ id: 'b', uncommitted: false, changed: 200 });
  assert.deepEqual(await code.news(), { id: 'b', uncommitted: false });
  set({ uncommitted: true });
  assert.deepEqual(await code.news(), { id: 'b', uncommitted: true });
  set({ id: 'a' });
  assert.equal(await code.news(), null, 'back on the branch it started on');
});

test('a window that started on a change has it when it is committed', async () => {
  const { code, set } = windowOn({ uncommitted: true, changed: 90 });
  await code.news();
  set({ id: 'b', uncommitted: false });
  assert.equal(await code.news(), null);
  set({ id: 'c', changed: 300 });
  assert.equal((await code.news()).id, 'c');
});

test('a window is told once of each commit, and only when it can be', async () => {
  const { code, set } = windowOn();
  set({ id: 'b', changed: 200 });
  assert.equal(await code.toTell(() => false), null);
  let asked = 0;
  assert.equal(await code.toTell(() => { asked += 1; return asked === 1; }), null, 'the agent started meanwhile');
  assert.deepEqual(await code.toTell(() => true), { uncommitted: false });
  assert.equal(await code.toTell(() => true), null);
  set({ uncommitted: true });
  assert.equal(await code.toTell(() => true), null, 'an edit after it is not news');
  set({ id: 'c' });
  assert.deepEqual(await code.toTell(() => true), { uncommitted: true });
});

test('a checkout that git cannot read is no news', async () => {
  const { code, set } = windowOn({ id: null });
  assert.equal(await code.news(), null);
  set({ id: 'a' }); // git is there now, and no file changed since the start
  assert.equal(await code.news(), null);
  set({ id: 'b', changed: 200 });
  assert.equal((await code.news()).id, 'b');
  set({ id: null });
  assert.equal(await code.news(), null);
  const failing = createNewCode({ startedAt: 0, changedAt: async () => 1, read: async () => { throw new Error('no shell'); } });
  assert.equal(await failing.news(), null);
});

test('git tells the code from the rest of the checkout', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'at-new-code-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, stdio: 'ignore' });
  const read = () => readCheck(execFileSync('sh', ['-c', CHECK_COMMAND], { cwd: dir, encoding: 'utf8' }));
  const put = (name, text) => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); };
  try {
    put('src/a.js', '1'); put('docs/a.md', '1'); put('package-lock.json', '{}');
    git('init', '-q'); git('add', '.'); git('commit', '-q', '-m', 'one');
    const one = read();
    assert.equal(one.uncommitted, false);
    put('docs/a.md', '2'); put('src/new.js', 'untracked');
    assert.deepEqual(read(), one, 'docs, and a file git does not know');
    git('commit', '-q', '-a', '-m', 'docs');
    assert.deepEqual(read(), one);
    put('src/a.js', '2');
    assert.deepEqual(read(), { id: one.id, uncommitted: true });
    git('commit', '-q', '-a', '-m', 'code');
    assert.notEqual(read().id, one.id);
    assert.equal(read().uncommitted, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.equal(readCheck(''), null);
});
