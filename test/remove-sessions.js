#!/usr/bin/env node
// Takes sessions out of the user's session picker: those of a check that had to run
// with the user's own data folder (docs/dev/development.md, "Tests leave the user
// alone"). For agents that test; the app has no such thing.
//
//   node test/remove-sessions.js                 the sessions there are, the latest first
//   node test/remove-sessions.js 41 42           takes these out
//   ... --data <folder>                          another data folder; from WSL, the one on Windows
//
// The conversation stays in the CLI's own history. A session with a window record is
// left: from WSL there is no telling whether a process on Windows is alive.
//
// The user's windows add to sessions.jsonl meanwhile, each time by its name. So the old
// file is kept under a second name, and what was added to it until the new one took its
// place is added there too. It stays as the copy to go back to.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeFileAtomicSync } = require('../src/atomic-file');
const { listActiveIds, listSessions, paths } = require('../src/sessions-log');

const COPY = 'sessions-before-removal.jsonl';
const SETTLE_MS = 200; // for a window that had the old file open

function defaultDataDir({ platform = process.platform, home = os.homedir(), env = process.env } = {}) {
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'agent-term');
  return platform === 'win32' && env.APPDATA ? path.join(env.APPDATA, 'agent-term') : null;
}

const idOf = (line) => { try { return JSON.parse(line).id; } catch { return undefined; } };

// replaced: runs once the new file is in place (for the test).
function removeSessions(dataDir, ids, { replaced = () => {} } = {}) {
  const known = new Set(listSessions(dataDir).map((session) => session.id));
  const open = new Set(listActiveIds(dataDir));
  const done = { removed: [], open: [], unknown: [] };
  for (const id of new Set(ids)) done[!known.has(id) ? 'unknown' : open.has(id) ? 'open' : 'removed'].push(id);
  if (!done.removed.length) return done;

  const { log } = paths(dataDir);
  const copy = path.join(dataDir, COPY);
  const keep = (text) => text.split('\n').filter((line) => !done.removed.includes(idOf(line))).join('\n');
  fs.rmSync(copy, { force: true });
  fs.linkSync(log, copy);
  const was = fs.readFileSync(copy);
  const whole = was.lastIndexOf('\n') + 1; // a line may be half written
  writeFileAtomicSync(log, keep(was.toString('utf8', 0, whole)));
  replaced();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SETTLE_MS);
  const added = keep(fs.readFileSync(copy).toString('utf8', whole));
  if (added) fs.appendFileSync(log, added);
  return done;
}

function list(dataDir) {
  const open = new Set(listActiveIds(dataDir));
  return listSessions(dataDir).filter((session) => session.cli && session.prompt)
    .sort((a, b) => b.lastEventAt - a.lastEventAt)
    .map(({ id, lastEventAt, cwd, prompt }) => [
      id, new Date(lastEventAt).toLocaleString('sv').slice(0, 16), open.has(id) ? 'open' : '', cwd || '', prompt.replace(/\s+/g, ' ').slice(0, 100),
    ].join('\t'));
}

function main(args) {
  const at = args.indexOf('--data');
  const dataDir = at < 0 ? defaultDataDir() : args[at + 1];
  const ids = args.filter((_arg, i) => at < 0 || (i !== at && i !== at + 1));
  if (!ids.every((id) => /^\d+$/.test(id))) throw new Error('Usage: node test/remove-sessions.js [--data <folder>] [<session number> ...]');
  if (!dataDir) throw new Error('Name the data folder with --data');
  if (!fs.existsSync(paths(dataDir).log)) throw new Error(`No sessions.jsonl in ${dataDir}`);
  if (!ids.length) { console.log(list(dataDir).join('\n')); return; }
  const { removed, open, unknown } = removeSessions(dataDir, ids.map(Number));
  console.log(`Removed: ${removed.join(' ') || 'none'}`);
  if (open.length) console.log(`Left, since they have a window: ${open.join(' ')}`);
  if (unknown.length) console.log(`Not there: ${unknown.join(' ')}`);
}

module.exports = { defaultDataDir, removeSessions };

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (err) { console.error(err.message); process.exitCode = 1; }
}
