// The agent has asked: the terminal's sides beside a document or a review
// (terminal-dock.js) wake when the agent's turn ends with a thread newly
// asked, the reader being in the three columns at that moment. The agent
// asks only in the terminal (agent-threads' contract.md), so the question
// is in the terminal and the sides are where the eye has to go.
//
// The moment, and not the state: a question still waiting when the reader
// opens the view, or comes back to it, wakes nothing, since bringing the
// document up means reading it; the bar counts the question, and its row
// leads to the terminal. A thread asked again (a new status, a new time)
// is a new question.
//
// A source is one document or review; keys are its asked threads, each the
// thread's id and the time of its status. The first report of a source as
// it opens (baseline) only says what was already asked.

function askedKeys(threads) {
  return (Array.isArray(threads) ? threads : [])
    .filter((t) => t && t.status === 'asked')
    .map((t) => `${t.id}@${t.status_ts || ''}`);
}

// inView: the three columns are up. wake: the sides wake. Working is main's
// (cli-title-status.js, isAgentWorking): the CLI's title where it has one,
// output otherwise.
function createAskedWake({ inView, wake } = {}) {
  const seen = new Map(); // source -> Set of keys
  let fresh = false; // a new question, its turn not yet over
  let working = false;
  const check = () => {
    if (!fresh || working) return;
    fresh = false;
    if (inView()) wake();
  };
  return {
    asked(source, keys, { baseline = false } = {}) {
      if (!source) return;
      const before = seen.get(source);
      const now = new Set(keys || []);
      seen.set(source, now);
      if (baseline || !before) return;
      for (const key of now) if (!before.has(key)) fresh = true;
      check();
    },
    working(on) {
      working = !!on;
      check();
    },
  };
}

module.exports = { createAskedWake, askedKeys };
