// Agent-side event journal: `<stem>-agent.jsonl` beside `<stem>-comments.json`.
//
// The comments store has exactly one writer (main); the agent appends events
// here — one JSON object per line — and never touches the store itself. Every
// reader merges the two files at read time, so the merged truth is derivable
// by anything that can read files, with no process required to fold it.
//
// Event shape (one line each): { "thread": "<id>", …one or more of:
//   "body": "…"                     → an agent reply on that thread
//   "via": "terminal"               → a reply whose matter is in the
//                                     terminal, under the thread's reference:
//                                     the viewer shows the way there, on the
//                                     message, which needs no words
//   "title": "…"                    → the thread's short intent summary
//   "anchor": { … }                 → fields merged into the thread's anchor
//   "anchor_status": "ok|moved|lost"→ repointed a lost anchor
//   with "ts" (epoch ms) and "turn" (the store turn read at write time). }
//
// Events apply in file order. A torn final line — an interrupted append — is
// skipped, never an error: that tolerance is what makes appending safe to
// interrupt. Events naming a thread the store doesn't hold are skipped the
// same way (a discarded thread, or a typo'd id).
//
// A thread has no status (contract.md): it is sent while the user's last
// sent word is its newest, and answered once the agent's reply is. The agent
// replies last, after its change, so the reply is its word that it is done.

const JOURNAL_SUFFIX = '-agent.jsonl';
const STORE_SUFFIX_RE = /-comments\.json$/i;

// The journal sits beside its store, same stem. null for a non-store path so
// callers can't accidentally derive a journal for an arbitrary file.
function journalPathForStore(storePath) {
  const p = String(storePath || '');
  if (!STORE_SUFFIX_RE.test(p)) return null;
  return p.replace(STORE_SUFFIX_RE, JOURNAL_SUFFIX);
}

function parseJournal(text) {
  const events = [];
  if (typeof text !== 'string' || !text) return events;
  for (const line of text.split('\n')) {
    const raw = line.trim();
    if (!raw) continue;
    let e;
    try { e = JSON.parse(raw); } catch { continue; } // torn/garbled line
    if (!e || typeof e !== 'object' || typeof e.thread !== 'string' || !e.thread) continue;
    const hasAction = typeof e.body === 'string'
      || e.via === 'terminal'
      || typeof e.title === 'string'
      || (e.anchor && typeof e.anchor === 'object')
      || e.anchor_status === 'ok' || e.anchor_status === 'moved' || e.anchor_status === 'lost';
    if (hasAction) events.push(e);
  }
  return events;
}

// The agent's repoints, as one string: what a review render's re-anchor
// verdicts rest on beside the page itself (review-sync.js `anchors`). Empty
// when the journal holds none.
function repointsKey(text) {
  return parseJournal(text)
    .filter((e) => e.anchor && typeof e.anchor === 'object')
    .map((e) => JSON.stringify([e.thread, e.anchor]))
    .join('\n');
}

// Insert an agent message into a thread's messages by ts, so journal replies
// interleave with user follow-ups written to the store after them (a thread
// can go user → user follow-up → agent reply → user follow-up; file order
// alone would misplace the reply). Messages without a finite ts append.
function insertByTs(messages, msg) {
  if (!Number.isFinite(msg.ts)) { messages.push(msg); return; }
  let i = messages.length;
  while (i > 0) {
    const prev = messages[i - 1];
    if (!Number.isFinite(prev && prev.ts) || prev.ts <= msg.ts) break;
    i -= 1;
  }
  messages.splice(i, 0, msg);
}

// store + events → a NEW merged view (deep copy; the caller's store object is
// never mutated, so write paths can keep operating on the raw store).
function mergeStoreWithJournal(store, events) {
  const view = JSON.parse(JSON.stringify(store && typeof store === 'object' ? store : { threads: [] }));
  if (!Array.isArray(view.threads)) view.threads = [];
  if (!Array.isArray(events) || !events.length) return view;
  const byId = new Map(view.threads.map((t) => [t.id, t]));
  for (const e of events) {
    const t = byId.get(e.thread);
    if (!t) continue;
    const said = typeof e.body === 'string' && e.body.trim();
    if (said || e.via === 'terminal') {
      if (!Array.isArray(t.messages)) t.messages = [];
      const msg = { author: 'agent', body: said ? e.body : '', ts: Number.isFinite(e.ts) ? e.ts : undefined };
      if (e.via === 'terminal') msg.via = 'terminal';
      if (Number.isFinite(e.turn)) msg.turn = e.turn;
      insertByTs(t.messages, msg);
    }
    if (typeof e.title === 'string') t.title = e.title;
    if (e.anchor && typeof e.anchor === 'object') t.anchor = { ...(t.anchor || {}), ...e.anchor };
    if (e.anchor_status === 'ok' || e.anchor_status === 'moved' || e.anchor_status === 'lost') {
      t.anchor_status = e.anchor_status;
    }
  }
  return view;
}

// The index of the user's last sent word in a merged thread, or -1. A send
// stamps the turn on every user message it hands over; an unstamped one is a
// review draft the agent has not been asked about, which neither sends the
// thread again nor counts against the agent's reply.
function lastSentIndex(t) {
  const msgs = Array.isArray(t && t.messages) ? t.messages : [];
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const m = msgs[i];
    if (m && (m.author || 'user') === 'user' && Number.isFinite(m.turn)) return i;
  }
  return -1;
}

function agentSpokeAfter(t, index) {
  const msgs = Array.isArray(t && t.messages) ? t.messages : [];
  for (let i = index + 1; i < msgs.length; i += 1) {
    if (msgs[i] && msgs[i].author === 'agent') return true;
  }
  return false;
}

// Sent: the user's last sent word is the newest, so the thread waits on the
// agent. When none waits, the agent's turn on the threads is over
// (contract.md).
function threadAwaitsAgent(t) {
  const i = lastSentIndex(t);
  return i >= 0 && !agentSpokeAfter(t, i);
}

// Answered: the agent's reply came after the user's last sent word.
function threadIsAnswered(t) {
  const i = lastSentIndex(t);
  return i >= 0 && agentSpokeAfter(t, i);
}

// Has the agent ever replied on this thread? A sent edit is done with once
// it has: a follow-up sends the conversation back, never the old suggestion.
function threadHasBeenAnswered(t) {
  const msgs = Array.isArray(t && t.messages) ? t.messages : [];
  return msgs.some((m) => m && m.author === 'agent');
}

// When the user sent what an agent's message answers: the first of their
// sent words since the agent spoke before it, or 0 when it answers none. The
// first, not the last: a word added while the agent was at work on the
// thread does not move it.
function askedAt(t, msg) {
  const msgs = Array.isArray(t && t.messages) ? t.messages : [];
  let i = msgs.indexOf(msg) - 1;
  while (i >= 0 && msgs[i] && msgs[i].author === 'agent') i -= 1;
  let asked = 0;
  for (; i >= 0; i -= 1) {
    const m = msgs[i];
    if (!m || m.author === 'agent') break;
    if (Number.isFinite(m.turn) && Number.isFinite(m.ts)) asked = m.ts;
  }
  return asked;
}

// Is what a `via: terminal` reply leads to still to come? The agent says it
// in the terminal under the thread's reference, in the same stretch of work
// as it writes the reply, before the reply or after it: the order is its
// own (contract.md). `terminal` is what the window knows of its terminal:
// workingSince, when the agent's work under way began (0 when it is not at
// work; renderer.js, terminalPassages), and arrivedAt, when the reference's
// row last reached the terminal (0 when none has; ref-line-watch.js).
//
// To come: the reply was written in the work under way, and the reference
// has not reached the terminal since the user sent what the reply answers.
// What was printed before that word belongs to an earlier reply. Each reply
// is judged from those facts alone, so the answer is the same whichever of
// the journal and the terminal is read first, and another thread sent
// meanwhile changes nothing here. Once the agent stops, nothing more is
// coming: the reply is from before the next work begins, and is not waited
// for again.
function passageToCome(t, msg, { workingSince = 0, arrivedAt = 0 } = {}) {
  if (!msg || msg.author !== 'agent' || msg.via !== 'terminal') return false;
  if (!(workingSince > 0) || !Number.isFinite(msg.ts) || msg.ts < workingSince) return false;
  return !(arrivedAt > 0 && arrivedAt >= askedAt(t, msg));
}

// Has the agent said or set anything on this thread? What seals a thread
// against Discard: journal events mean the agent has it, even when the
// store's own messages are still wholly the user's.
function threadHasAgentEvents(events, threadId) {
  return Array.isArray(events) && events.some((e) => e.thread === threadId);
}

module.exports = { journalPathForStore, parseJournal, repointsKey, mergeStoreWithJournal, lastSentIndex, threadAwaitsAgent, threadIsAnswered, threadHasBeenAnswered, passageToCome, threadHasAgentEvents };
