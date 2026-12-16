#!/usr/bin/env node
// npm run promote: once main is known good on this machine, used here or
// validated here by the agent that made it (docs/dev/development.md), move
// this platform's stable pointer to what is checked out, in agent-term and in
// the agent-threads clone your sessions read. Setup clones stable/mac on macOS and
// stable/windows on Windows, and a pull follows the pointer, so this is the
// step that decides what users run. The two repos move together because
// agent-threads changes in step with agent-term.
//
// A pointer only moves forward, and only to a commit already on origin/main:
// what users get is on the one line of development and was proven here first.
// Every check runs on both repos before either is pushed, so a refusal leaves
// both pointers where they were. The repos' "stable pointers" ruleset on
// GitHub refuses deleting a pointer or moving it backwards.
//
//   npm --prefix ~/agent-term run promote                 from the project you work in
//   npm --prefix ~/agent-term run promote -- --dry-run    check and say what would move
//   npm --prefix ~/agent-term run promote -- --threads <agent-threads clone>
//   npm --prefix ~/agent-term run promote -- --pointer stable/windows
//
// --pointer moves the other platform's pointer from this machine, once the
// commits checked out here were used or validated on that platform. The
// pointer otherwise follows the machine, so a move from here cannot reach the
// other platform by mistake.
//
// Without --threads, the agent-threads clone is found from the directory npm
// ran in the way the terminal finds it: in the repo, its ai/, beside it, up
// the tree, then under HOME.

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { repoRunbookRoots } = require('../src/runbook-resolution');

const THREADS_MARK = path.join('agent-threads', 'md', 'user-intent.md');
const POINTERS = ['stable/mac', 'stable/windows'];

function git(dir, args) {
  try {
    return execFileSync('git', ['-C', dir, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (err) {
    const detail = String(err.stderr || err.message || '').trim();
    const failure = new Error(`git ${args.join(' ')} failed in ${dir}${detail ? `: ${detail}` : ''}`);
    failure.status = err.status;
    throw failure;
  }
}

// For the git commands that answer with their exit status alone.
function gitSays(dir, args) {
  try {
    git(dir, args);
    return true;
  } catch (err) {
    if (err.status === 1) return false;
    throw err;
  }
}

const short = (sha) => sha.slice(0, 7);
const tilde = (p) => {
  const home = os.homedir();
  return p === home || p.startsWith(home + path.sep) ? '~' + p.slice(home.length) : p;
};

// stable/mac on macOS, stable/windows in WSL (the Windows checkout lives
// there), nothing anywhere else.
function platformPointer({
  platform = process.platform,
  env = process.env,
  readProcVersion = () => fs.readFileSync('/proc/version', 'utf8'),
} = {}) {
  if (platform === 'darwin') return 'stable/mac';
  if (platform === 'linux') {
    let wsl = Boolean(env.WSL_DISTRO_NAME);
    if (!wsl) {
      try { wsl = /microsoft/i.test(readProcVersion()); } catch {}
    }
    if (wsl) return 'stable/windows';
  }
  return null;
}

function findThreadsClone(startDir, home = os.homedir()) {
  let base = path.resolve(startDir);
  try { base = git(base, ['rev-parse', '--show-toplevel']); } catch {}
  for (const root of [...repoRunbookRoots(base), home]) {
    if (fs.existsSync(path.join(root, THREADS_MARK))) return path.join(root, 'agent-threads');
  }
  return null;
}

// Fetches main, reads where the pointer stands on origin, and says whether
// HEAD can become it. Nothing here writes to the remote.
function inspect(name, dir, pointer) {
  const repo = { name, dir, problem: null, note: null };
  try {
    repo.dir = git(dir, ['rev-parse', '--show-toplevel']);
    git(repo.dir, ['fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
    const head = repo.head = git(repo.dir, ['rev-parse', 'HEAD']);
    const remote = git(repo.dir, ['ls-remote', 'origin', `refs/heads/${pointer}`]);
    const current = repo.current = remote ? remote.split(/\s/)[0] : null;
    if (!gitSays(repo.dir, ['merge-base', '--is-ancestor', head, 'refs/remotes/origin/main'])) {
      repo.problem = `${short(head)} is not on origin/main. Push it to main first.`;
    } else if (current && current !== head) {
      // The pointer's commit is on main, so the fetch above brought it; one
      // that isn't here is not behind HEAD either.
      const known = gitSays(repo.dir, ['rev-parse', '--verify', '--quiet', `${current}^{commit}`]);
      if (!known || !gitSays(repo.dir, ['merge-base', '--is-ancestor', current, head])) {
        repo.problem = `${pointer} is at ${short(current)}, which ${short(head)} does not contain. `
          + 'Pull main and use it here first.';
      } else {
        repo.count = Number(git(repo.dir, ['rev-list', '--count', `${current}..${head}`]));
      }
    }
    if (git(repo.dir, ['status', '--porcelain', '--untracked-files=no'])) {
      repo.note = 'has uncommitted changes. The pointer takes the commit, not them.';
    }
  } catch (err) {
    repo.problem = err.message;
  }
  return repo;
}

function describe(repo, pointer) {
  const where = `${repo.name} (${tilde(repo.dir)})`;
  if (repo.problem) return `${where}: refused. ${repo.problem}`;
  if (repo.current === repo.head) return `${where}: ${pointer} is already at ${short(repo.head)}.`;
  if (!repo.current) return `${where}: ${pointer} starts at ${short(repo.head)}.`;
  const commits = `${repo.count} commit${repo.count === 1 ? '' : 's'}`;
  return `${where}: ${pointer} ${short(repo.current)} → ${short(repo.head)}, ${commits} forward.`;
}

function promote({ termDir, threadsDir, pointer, dryRun = false, log = console.log }) {
  const repos = [inspect('agent-term', termDir, pointer), inspect('agent-threads', threadsDir, pointer)];
  for (const repo of repos) {
    log(describe(repo, pointer));
    if (repo.note) log(`  ${repo.name} ${repo.note}`);
  }
  if (repos.some((repo) => repo.problem)) {
    log('Nothing moved.');
    return 1;
  }
  const moving = repos.filter((repo) => repo.current !== repo.head);
  if (!moving.length) return 0;
  if (dryRun) {
    log('Dry run: nothing pushed.');
    return 0;
  }
  for (const repo of moving) {
    try {
      git(repo.dir, ['push', '--quiet', 'origin', `${repo.head}:refs/heads/${pointer}`]);
      log(`Moved ${repo.name}'s ${pointer}.`);
    } catch (err) {
      log(`${repo.name}: the push failed, so its ${pointer} did not move. ${err.message}`);
      return 1;
    }
  }
  return 0;
}

function parseArgs(argv) {
  const args = { dryRun: false, threads: null, pointer: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') args.dryRun = true;
    else if (argv[i] === '--threads' && argv[i + 1]) args.threads = argv[++i];
    else if (argv[i] === '--pointer' && POINTERS.includes(argv[i + 1])) args.pointer = argv[++i];
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  return args;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`promote: ${err.message}. Use --dry-run, --threads <path> or --pointer ${POINTERS.join('|')}.`);
    return 2;
  }
  const pointer = args.pointer || platformPointer();
  if (!pointer) {
    console.error(`promote: run it on macOS or in WSL for Windows, or name the pointer with --pointer ${POINTERS.join('|')}.`);
    return 2;
  }
  const startDir = process.env.INIT_CWD || process.cwd();
  const threadsDir = args.threads ? path.resolve(startDir, args.threads) : findThreadsClone(startDir);
  if (!threadsDir) {
    console.error(`promote: no agent-threads clone found from ${tilde(startDir)}. `
      + 'Run it from your project, or pass --threads <path>.');
    return 2;
  }
  return promote({
    termDir: path.resolve(__dirname, '..'),
    threadsDir,
    pointer,
    dryRun: args.dryRun,
  });
}

if (require.main === module) process.exitCode = main();

module.exports = { platformPointer, findThreadsClone, promote, parseArgs };
