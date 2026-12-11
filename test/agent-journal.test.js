const assert = require('assert');
const {
  journalPathForStore,
  parseJournal,
  repointsKey,
  mergeStoreWithJournal,
  threadAwaitsAgent,
  threadIsAnswered,
  threadHasBeenAnswered,
  passageToCome,
  threadHasAgentEvents,
} = require('../src/agent-journal');

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`PASS ${name}`);
}

check('the journal sits beside its store, same stem', () => {
  assert.strictEqual(
    journalPathForStore('/repo/.git/review/main/main-comments.json'),
    '/repo/.git/review/main/main-agent.jsonl',
  );
  assert.strictEqual(
    journalPathForStore('/docs/.agent-threads/plan-comments.json'),
    '/docs/.agent-threads/plan-agent.jsonl',
  );
  // Only a comments store derives a journal — never an arbitrary file.
  assert.strictEqual(journalPathForStore('/docs/plan.md'), null);
  assert.strictEqual(journalPathForStore(''), null);
});

check('parse skips blank, torn, and action-less lines', () => {
  const text = [
    '{"thread":"t1","body":"done","ts":5,"turn":2}',
    '',
    '{"thread":"t1","status":"resolved","ts":6}', // a status is no action now
    '{"no_thread_key":true}',
    '{"thread":"t2"}',                      // names a thread but does nothing
    '{"thread":"t2","via":"terminal","ts":7}',
    '{"thread":"t2","body":"half-writ',     // torn final line (interrupted append)
  ].join('\n');
  const events = parseJournal(text);
  assert.strictEqual(events.length, 2);
  assert.strictEqual(events[0].body, 'done');
  assert.strictEqual(events[1].via, 'terminal');
});

check('replies land as agent messages; anchors apply; unknown threads skip', () => {
  const store = {
    turn: 3,
    threads: [
      { id: 't1', anchor: { path: 'a.js', line: '4' }, anchor_status: 'lost',
        messages: [{ author: 'user', body: 'why?', ts: 10, turn: 3 }] },
    ],
  };
  const merged = mergeStoreWithJournal(store, [
    { thread: 't1', anchor: { line: '9' }, anchor_status: 'ok', ts: 19 },
    { thread: 't1', body: 'because', ts: 20, turn: 3 },
    { thread: 'ghost', body: 'nobody home', ts: 23 },
  ]);
  const t = merged.threads[0];
  assert.strictEqual(t.messages.length, 2);
  assert.deepStrictEqual(t.messages[1], { author: 'agent', body: 'because', ts: 20, turn: 3 });
  assert.strictEqual(t.status, undefined, 'a thread has no status');
  assert.strictEqual(t.anchor.line, '9');
  assert.strictEqual(t.anchor.path, 'a.js'); // anchor merge keeps untouched fields
  assert.strictEqual(t.anchor_status, 'ok');
  assert.strictEqual(merged.threads.length, 1);
  // The caller's store is never mutated — write paths keep the raw parts.
  assert.strictEqual(store.threads[0].messages.length, 1);
});

check('journal replies interleave with store follow-ups by ts', () => {
  // user → agent reply (journal) → user follow-up (store, later ts): the
  // reply must sit between the two user messages, not after them.
  const store = {
    threads: [{ id: 't1', messages: [
      { author: 'user', body: 'first', ts: 10, turn: 1 },
      { author: 'user', body: 'follow-up', ts: 30, turn: 2 },
    ] }],
  };
  const merged = mergeStoreWithJournal(store, [{ thread: 't1', body: 'reply', ts: 20 }]);
  assert.deepStrictEqual(merged.threads[0].messages.map((m) => m.body), ['first', 'reply', 'follow-up']);
  // …so the thread correctly reads as sent again.
  assert.strictEqual(threadAwaitsAgent(merged.threads[0]), true);
  assert.strictEqual(threadIsAnswered(merged.threads[0]), false);
});

check('a thread is sent while the user spoke last, and answered once the agent has', () => {
  const sent = { author: 'user', body: 'q', ts: 10, turn: 1 };
  const store = { turn: 1, threads: [{ id: 't1', messages: [sent] }] };
  const fresh = mergeStoreWithJournal(store, []).threads[0];
  assert.deepStrictEqual([threadAwaitsAgent(fresh), threadIsAnswered(fresh)], [true, false]);
  const replied = mergeStoreWithJournal(store, [{ thread: 't1', body: 'Tightened it.', ts: 20 }]).threads[0];
  assert.deepStrictEqual([threadAwaitsAgent(replied), threadIsAnswered(replied)], [false, true]);
  // A follow-up sends it again.
  const followed = mergeStoreWithJournal(
    { turn: 2, threads: [{ id: 't1', messages: [sent, { author: 'user', body: 'more', ts: 30, turn: 2 }] }] },
    [{ thread: 't1', body: 'Tightened it.', ts: 20 }],
  ).threads[0];
  assert.deepStrictEqual([threadAwaitsAgent(followed), threadIsAnswered(followed)], [true, false]);
  // An unsent review draft has asked the agent nothing, and leaves an
  // answered thread answered.
  const draft = { author: 'user', body: 'draft', ts: 40 };
  assert.strictEqual(threadAwaitsAgent({ id: 't2', messages: [draft] }), false);
  const answeredThenDraft = mergeStoreWithJournal(
    { turn: 1, threads: [{ id: 't1', messages: [sent, draft] }] },
    [{ thread: 't1', body: 'Done.', ts: 20 }],
  ).threads[0];
  assert.deepStrictEqual([threadAwaitsAgent(answeredThenDraft), threadIsAnswered(answeredThenDraft)], [false, true]);
});

check('an old status in the journal is ignored', () => {
  const store = { turn: 1, threads: [{ id: 't1', messages: [{ author: 'user', body: 'q', ts: 10, turn: 1 }] }] };
  const merged = mergeStoreWithJournal(store, parseJournal('{"thread":"t1","status":"resolved","ts":20}')).threads[0];
  assert.strictEqual(merged.status, undefined);
  assert.strictEqual(threadAwaitsAgent(merged), true);
});

check('a sent edit is done with once the agent has replied, through any follow-up', () => {
  const store = { turn: 2, threads: [{ id: 't1', messages: [
    { author: 'user', body: '[Edit] original suggestion [/Edit]', ts: 10, turn: 1 },
    { author: 'user', body: 'refine the result', ts: 40, turn: 2 },
  ] }] };
  const refining = mergeStoreWithJournal(store, [{ thread: 't1', body: 'Done.', ts: 20 }]).threads[0];
  assert.strictEqual(threadHasBeenAnswered(refining), true);
  assert.strictEqual(threadAwaitsAgent(refining), true);
  assert.strictEqual(threadHasBeenAnswered(mergeStoreWithJournal(store, []).threads[0]), false);
});

check('threadHasAgentEvents is what seals a thread against Discard', () => {
  const events = parseJournal('{"thread":"t1","body":"looking"}');
  assert.strictEqual(threadHasAgentEvents(events, 't1'), true);
  assert.strictEqual(threadHasAgentEvents(events, 't2'), false);
  assert.strictEqual(threadHasAgentEvents([], 't1'), false);
});

check('an empty or missing journal merges to the store as-is', () => {
  const store = { turn: 2, threads: [{ id: 't1', messages: [] }] };
  assert.deepStrictEqual(mergeStoreWithJournal(store, []), store);
  assert.deepStrictEqual(mergeStoreWithJournal(store, parseJournal('')), store);
});

check('a thread taken to the terminal has a reply that says so, with or without words', () => {
  const sent = { author: 'user', body: 'per request or per session?', ts: 10, turn: 1 };
  const store = { turn: 1, threads: [{ id: 't1', ref: 14, messages: [sent] }] };
  const events = parseJournal([
    JSON.stringify({ thread: 't1', via: 'terminal', ts: 20, turn: 1 }),
    JSON.stringify({ thread: 't1', via: 'elsewhere', ts: 21 }), // not an action
  ].join('\n'));
  assert.strictEqual(events.length, 1);
  const there = mergeStoreWithJournal(store, events).threads[0];
  assert.deepStrictEqual(there.messages[1], { author: 'agent', body: '', ts: 20, via: 'terminal', turn: 1 });
  assert.strictEqual(threadIsAnswered(there), true, 'the agent has spoken; the rest is in the terminal');
  assert.strictEqual(there.ref, 14);
  // Words and the way there in one reply.
  const both = mergeStoreWithJournal(store, [{ thread: 't1', body: 'Two readings.', via: 'terminal', ts: 20 }]).threads[0];
  assert.deepStrictEqual([both.messages[1].body, both.messages[1].via], ['Two readings.', 'terminal']);
});

check('the repoints key moves with a repoint and with nothing else', () => {
  const reply = JSON.stringify({ thread: 't1', body: 'Reworded.', ts: 10 });
  const repoint = JSON.stringify({ thread: 't1', anchor: { snippet: 'the new wording' }, ts: 20 });
  assert.strictEqual(repointsKey(null), '');
  assert.strictEqual(repointsKey(reply), '');
  const one = repointsKey([reply, repoint].join('\n'));
  assert.ok(one);
  // A reply and a torn last line leave it where it was.
  assert.strictEqual(repointsKey([reply, repoint, JSON.stringify({ thread: 't1', body: 'Done.', ts: 30 }), '{"thread": "t1", "anch'].join('\n')), one);
  // A second repoint, or the same quote on another thread, moves it.
  assert.notStrictEqual(repointsKey([repoint, JSON.stringify({ thread: 't1', anchor: { snippet: 'again' }, ts: 40 })].join('\n')), one);
  assert.notStrictEqual(repointsKey(JSON.stringify({ thread: 't2', anchor: { snippet: 'the new wording' }, ts: 20 })), one);
});

// A reply that leads to the terminal, and whether what it leads to has been
// printed there. The user sent their word at 100 and the agent wrote the
// reply at 200, in work that began at 150.
const led = (messages = [], journal = []) => {
  const t = mergeStoreWithJournal({ threads: [{ id: 't1', ref: 14, messages }] }, journal.map((e) => ({ thread: 't1', ...e }))).threads[0];
  const vias = t.messages.filter((m) => m.via === 'terminal');
  return { t, via: vias[vias.length - 1], vias };
};
const asked = { author: 'user', body: 'Per request, or per session?', ts: 100, turn: 3 };

check('a passage is to come until the reference is printed, in either order', () => {
  const { t, via } = led([asked], [{ via: 'terminal', ts: 200, turn: 3 }]);
  assert.strictEqual(passageToCome(t, via, { workingSince: 150, arrivedAt: 0 }), true);
  assert.strictEqual(passageToCome(t, via, { workingSince: 150, arrivedAt: 260 }), false, 'printed after the reply');
  assert.strictEqual(passageToCome(t, via, { workingSince: 150, arrivedAt: 180 }), false, 'printed before the reply');
  assert.strictEqual(passageToCome(t, via, { workingSince: 150, arrivedAt: 100 }), false, 'in the same instant as the word');
});

check('a reference printed before the user sent their word is an earlier passage', () => {
  const { t, via } = led([asked], [{ via: 'terminal', ts: 200, turn: 3 }]);
  assert.strictEqual(passageToCome(t, via, { workingSince: 150, arrivedAt: 90 }), true);
});

check('nothing is to come once the agent stops, or from before its work began', () => {
  const { t, via } = led([asked], [{ via: 'terminal', ts: 200, turn: 3 }]);
  assert.strictEqual(passageToCome(t, via, { workingSince: 0, arrivedAt: 0 }), false, 'not at work');
  assert.strictEqual(passageToCome(t, via, { workingSince: 250, arrivedAt: 0 }), false, 'written in earlier work');
  assert.strictEqual(passageToCome(t, via), false, 'a window that knows nothing of its terminal');
});

check('another send does not touch it: the store\'s turn is not asked', () => {
  // A second thread sent while the first waits moves the store's turn on.
  const { t, via } = led([asked], [{ via: 'terminal', ts: 200, turn: 3 }]);
  assert.strictEqual(via.turn, 3);
  assert.strictEqual(passageToCome(t, via, { workingSince: 150, arrivedAt: 0 }), true);
});

check('a word added while the agent worked on the thread does not move what was asked', () => {
  // Printed at 180, between the two words; the reply at 200 answers both.
  const more = { author: 'user', body: 'And the default?', ts: 190, turn: 4 };
  const { t, via } = led([asked, more], [{ via: 'terminal', ts: 200, turn: 4 }]);
  assert.strictEqual(passageToCome(t, via, { workingSince: 150, arrivedAt: 180 }), false);
  // A draft the user has not sent is not what was asked.
  const draft = { author: 'user', body: 'Not sent.', ts: 50 };
  const second = led([draft, asked], [{ via: 'terminal', ts: 200, turn: 3 }]);
  assert.strictEqual(passageToCome(second.t, second.via, { workingSince: 150, arrivedAt: 60 }), true);
});

check('each reply on a thread waits for the passage after its own word', () => {
  // Asked at 100, answered in the terminal (printed at 260); asked again at
  // 300, and the reply at 400 waits for a reference printed since 300.
  const again = { author: 'user', body: 'And per tenant?', ts: 300, turn: 4 };
  const { t, vias } = led([asked, again], [{ via: 'terminal', ts: 200, turn: 3 }, { via: 'terminal', ts: 400, turn: 4 }]);
  assert.strictEqual(vias.length, 2);
  const known = { workingSince: 350, arrivedAt: 260 };
  assert.strictEqual(passageToCome(t, vias[0], known), false, 'the first, from earlier work');
  assert.strictEqual(passageToCome(t, vias[1], known), true, 'the second, still to come');
  assert.strictEqual(passageToCome(t, vias[1], { workingSince: 350, arrivedAt: 420 }), false);
});

check('only a reply that leads to the terminal waits for one', () => {
  const { t } = led([asked], [{ body: 'Per session.', ts: 200, turn: 3 }]);
  const said = t.messages[t.messages.length - 1];
  assert.strictEqual(passageToCome(t, said, { workingSince: 150, arrivedAt: 0 }), false);
  assert.strictEqual(passageToCome(t, t.messages[0], { workingSince: 50, arrivedAt: 0 }), false, 'the user\'s own word');
});

console.log(`agent-journal: ${passed} checks passed`);
