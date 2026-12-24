// Atomic file replacement, shared by every registry and store writer.
//
// Write a sibling temp file, then rename it over the target: a reader sees
// the old content or the new, never a partial write. The temp name carries
// the writer's pid and a per-process counter, so two processes replacing the
// same file at the same moment never share a temp path. With one shared name
// the second writer's rename fails with ENOENT once the first has moved the
// file away (two windows heartbeating one active record did exactly that).
//
// Windows refuses to rename over a file that another process is reading or
// replacing at that moment, so a refused rename is tried again for a while.

const fs = require('fs');

const TRIES = 20;
const BETWEEN_MS = 10;
const isRefused = (err) => ['EPERM', 'EACCES', 'EBUSY'].includes(err.code);

let seq = 0;

function tempPath(file) {
  seq += 1;
  return `${file}.${process.pid}.${seq}.tmp`;
}

function writeFileAtomicSync(file, data, options) {
  const tmp = tempPath(file);
  try {
    fs.writeFileSync(tmp, data, options);
    for (let tries = 1; ; tries += 1) {
      try { fs.renameSync(tmp, file); break; }
      catch (err) { if (tries === TRIES || !isRefused(err)) throw err; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, BETWEEN_MS);
    }
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

async function writeFileAtomic(file, data, options) {
  const tmp = tempPath(file);
  try {
    await fs.promises.writeFile(tmp, data, options);
    for (let tries = 1; ; tries += 1) {
      try { await fs.promises.rename(tmp, file); break; }
      catch (err) { if (tries === TRIES || !isRefused(err)) throw err; }
      await new Promise((resolve) => setTimeout(resolve, BETWEEN_MS));
    }
  } catch (err) {
    try { await fs.promises.unlink(tmp); } catch {}
    throw err;
  }
}

module.exports = { writeFileAtomicSync, writeFileAtomic };
