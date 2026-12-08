const assert = require('assert');
const {
  journalPathForStore,
  parseJournal,
  repointsKey,
  mergeStoreWithJournal,
  threadAwaitsAgent,
  threadHasBeenResolved,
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
    '{"thread":"t1","status":"resolved","ts":6}',
    '{"no_thread_key":true}',
    '{"thread":"t2"}',                      // names a thread but does nothing
    '{"thread":"t2","body":"half-writ',     // torn final line (interrupted append)
  ].join('\n');
  const events = parseJournal(text);
  assert.strictEqual(events.length, 2);
  assert.strictEqual(events[0].body, 'done');
  assert.strictEqual(events[1].status, 'resolved');
});

check('replies land as agent messages; status and anchor apply; unknown threads skip', () => {
  const store = {
    turn: 3,
    threads: [
      { id: 't1', anchor: { path: 'a.js', line: '4' }, anchor_status: 'lost',
        messages: [{ author: 'user', body: 'why?', ts: 10, turn: 3 }] },
    ],
  };
  const merged = mergeStoreWithJournal(store, [
    { thread: 't1', body: 'because', ts: 20, turn: 3 },
    { thread: 't1', status: 'resolved', ts: 21 },
    { thread: 't1', anchor: { line: '9' }, anchor_status: 'ok', ts: 22 },
    { thread: 'ghost', body: 'nobody home', ts: 23 },
  ]);
  const t = merged.threads[0];
  assert.strictEqual(t.messages.length, 2);
  assert.deepStrictEqual(t.messages[1], { author: 'agent', body: 'because', ts: 20, turn: 3 });
  assert.strictEqual(t.status, 'resolved');
  assert.strictEqual(t.anchor.line, '9');
  assert.strictEqual(t.anchor.path, 'a.js'); // anchor merge keeps untouched fields
  assert.strictEqual(t.anchor_status, 'ok');
  assert.strictEqual(merged.threads.length, 1);
  // The caller's store is never mutated — write paths keep the raw parts.
  assert.strictEqual(store.threads[0].messages.length, 1);
  assert.strictEqual(store.threads[0].status, undefined);
});

check('journal replies interleave with store follow-ups by ts', () => {
  // user → agent reply (journal) → user follow-up (store, later ts): the
  // reply must sit between the two user messages, not after them.
  const store = {
    threads: [{ id: 't1', messages: [
      { author: 'user', body: 'first', ts: 10 },
      { author: 'user', body: 'follow-up', ts: 30 },
    ] }],
  };
  const merged = mergeStoreWithJournal(store, [{ thread: 't1', body: 'reply', ts: 20 }]);
  assert.deepStrictEqual(merged.threads[0].messages.map((m) => m.body), ['first', 'reply', 'follow-up']);
  // …so the thread correctly reads as the user's word last.
  const last = merged.threads[0].messages[2];
  assert.strictEqual(last.author, 'user');
});

check('a user follow-up newer than the journal status takes it back; an older one stays answered', () => {
  const store = {
    threads: [
      { id: 'late-follow-up', messages: [
        { author: 'user', body: 'q', ts: 10 },
        { author: 'user', body: 'and another thing', ts: 40 },
      ] },
      { id: 'answered', messages: [{ author: 'user', body: 'q', ts: 10 }] },
    ],
  };
  const merged = mergeStoreWithJournal(store, [
    { thread: 'late-follow-up', body: 'done', ts: 20 },
    { thread: 'late-follow-up', status: 'resolved', ts: 21 },
    { thread: 'answered', body: 'done', ts: 50 },
    { thread: 'answered', status: 'resolved', ts: 51 },
  ]);
  assert.strictEqual(merged.threads[0].status, undefined);   // follow-up IS the reopen
  assert.strictEqual(merged.threads[1].status, 'resolved');  // resolution postdates the words
  // The status's time survives being taken back: what the agent had acted on.
  assert.strictEqual(merged.threads[0].status_ts, 21);
  assert.strictEqual(merged.threads[1].status_ts, 51);
});

check('the agent\'s reply to a follow-up leaves it reopened until its status', () => {
  const store = { threads: [{ id: 't1', messages: [
    { author: 'user', body: 'q', ts: 10 },
    { author: 'user', body: 'and another thing', ts: 40 },
  ] }] };
  const blocked = [{ thread: 't1', body: 'which thing?', status: 'open', ts: 20 }];
  assert.strictEqual(mergeStoreWithJournal(store, blocked).threads[0].status, undefined,
    'a follow-up takes back a blocked status too');
  const explained = blocked.concat([{ thread: 't1', body: 'Adding it now.', ts: 50 }]);
  assert.strictEqual(mergeStoreWithJournal(store, explained).threads[0].status, undefined,
    'the reply explains the edit to come');
  const done = explained.concat([{ thread: 't1', status: 'resolved', ts: 60 }]);
  assert.strictEqual(mergeStoreWithJournal(store, done).threads[0].status, 'resolved');
});

check('a status event without ts loses to any timestamped user words', () => {
  const store = {
    threads: [{ id: 't1', messages: [{ author: 'user', body: 'q', ts: 10 }] }],
  };
  const merged = mergeStoreWithJournal(store, [{ thread: 't1', status: 'resolved' }]);
  assert.strictEqual(merged.threads[0].status, undefined);
});

check('resolution history survives a refinement reopening the conversation', () => {
  const store = { threads: [{ id: 't1', messages: [
    { author: 'user', body: '[Edit] original suggestion [/Edit]', ts: 10, turn: 1 },
    { author: 'user', body: 'refine the result', ts: 40, turn: 2 },
  ] }] };
  const completed = [{ thread: 't1', body: 'Done.', status: 'resolved', ts: 20 }];
  const refining = mergeStoreWithJournal(store, completed).threads[0];
  assert.strictEqual(refining.status, undefined);
  assert.strictEqual(refining.resolved_ts, 20);
  assert.strictEqual(threadHasBeenResolved(refining), true);
  assert.strictEqual(threadAwaitsAgent(refining), true);
  assert.strictEqual(store.threads[0].resolved_ts, undefined, 'completion is derived, never written to the user store');
  const blockedAgain = mergeStoreWithJournal(store, completed.concat([
    { thread: 't1', body: 'Which refinement?', status: 'open', ts: 50 },
  ])).threads[0];
  assert.strictEqual(blockedAgain.status, 'open');
  assert.strictEqual(threadHasBeenResolved(blockedAgain), true);
  assert.strictEqual(threadHasBeenResolved(mergeStoreWithJournal(store, [
    { thread: 't1', body: 'Which original edit?', status: 'open', ts: 20 },
  ]).threads[0]), false, 'a blocked reply does not complete the original edit');
});

check('threadHasAgentEvents is what seals a thread against Discard', () => {
  const events = parseJournal('{"thread":"t1","body":"looking"}');
  assert.strictEqual(threadHasAgentEvents(events, 't1'), true);
  assert.strictEqual(threadHasAgentEvents(events, 't2'), false);
  assert.strictEqual(threadHasAgentEvents([], 't1'), false);
});

check('store threads carry no status field; the merge derives everything', () => {
  const store = {
    threads: [{ id: 't1', messages: [{ author: 'user', body: 'q', ts: 10 }] }],
  };
  const replied = mergeStoreWithJournal(store, [{ thread: 't1', body: 'a', ts: 20 }]);
  assert.strictEqual(replied.threads[0].status, undefined); // stays absent = open
  const closed = mergeStoreWithJournal(store, [{ thread: 't1', status: 'resolved', ts: 20 }]);
  assert.strictEqual(closed.threads[0].status, 'resolved');
  // Reopen by recency needs no store field either.
  const reopened = mergeStoreWithJournal(
    { threads: [{ id: 't1', messages: [
      { author: 'user', body: 'q', ts: 10 }, { author: 'user', body: 'more', ts: 40 },
    ] }] },
    [{ thread: 't1', status: 'resolved', ts: 20 }],
  );
  assert.strictEqual(reopened.threads[0].status, undefined);
});

check('an empty or missing journal merges to the store as-is', () => {
  const store = { turn: 2, threads: [{ id: 't1', messages: [] }] };
  assert.deepStrictEqual(mergeStoreWithJournal(store, []), store);
  assert.deepStrictEqual(mergeStoreWithJournal(store, parseJournal('')), store);
});

check('a thread waits on the agent until it sets a status on the user\'s sent word', () => {
  const sent = { author: 'user', body: 'q', ts: 10, turn: 1 };
  const store = { turn: 1, threads: [{ id: 't1', messages: [sent] }] };
  assert.strictEqual(threadAwaitsAgent(mergeStoreWithJournal(store, []).threads[0]), true);
  // A reply alone explains the edit to come: still the agent's.
  const replied = mergeStoreWithJournal(store, [{ thread: 't1', body: 'Tightening it.', ts: 20 }]);
  assert.strictEqual(threadAwaitsAgent(replied.threads[0]), true);
  const blocked = mergeStoreWithJournal(store, [{ thread: 't1', body: 'which one?', status: 'open', ts: 20 }]);
  assert.strictEqual(threadAwaitsAgent(blocked.threads[0]), false);
  const resolved = mergeStoreWithJournal(store, [{ thread: 't1', status: 'resolved', ts: 20 }]);
  assert.strictEqual(threadAwaitsAgent(resolved.threads[0]), false);
  // A follow-up after the resolve reopens it, waiting again.
  const followed = mergeStoreWithJournal(
    { turn: 2, threads: [{ id: 't1', messages: [sent, { author: 'user', body: 'more', ts: 30, turn: 2 }] }] },
    [{ thread: 't1', status: 'resolved', ts: 20 }],
  );
  assert.strictEqual(threadAwaitsAgent(followed.threads[0]), true);
  // An unsent review draft has asked the agent nothing.
  assert.strictEqual(threadAwaitsAgent({ id: 't2', messages: [{ author: 'user', body: 'draft', ts: 40 }] }), false);
});

check('a thread taken to the terminal has a message of the agent\'s that says so, with or without words', () => {
  const sent = { author: 'user', body: 'per request or per session?', ts: 10, turn: 1 };
  const store = { turn: 1, threads: [{ id: 't1', ref: 14, messages: [sent] }] };
  const events = parseJournal([
    JSON.stringify({ thread: 't1', via: 'terminal', status: 'open', ts: 20, turn: 1 }),
    JSON.stringify({ thread: 't1', via: 'elsewhere', ts: 21 }), // not an action
  ].join('\n'));
  assert.strictEqual(events.length, 1);
  const asked = mergeStoreWithJournal(store, events).threads[0];
  assert.deepStrictEqual(asked.messages[1], { author: 'agent', body: '', ts: 20, via: 'terminal', asked: true, turn: 1 });
  // Blocked on the user, there: the agent's turn on it is over.
  assert.strictEqual(asked.status, 'open');
  assert.strictEqual(threadAwaitsAgent(asked), false);
  assert.strictEqual(asked.ref, 14);
  // Settled: the outcome is an ordinary reply after it.
  const settled = mergeStoreWithJournal(store, events.concat([{ thread: 't1', body: 'Per session; applied.', status: 'resolved', ts: 30, turn: 1 }])).threads[0];
  assert.deepStrictEqual(settled.messages.map((m) => [m.body, m.via || '']), [[sent.body, ''], ['', 'terminal'], ['Per session; applied.', '']]);
  assert.strictEqual(settled.status, 'resolved');
  // Something shown there, with nothing asked: the way is on the reply, or
  // on the resolve, and neither blocks the thread.
  const shown = mergeStoreWithJournal(store, [
    { thread: 't1', body: 'Tightened it; the diff is there.', via: 'terminal', ts: 20, turn: 1 },
    { thread: 't1', status: 'resolved', ts: 21, turn: 1 },
  ]).threads[0];
  assert.deepStrictEqual(shown.messages[1], { author: 'agent', body: 'Tightened it; the diff is there.', ts: 20, via: 'terminal', turn: 1 });
  assert.strictEqual(shown.status, 'resolved');
  const shownOnly = mergeStoreWithJournal(store, [{ thread: 't1', via: 'terminal', status: 'resolved', ts: 20 }]).threads[0];
  assert.deepStrictEqual([shownOnly.messages[1].via, shownOnly.messages[1].asked, shownOnly.status], ['terminal', undefined, 'resolved']);
  // Words and the way there in one event.
  const both = mergeStoreWithJournal(store, [{ thread: 't1', body: 'Two readings.', via: 'terminal', status: 'open', ts: 20 }]).threads[0];
  assert.deepStrictEqual([both.messages[1].body, both.messages[1].via], ['Two readings.', 'terminal']);
});

check('the repoints key moves with a repoint and with nothing else', () => {
  const reply = JSON.stringify({ thread: 't1', body: 'Reworded.', ts: 10 });
  const repoint = JSON.stringify({ thread: 't1', anchor: { snippet: 'the new wording' }, ts: 20 });
  assert.strictEqual(repointsKey(null), '');
  assert.strictEqual(repointsKey(reply), '');
  const one = repointsKey([reply, repoint].join('\n'));
  assert.ok(one);
  // A reply, a status and a torn last line leave it where it was.
  assert.strictEqual(repointsKey([reply, repoint, JSON.stringify({ thread: 't1', status: 'resolved', ts: 30 }), '{"thread": "t1", "anch'].join('\n')), one);
  // A second repoint, or the same quote on another thread, moves it.
  assert.notStrictEqual(repointsKey([repoint, JSON.stringify({ thread: 't1', anchor: { snippet: 'again' }, ts: 40 })].join('\n')), one);
  assert.notStrictEqual(repointsKey(JSON.stringify({ thread: 't2', anchor: { snippet: 'the new wording' }, ts: 20 })), one);
});

console.log(`agent-journal: ${passed} checks passed`);
