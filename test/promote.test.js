// scripts/promote.js moves a platform's stable pointer in agent-term and
// agent-threads together, forward only, and only to commits on origin/main.
// Each test runs it against two throwaway repos with bare origins.

const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { platformPointer, findThreadsClone, promote, parseArgs } = require('../scripts/promote');

// Keep the user's git config (signing, hooks, default branch) out of the repos.
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
});

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const made = [];
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
const tempDir = (prefix) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  made.push(dir);
  return dir;
};

function makeRepos() {
  const root = tempDir('promote-test-');
  const repo = (name) => {
    const origin = path.join(root, `${name}.git`);
    const dir = path.join(root, name);
    execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', origin]);
    execFileSync('git', ['init', '--quiet', '-b', 'main', dir]);
    git(dir, 'remote', 'add', 'origin', origin);
    commit(dir, 'first');
    git(dir, 'push', '--quiet', 'origin', 'main');
    return dir;
  };
  return { root, term: repo('agent-term'), threads: repo('agent-threads') };
}

let n = 0;
function commit(dir, message) {
  fs.writeFileSync(path.join(dir, 'file.txt'), `${message} ${n++}\n`);
  git(dir, 'add', 'file.txt');
  git(dir, 'commit', '--quiet', '-m', message);
  return git(dir, 'rev-parse', 'HEAD');
}

const pointerAt = (dir, pointer) => {
  const line = git(dir, 'ls-remote', 'origin', `refs/heads/${pointer}`);
  return line ? line.split(/\s/)[0] : null;
};

function run(repos, opts = {}) {
  const lines = [];
  const code = promote({ termDir: repos.term, threadsDir: repos.threads, pointer: 'stable/mac', log: (l) => lines.push(l), ...opts });
  return { code, out: lines.join('\n') };
}

test('a first promote creates the pointer in both repos at their HEADs', () => {
  const repos = makeRepos();
  const { code, out } = run(repos);
  assert.strictEqual(code, 0, out);
  assert.strictEqual(pointerAt(repos.term, 'stable/mac'), git(repos.term, 'rev-parse', 'HEAD'));
  assert.strictEqual(pointerAt(repos.threads, 'stable/mac'), git(repos.threads, 'rev-parse', 'HEAD'));
  assert.match(out, /stable\/mac starts at/);
});

test('a later promote moves both forward and leaves the other platform alone', () => {
  const repos = makeRepos();
  run(repos);
  run(repos, { pointer: 'stable/windows' });
  const windowsAt = pointerAt(repos.term, 'stable/windows');
  commit(repos.term, 'second'); commit(repos.term, 'third');
  git(repos.term, 'push', '--quiet', 'origin', 'main');
  commit(repos.threads, 'second');
  git(repos.threads, 'push', '--quiet', 'origin', 'main');
  const { code, out } = run(repos);
  assert.strictEqual(code, 0, out);
  assert.strictEqual(pointerAt(repos.term, 'stable/mac'), git(repos.term, 'rev-parse', 'HEAD'));
  assert.strictEqual(pointerAt(repos.threads, 'stable/mac'), git(repos.threads, 'rev-parse', 'HEAD'));
  assert.strictEqual(pointerAt(repos.term, 'stable/windows'), windowsAt);
  assert.match(out, /2 commits forward/);
});

test('a commit not yet on origin/main moves neither repo', () => {
  const repos = makeRepos();
  run(repos);
  const termBefore = pointerAt(repos.term, 'stable/mac');
  const threadsBefore = pointerAt(repos.threads, 'stable/mac');
  commit(repos.term, 'pushed');
  git(repos.term, 'push', '--quiet', 'origin', 'main');
  commit(repos.threads, 'local only');
  const { code, out } = run(repos);
  assert.strictEqual(code, 1, out);
  assert.match(out, /agent-threads .*refused\. \w+ is not on origin\/main/);
  assert.match(out, /Nothing moved\./);
  assert.strictEqual(pointerAt(repos.term, 'stable/mac'), termBefore);
  assert.strictEqual(pointerAt(repos.threads, 'stable/mac'), threadsBefore);
});

test('a HEAD behind the pointer is refused rather than moved back', () => {
  const repos = makeRepos();
  const old = git(repos.term, 'rev-parse', 'HEAD');
  commit(repos.term, 'newer');
  git(repos.term, 'push', '--quiet', 'origin', 'main');
  run(repos);
  const ahead = pointerAt(repos.term, 'stable/mac');
  git(repos.term, 'checkout', '--quiet', old);
  const { code, out } = run(repos);
  assert.strictEqual(code, 1, out);
  assert.match(out, /does not contain/);
  assert.strictEqual(pointerAt(repos.term, 'stable/mac'), ahead);
});

test('a pointer on a commit off main is refused, not followed', () => {
  const repos = makeRepos();
  git(repos.term, 'checkout', '--quiet', '-b', 'side');
  commit(repos.term, 'side work');
  git(repos.term, 'push', '--quiet', 'origin', 'HEAD:refs/heads/stable/mac');
  git(repos.term, 'checkout', '--quiet', 'main');
  git(repos.term, 'branch', '--quiet', '-D', 'side');
  git(repos.term, 'reflog', 'expire', '--expire=now', '--all');
  git(repos.term, 'gc', '--quiet', '--prune=now');
  const { code, out } = run(repos);
  assert.strictEqual(code, 1, out);
  assert.match(out, /agent-term .*does not contain/);
});

test('a dry run checks and pushes nothing', () => {
  const repos = makeRepos();
  const { code, out } = run(repos, { dryRun: true });
  assert.strictEqual(code, 0, out);
  assert.match(out, /Dry run: nothing pushed\./);
  assert.strictEqual(pointerAt(repos.term, 'stable/mac'), null);
  assert.strictEqual(pointerAt(repos.threads, 'stable/mac'), null);
});

test('uncommitted changes are named, and the commit still moves', () => {
  const repos = makeRepos();
  fs.writeFileSync(path.join(repos.term, 'file.txt'), 'edited\n');
  const { code, out } = run(repos);
  assert.strictEqual(code, 0, out);
  assert.match(out, /agent-term has uncommitted changes/);
  assert.strictEqual(pointerAt(repos.term, 'stable/mac'), git(repos.term, 'rev-parse', 'HEAD'));
});

test('the pointer is stable/mac on macOS and stable/windows in WSL', () => {
  const noProc = () => { throw new Error('no /proc'); };
  assert.strictEqual(platformPointer({ platform: 'darwin', env: {}, readProcVersion: noProc }), 'stable/mac');
  assert.strictEqual(platformPointer({ platform: 'linux', env: { WSL_DISTRO_NAME: 'Ubuntu' }, readProcVersion: noProc }), 'stable/windows');
  assert.strictEqual(platformPointer({ platform: 'linux', env: {}, readProcVersion: () => 'Linux version 6.6 (microsoft-standard-WSL2)' }), 'stable/windows');
  assert.strictEqual(platformPointer({ platform: 'linux', env: {}, readProcVersion: () => 'Linux version 6.6 (generic)' }), null);
  assert.strictEqual(platformPointer({ platform: 'win32', env: {}, readProcVersion: noProc }), null);
});

test('--pointer names either stable pointer, and nothing else', () => {
  assert.strictEqual(parseArgs([]).pointer, null);
  assert.strictEqual(parseArgs(['--pointer', 'stable/windows']).pointer, 'stable/windows');
  assert.strictEqual(parseArgs(['--dry-run', '--pointer', 'stable/mac']).pointer, 'stable/mac');
  assert.throws(() => parseArgs(['--pointer', 'main']), /unknown argument: --pointer/);
  assert.throws(() => parseArgs(['--pointer']), /unknown argument: --pointer/);
});

test("the agent-threads clone is found in the project's ai/, beside it, or under HOME", () => {
  const root = tempDir('promote-find-');
  const plant = (dir) => {
    fs.mkdirSync(path.join(dir, 'agent-threads', 'md'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'agent-threads', 'md', 'user-intent.md'), '');
  };
  const home = path.join(root, 'home');
  const project = path.join(root, 'work', 'project');
  fs.mkdirSync(path.join(project, 'sub'), { recursive: true });
  fs.mkdirSync(home);
  assert.strictEqual(findThreadsClone(project, home), null);
  plant(home);
  assert.strictEqual(findThreadsClone(project, home), path.join(home, 'agent-threads'));
  plant(path.join(root, 'work'));
  assert.strictEqual(findThreadsClone(project, home), path.join(root, 'work', 'agent-threads'));
  plant(path.join(project, 'ai'));
  execFileSync('git', ['init', '--quiet', project]);
  assert.strictEqual(findThreadsClone(path.join(project, 'sub'), home), path.join(project, 'ai', 'agent-threads'));
});
