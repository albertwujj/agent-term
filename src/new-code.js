// Whether AgentTerm's code changed since a window started, and what follows.
//
// One rule for every case (docs/dev/auto-hide.md): a window goes over to new code
// by itself only when all of it is committed, since files on their way to a
// commit are nobody's to run by surprise. That is a hidden session brought back
// and the picker after a CLI exits. Otherwise a commit is told, with a restart
// to press, and changes that are not committed are told only along with one,
// because a restart loads them too.
//
// The commit is known by what it has of the code, not by its own id: one that
// changes the docs alone is no news, nor is a branch switched to and back. A
// window that started on the change before it was committed has it already,
// which the files' times tell.
//
// read(): { id, uncommitted } of the checkout, or null. changedAt(): when its
// files last changed.

const CODE = ['src', 'package-lock.json'];

// For a POSIX shell in the checkout. The status is asked without a lock, which
// a git command of the user's could run into.
const CHECK_COMMAND = `git rev-parse ${CODE.map((name) => `HEAD:${name}`).join(' ')}`
  + ' && git --no-optional-locks status --porcelain --untracked-files=no -- src';

function readCheck(stdout) {
  const lines = stdout.split('\n').filter(Boolean);
  if (lines.length < CODE.length) return null;
  return { id: lines.slice(0, CODE.length).join(' '), uncommitted: lines.length > CODE.length };
}

function createNewCode({ read, changedAt, startedAt }) {
  let atStart = read().catch(() => null);
  let told = null;
  let asking = false;

  // { id, uncommitted } once a commit since the start changed the code, or null.
  async function news() {
    try {
      const was = await atStart;
      const now = await read();
      if (!now || (was && now.id === was.id)) return null;
      const same = startedAt >= await changedAt();
      if (!was && same) atStart = now; // git was not to be asked at the start
      return was && !same ? now : null;
    } catch {
      return null; // no git, or a checkout in the middle of something
    }
  }

  return {
    news,
    // The news a window is told, once of each. fits(): it can be told now, asked
    // again at the end, since git takes a while.
    async toTell(fits) {
      if (asking || !fits()) return null;
      asking = true;
      try {
        const now = await news();
        if (!now || now.id === told || !fits()) return null;
        told = now.id;
        return { uncommitted: now.uncommitted };
      } finally {
        asking = false;
      }
    },
  };
}

module.exports = { CHECK_COMMAND, createNewCode, readCheck };
