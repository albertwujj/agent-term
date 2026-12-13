// A message the user sends names the threads on its block whose reply they
// had not seen when they began writing it (`unseen_replies`, agent-threads
// format.md), so the agent does not read it as an answer to that reply. A
// document's viewer and a review's page each keep when they first held each
// of the agent's messages, on their own clock, and when each draft was
// begun; the agent's clock is never compared with either.

const { lastSentIndex } = require('./agent-journal');

// When this page first held each of the agent's messages: note() each store
// it adopts, at() what it noted for one message.
function createReplyShownClock(now = () => Date.now()) {
  const shownAt = new Map();
  const key = (thread, m) => `${thread.id}|${m.ts}|${String(m.body || '').length}`;
  return {
    note(store) {
      const at = now();
      const threads = store && Array.isArray(store.threads) ? store.threads : [];
      for (const t of threads) {
        if (!t || !t.id) continue;
        for (const m of (Array.isArray(t.messages) ? t.messages : [])) {
          if (m && m.author === 'agent' && !shownAt.has(key(t, m))) shownAt.set(key(t, m), at);
        }
      }
    },
    at(thread, m) { return shownAt.get(key(thread, m)); },
  };
}

// Was the reply on `thread` unseen by a message begun at `startedAt`? The
// thread has been sent to the agent, and nothing the agent said after its
// last send had been shown by then, or something has been shown since.
// "After" is the order the merge gives, as threadIsAnswered reads it.
function replyUnseenAt(thread, startedAt, clock) {
  if (!Number.isFinite(startedAt)) return false;
  const i = lastSentIndex(thread);
  if (i < 0) return false;
  const shown = thread.messages.slice(i + 1)
    .filter((m) => m && m.author === 'agent')
    .map((m) => clock.at(thread, m))
    .filter((at) => Number.isFinite(at));
  return !(shown.some((at) => at < startedAt) && !shown.some((at) => at >= startedAt));
}

// The ids of `threads` whose reply was unseen at `startedAt` and that are
// on the message's block (`onBlock`), or are its own thread (`own`).
function unseenReplies(threads, startedAt, clock, onBlock, own = null) {
  const out = [];
  for (const t of (Array.isArray(threads) ? threads : [])) {
    if (!t || !t.id || !replyUnseenAt(t, startedAt, clock)) continue;
    if (t.id === own || onBlock(t)) out.push(t.id);
  }
  return out;
}

module.exports = { createReplyShownClock, replyUnseenAt, unseenReplies };
