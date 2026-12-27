// The store rules a review's page and a document's viewer share for what the
// user has written and not sent. A user message carries `turn` once a send
// has handed it to the agent; one without is a draft, which threads.py leaves
// out on either surface (agent-threads format.md), so the agent never sees it.
// A thread with nothing sent is a draft thread; unsent words at the end of a
// thread the agent has are a reply draft.
//
// main.js is the store's only writer and calls these under its lock, on the
// store as read from disk (no journal folded in). Pure: no IO, no Electron.

const { threadHasAgentEvents } = require('./agent-journal');
const { quoteOfAnchor } = require('./thread-quote');

let threadSeq = 0;
function newThreadId() {
  threadSeq += 1;
  return 't' + Date.now().toString(36) + '-' + threadSeq.toString(36);
}

function isUserMessage(m) {
  return !!m && (m.author || 'user') === 'user';
}

function isSentMessage(m) {
  return isUserMessage(m) && Number.isFinite(m.turn);
}

function isDraftMessage(m) {
  return isUserMessage(m) && !Number.isFinite(m.turn);
}

// Something of the thread has gone to the agent: a sent message, or the
// agent's own (in a merged view).
function threadWasSent(t) {
  return (t && Array.isArray(t.messages) ? t.messages : [])
    .some((m) => isSentMessage(m) || !isUserMessage(m));
}

// A thread the user can still rewrite or take back: no send has covered it
// and the agent has said nothing on it (agent-journal.js reads the same
// stamps). Words of one the agent has are a reply draft instead.
function isDraftThread(t) {
  return !!t && !t.status && Array.isArray(t.messages) && t.messages.length > 0 && !threadWasSent(t);
}

// The refusal for rewriting or taking back a thread, or null while it is
// still wholly the user's draft. A journal event seals it too: the agent has
// the thread even when the store's own messages are all the user's.
function threadRetractError(t, events) {
  if (t.status) return 'the agent has this thread — reply instead';
  if ((t.messages || []).some((m) => Number.isFinite(m.turn))) return 'already sent to the agent — reply instead';
  if ((t.messages || []).some((m) => !isUserMessage(m))) return 'the agent has this thread — reply instead';
  if (threadHasAgentEvents(events, t.id)) return 'the agent has this thread — reply instead';
  return null;
}

// The threads on the same block whose reply the user had not seen when they
// began a message (unseen-replies.js; a document's viewer and a review's page
// each work it out), kept on the message as `unseen_replies` (agent-threads
// format.md): ids the store holds.
function unseenRepliesField(ids, store) {
  const held = new Set(store.threads.map((t) => t.id));
  const keep = [...new Set((Array.isArray(ids) ? ids : []).map(String))].filter((id) => held.has(id));
  return keep.length ? { unseen_replies: keep } : {};
}

// A draft's words: the body, and an edit's note as a second message, so the
// [Edit] envelope stays pure diff.
function draftMessages(store, { body, note, unseen }, ts = Date.now()) {
  const text = String(body == null ? '' : body).trim();
  const noteText = String(note == null ? '' : note).trim();
  return [
    { author: 'user', body: text, ts, ...unseenRepliesField(unseen, store) },
    ...(noteText ? [{ author: 'user', body: noteText, ts }] : []),
  ];
}

// A new draft thread, added to the store. `fields` go before the anchor (a
// document's threads carry an empty `title` for the agent to set). No `status`:
// a status is the agent's, in its journal, and the merge sets it.
function addDraftThread(store, { anchor, body, note, unseen }, fields = {}) {
  const thread = {
    id: newThreadId(),
    ...fields,
    anchor: anchor || {},
    anchor_status: 'ok',
    messages: draftMessages(store, { body, note, unseen }),
  };
  store.threads.push(thread);
  return thread;
}

// A draft thread rewritten whole: its words, and its anchor when one is given
// (a document's viewer moves a draft with its block). A fresh ts keeps the
// revision ahead of any send boundary. False when nothing changed.
function reviseDraftThread(store, t, { body, note, unseen, anchor }) {
  const next = draftMessages(store, { body, note, unseen });
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const words = (msgs) => msgs.map((m) => [m.body, m.unseen_replies || null]);
  const changed = !same(words(t.messages || []), words(next)) || (anchor && !same(t.anchor || {}, anchor));
  if (!changed) return false;
  t.messages = next;
  if (anchor) t.anchor = anchor;
  return true;
}

// A thread's reply draft: its unsent words, after what went to the agent.
function draftReplyOf(t) {
  if (!threadWasSent(t)) return null;
  const drafts = (t.messages || []).filter(isDraftMessage);
  if (!drafts.length) return null;
  return {
    body: drafts.map((m) => String(m.body || '')).join('\n\n').trim(),
    ts: drafts[0].ts,
    unseen: drafts[0].unseen_replies || [],
  };
}

// Set a thread's reply draft, or clear it with an empty body: its unsent
// messages give way to one. Only on a thread that has gone to the agent; a
// draft thread is rewritten whole instead. False when nothing changed.
function setDraftReply(store, t, body, unseen) {
  if (!threadWasSent(t)) return false;
  const text = String(body == null ? '' : body).trim();
  const before = draftReplyOf(t);
  if (before && before.body === text) return false;
  if (!before && !text) return false;
  t.messages = (t.messages || []).filter((m) => !isDraftMessage(m));
  if (text) {
    // Begun when the draft was: a revision keeps the first time.
    const ts = before && Number.isFinite(before.ts) ? before.ts : Date.now();
    t.messages.push({ author: 'user', body: text, ts, ...unseenRepliesField(unseen, store) });
  }
  return true;
}

// Take back what no send has covered: all of a draft thread, or the unsent
// words at the end of one the agent has. The refusal when there is nothing of
// the kind, or null.
function discardUnsent(store, t, events) {
  const sealed = threadRetractError(t, events);
  if (!sealed) { store.threads.splice(store.threads.indexOf(t), 1); return null; }
  return setDraftReply(store, t, '') ? null : sealed;
}

// A send: tick the store's turn and stamp every unsent user message on the
// threads given (all of them when `ids` is null) with it, and with the
// thread's quote as it is sent, the agent's repoints in `events` applied
// (thread-quote.js): the words the message is about, kept when the agent's
// rewrite moves the thread's mark to new ones. Returns the turn and the
// threads it handed over.
function stampSend(store, ids = null, events = []) {
  const only = ids ? new Set(ids) : null;
  const turn = (Number.isFinite(store.turn) ? store.turn : 0) + 1;
  store.turn = turn;
  const handed = [];
  for (const t of store.threads) {
    if (only && !only.has(t.id)) continue;
    let quote = null;
    for (const m of t.messages || []) {
      if (!isDraftMessage(m)) continue;
      m.turn = turn;
      if (quote === null) quote = quoteOfAnchor(anchorWithRepoints(t, events));
      if (quote) m.quote = quote;
      if (!handed.includes(t)) handed.push(t);
    }
  }
  return { turn, handed };
}

// A thread's anchor as its readers see it: the store's, with the agent's
// repoints over it in journal order (agent-journal.js mergeStoreWithJournal).
function anchorWithRepoints(t, events) {
  let anchor = { ...(t.anchor || {}) };
  for (const e of Array.isArray(events) ? events : []) {
    if (e.thread === t.id && e.anchor && typeof e.anchor === 'object') anchor = { ...anchor, ...e.anchor };
  }
  return anchor;
}

// A viewer's drafts written as it holds them. Each draft names the thread it
// already is, or none for a new one (`key` says which id it got), and `keep`
// leaves one as it stands (a document's draft whose text the document no
// longer holds). `drop` and `dropReplies` take back drafts the viewer no
// longer has. Nothing the agent has is touched: a sent thread is no draft
// (threadRetractError), a draft naming one is passed over, and a reply draft
// is only the unsent words at a sent thread's end. `anchor` shapes a surface's anchor, `fields` go on a new
// thread (addDraftThread). Returns each key's thread id, and whether the
// store changed.
function applyDrafts(store, events, { drafts, replies, drop, dropReplies } = {}, { anchor = (a) => a || {}, fields = {} } = {}) {
  const ids = {};
  let changed = false;
  const byId = new Map(store.threads.map((t) => [t.id, t]));
  const draftNamed = (id) => {
    const t = id && byId.get(id);
    return t && !threadRetractError(t, events) ? t : null;
  };
  for (const d of Array.isArray(drafts) ? drafts : []) {
    if (!d || !String(d.body || '').trim()) continue;
    const named = String(d.threadId || '');
    // A draft that has gone to the agent since the viewer read it (a Send
    // that crossed this write): its words went with it.
    if (named && byId.has(named) && !draftNamed(named)) continue;
    const held = draftNamed(named);
    if (held) {
      if (!d.keep && reviseDraftThread(store, held, { body: d.body, note: d.note, unseen: d.unseen, anchor: anchor(d.anchor) })) changed = true;
      ids[d.key] = held.id;
    } else if (!d.keep) {
      const t = addDraftThread(store, { anchor: anchor(d.anchor), body: d.body, note: d.note, unseen: d.unseen }, fields);
      byId.set(t.id, t);
      ids[d.key] = t.id;
      changed = true;
    }
  }
  for (const id of Array.isArray(drop) ? drop : []) {
    const t = draftNamed(String(id || ''));
    if (!t) continue;
    store.threads.splice(store.threads.indexOf(t), 1);
    byId.delete(t.id);
    changed = true;
  }
  for (const r of Array.isArray(replies) ? replies : []) {
    const t = r && byId.get(String(r.threadId || ''));
    if (t && setDraftReply(store, t, r.body, r.unseen)) changed = true;
  }
  for (const id of Array.isArray(dropReplies) ? dropReplies : []) {
    const t = byId.get(String(id || ''));
    if (t && setDraftReply(store, t, '')) changed = true;
  }
  return { ids, changed };
}

// What a viewer draws as sent: the store without its drafts, neither draft
// threads nor the unsent words at the end of a sent one. The drafts are the
// viewer's own to draw (draftsOf).
function sentView(store) {
  if (!store || !Array.isArray(store.threads)) return store;
  return {
    ...store,
    threads: store.threads
      .filter((t) => !isDraftThread(t))
      .map((t) => ((t.messages || []).some(isDraftMessage)
        ? { ...t, messages: t.messages.filter((m) => !isDraftMessage(m)) }
        : t)),
  };
}

// The store's drafts: draft threads, and reply drafts by thread id.
function draftsOf(store) {
  const threads = store && Array.isArray(store.threads) ? store.threads : [];
  const replies = new Map();
  for (const t of threads) {
    const reply = draftReplyOf(t);
    if (reply && reply.body) replies.set(t.id, reply);
  }
  return { threads: threads.filter(isDraftThread), replies };
}

module.exports = {
  newThreadId,
  isDraftThread,
  threadWasSent,
  threadRetractError,
  unseenRepliesField,
  addDraftThread,
  reviseDraftThread,
  draftReplyOf,
  setDraftReply,
  discardUnsent,
  stampSend,
  applyDrafts,
  sentView,
  draftsOf,
};
