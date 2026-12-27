// The store rules a review's page and a document's viewer share for words not
// yet sent (src/thread-drafts.js): a draft has no `turn`, a send stamps it,
// and nothing the agent has is ever rewritten or taken back.

const assert = require('node:assert/strict');
const {
  isDraftThread, threadRetractError, addDraftThread, reviseDraftThread, draftReplyOf,
  setDraftReply, discardUnsent, stampSend, applyDrafts, sentView, draftsOf,
} = require('../src/thread-drafts');

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS ${name}`);
}

const sentThread = () => ({
  id: 't-sent',
  anchor: { snippet: 'Alpha' },
  anchor_status: 'ok',
  messages: [{ author: 'user', body: 'Is this right?', ts: 1, turn: 1 }],
});

check('a new draft has no turn, and is a draft thread', () => {
  const store = { version: 1, turn: 1, threads: [] };
  const t = addDraftThread(store, { anchor: { snippet: 'Bravo' }, body: ' tighten ', note: 'why' }, { title: '' });
  assert.equal(store.threads.length, 1);
  assert.deepEqual(Object.keys(t), ['id', 'title', 'anchor', 'anchor_status', 'messages']);
  assert.deepEqual(t.messages.map((m) => [m.body, m.turn]), [['tighten', undefined], ['why', undefined]]);
  assert.ok(isDraftThread(t));
  assert.equal(threadRetractError(t, []), null);
});

check('a draft is revised in place, and reports no change when there is none', () => {
  const store = { version: 1, threads: [] };
  const t = addDraftThread(store, { anchor: { snippet: 'Bravo' }, body: 'one' });
  assert.equal(reviseDraftThread(store, t, { body: 'one' }), false);
  assert.equal(reviseDraftThread(store, t, { body: 'two', anchor: { snippet: 'Bravo, moved' } }), true);
  assert.equal(t.messages[0].body, 'two');
  assert.equal(t.anchor.snippet, 'Bravo, moved');
});

check('a sent thread, or one the agent has, is no draft', () => {
  const t = sentThread();
  assert.equal(isDraftThread(t), false);
  assert.match(threadRetractError(t, []), /already sent/);
  const store = { threads: [] };
  const d = addDraftThread(store, { body: 'x' });
  assert.match(threadRetractError(d, [{ thread: d.id, body: 'seen' }]), /agent has this thread/);
});

check('a reply draft is the unsent words at a sent thread\'s end, set and cleared', () => {
  const store = { version: 1, turn: 1, threads: [sentThread()] };
  const t = store.threads[0];
  assert.equal(draftReplyOf(t), null);
  assert.equal(setDraftReply(store, t, 'the second half'), true);
  assert.equal(draftReplyOf(t).body, 'the second half');
  const begun = draftReplyOf(t).ts;
  assert.equal(setDraftReply(store, t, 'the second half'), false);
  assert.equal(setDraftReply(store, t, 'the first half'), true);
  assert.equal(t.messages.length, 2, 'one draft message, replaced');
  assert.equal(draftReplyOf(t).ts, begun, 'a revision keeps when it was begun');
  assert.equal(setDraftReply(store, t, ''), true);
  assert.equal(t.messages.length, 1);
  const draft = addDraftThread(store, { body: 'a draft thread' });
  assert.equal(setDraftReply(store, draft, 'not here'), false, 'a draft thread is rewritten whole instead');
});

check('what no send has covered can be taken back, and nothing else', () => {
  const store = { version: 1, turn: 1, threads: [sentThread()] };
  const sent = store.threads[0];
  const draft = addDraftThread(store, { body: 'a draft thread' });
  assert.equal(discardUnsent(store, draft, []), null);
  assert.deepEqual(store.threads, [sent], 'a draft thread goes whole');
  assert.match(discardUnsent(store, sent, []), /already sent/, 'nothing of a sent thread is taken back');
  setDraftReply(store, sent, 'a follow-up');
  assert.equal(discardUnsent(store, sent, []), null);
  assert.deepEqual(sent.messages.map((m) => m.body), ['Is this right?'], 'but the unsent words at its end');
  const seen = addDraftThread(store, { body: 'answered already' });
  assert.match(discardUnsent(store, seen, [{ thread: seen.id, body: 'seen' }]), /agent has this thread/);
  assert.equal(store.threads.length, 2);
});

check('a send ticks the turn and stamps only what it hands over', () => {
  const store = { version: 1, turn: 1, threads: [sentThread()] };
  setDraftReply(store, store.threads[0], 'follow-up');
  const a = addDraftThread(store, { body: 'a' });
  const b = addDraftThread(store, { body: 'b' });
  const { turn, handed } = stampSend(store, [a.id, store.threads[0].id]);
  assert.equal(turn, 2);
  assert.deepEqual(handed.map((t) => t.id).sort(), [a.id, 't-sent'].sort());
  assert.equal(a.messages[0].turn, 2);
  assert.equal(b.messages[0].turn, undefined, 'a draft not in the batch stays one');
  assert.equal(store.threads[0].messages[0].turn, 1, 'a sent message keeps its turn');
  assert.equal(store.threads[0].messages[1].turn, 2);
  assert.equal(stampSend(store).handed.length, 1, 'with no ids, every draft goes');
});

check('a viewer\'s drafts are applied: added, revised, kept, dropped, never the agent\'s', () => {
  const store = { version: 1, turn: 1, threads: [sentThread()] };
  const old = addDraftThread(store, { anchor: { snippet: 'Old' }, body: 'old words' });
  const gone = addDraftThread(store, { body: 'taken back' });
  const keep = addDraftThread(store, { anchor: { snippet: 'Kept' }, body: 'as it stands' });
  const { ids, changed } = applyDrafts(store, [], {
    drafts: [
      { key: 'd0', body: 'new comment', anchor: { snippet: 'New' } },
      { key: 'd1', threadId: old.id, body: 'old words, revised', anchor: { snippet: 'Old' } },
      { key: 'd2', threadId: keep.id, keep: true, body: 'as it stands' },
      { key: 'd3', threadId: 't-sent', body: 'rewrite what was sent' },
    ],
    replies: [{ threadId: 't-sent', body: 'a reply draft' }],
    drop: [gone.id, 't-sent'],
  }, { fields: { title: '' } });
  assert.ok(changed);
  assert.equal(store.threads.find((t) => t.id === ids.d0).messages[0].body, 'new comment');
  assert.equal(ids.d1, old.id);
  assert.equal(old.messages[0].body, 'old words, revised');
  assert.equal(ids.d2, keep.id);
  assert.equal(ids.d3, undefined, 'a draft naming a sent thread is passed over: its words went with it');
  assert.equal(store.threads.filter((t) => t.messages.some((m) => m.body === 'rewrite what was sent')).length, 0);
  assert.ok(!store.threads.some((t) => t.id === gone.id));
  const sent = store.threads.find((t) => t.id === 't-sent');
  assert.ok(sent, 'a sent thread is never dropped');
  assert.equal(sent.messages[0].body, 'Is this right?');
  assert.equal(draftReplyOf(sent).body, 'a reply draft');
  applyDrafts(store, [], { dropReplies: ['t-sent'] });
  assert.equal(draftReplyOf(sent), null);
});

check('the sent view leaves drafts out; draftsOf has them', () => {
  const store = { version: 1, turn: 1, threads: [sentThread()] };
  setDraftReply(store, store.threads[0], 'unsent reply');
  const d = addDraftThread(store, { body: 'unsent comment' });
  const view = sentView(store);
  assert.deepEqual(view.threads.map((t) => t.id), ['t-sent']);
  assert.equal(view.threads[0].messages.length, 1);
  assert.equal(store.threads[0].messages.length, 2, 'the store itself is untouched');
  const drafts = draftsOf(store);
  assert.deepEqual(drafts.threads.map((t) => t.id), [d.id]);
  assert.equal(drafts.replies.get('t-sent').body, 'unsent reply');
});

console.log(`\n${passed} passed, 0 failed`);
