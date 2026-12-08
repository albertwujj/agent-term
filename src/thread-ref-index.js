// The numbers document threads are referred to by (thread-ref.js), and what
// each one names.
//
// One counter for the app, on disk in its data folder, and not one per
// document: a number then means one thread wherever it is read, in whichever
// document the session is on, after a restart, and in a resumed session
// whose transcript still shows it. A counter kept in memory would hand the
// same numbers out again.
//
// Each number is a file, `<dir>/<n>.json`, holding the document's path and
// the thread's id. Creating that file exclusively is the claim, as a
// session's id is claimed (sessions-log.js): every window is its own
// process, and two that send in the same instant still leave with different
// numbers. `<dir>/next` only says where to start looking.
//
// The number is also written on its thread in the document's store, which
// is where the agent's tool reads it, and what lets a record be put right
// when the document has moved (keepThreadRefs).

const fs = require('fs');
const path = require('path');

const { threadRefNumber } = require('./thread-ref');

const DIR_NAME = 'thread-refs';

// Where the records are: the app's data folder, or the folder a test names.
function threadRefDir(userDataDir, env = process.env) {
  const named = env && env.AGENT_TERM_THREAD_REFS_DIR;
  return named ? String(named) : path.join(userDataDir, DIR_NAME);
}

function recordPath(dir, number) {
  return path.join(dir, `${number}.json`);
}

// What this process last saw each record say, so a store read every second
// costs the disk nothing.
const known = new Map(); // `${dir}\n${n}` → the record's text

// Claim the next number for a thread and record what it names.
function claimThreadRef(dir, { doc, thread }) {
  fs.mkdirSync(dir, { recursive: true });
  const counter = path.join(dir, 'next');
  let n = 1;
  try { n = Math.max(1, parseInt(fs.readFileSync(counter, 'utf8').trim(), 10) || 1); } catch {}
  const record = JSON.stringify({ doc: String(doc), thread: String(thread) });
  for (;;) {
    try {
      fs.writeFileSync(recordPath(dir, n), record, { flag: 'wx' });
      break;
    } catch (err) {
      if (err && err.code === 'EEXIST') { n += 1; continue; }
      throw err;
    }
  }
  try { fs.writeFileSync(counter, String(n + 1)); } catch {}
  known.set(`${dir}\n${n}`, record);
  return n;
}

// What a number names: { doc, thread }, or null for one never issued here.
function readThreadRef(dir, number) {
  const n = threadRefNumber(Number(number));
  if (!n) return null;
  try {
    const record = JSON.parse(fs.readFileSync(recordPath(dir, n), 'utf8'));
    if (!record || typeof record.doc !== 'string' || typeof record.thread !== 'string') return null;
    return { doc: record.doc, thread: record.thread };
  } catch {
    return null;
  }
}

// A store was read at `doc`: each numbered thread in it is recorded there.
// A document that was moved or renamed has its records follow it the next
// time it is opened, and a store brought from elsewhere has its numbers
// taken up, where they are free. A number that already names another thread
// is left to the thread that has it.
function keepThreadRefs(dir, doc, threads) {
  for (const t of Array.isArray(threads) ? threads : []) {
    const n = threadRefNumber(t && t.ref);
    if (!n || !t.id) continue;
    const record = JSON.stringify({ doc: String(doc), thread: String(t.id) });
    const key = `${dir}\n${n}`;
    if (known.get(key) === record) continue;
    try {
      const had = readThreadRef(dir, n);
      if (!had) {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(recordPath(dir, n), record, { flag: 'wx' });
      } else if (had.thread === String(t.id) && had.doc !== String(doc)) {
        fs.writeFileSync(recordPath(dir, n), record);
      } else if (had.thread !== String(t.id)) {
        continue; // another thread's number
      }
      known.set(key, record);
    } catch { /* a record is a convenience: never fail a read for one */ }
  }
}

// Give a number to each of `threads` that has none. Returns whether any was
// given, which is when the store has to be written. A number that cannot be
// claimed (the folder cannot be written) is gone without: the thread is
// sent all the same, and is not referred to from the terminal.
function numberThreads(dir, doc, threads) {
  let changed = false;
  for (const t of Array.isArray(threads) ? threads : []) {
    if (!t || !t.id || threadRefNumber(t.ref)) continue;
    try {
      t.ref = claimThreadRef(dir, { doc, thread: t.id });
      changed = true;
    } catch {}
  }
  return changed;
}

module.exports = { threadRefDir, claimThreadRef, readThreadRef, keepThreadRefs, numberThreads };
