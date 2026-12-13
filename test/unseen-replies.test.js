// The rule a message's `unseen_replies` follows (unseen-replies.js): a
// thread counts when it was sent to the agent and nothing the agent said
// after its last send had been shown by the time the message was begun, or
// something has been shown since.
const { createReplyShownClock, replyUnseenAt, unseenReplies } = require('../src/unseen-replies');

let passed = 0;
let failed = 0;
function check(name, ok, detail) {
  if (ok) { passed += 1; console.log(`PASS ${name}`); }
  else { failed += 1; console.log(`FAIL ${name}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`); }
}

let now = 0;
const clock = createReplyShownClock(() => now);
const user = (body, ts, turn) => ({ author: 'user', body, ts, ...(turn != null ? { turn } : {}) });
const agent = (body, ts) => ({ author: 'agent', body, ts });

const draft = { id: 'draft', messages: [user('not sent', 10)] };
check('a thread never sent is not waited on', !replyUnseenAt(draft, 100, clock));

const waiting = { id: 'waiting', messages: [user('q', 10, 1)] };
check('a sent thread with no reply counts', replyUnseenAt(waiting, 100, clock));

const answered = { id: 'answered', messages: [user('q', 10, 1), agent('a', 20)] };
now = 50;
clock.note({ threads: [answered] });
check('a reply shown before the message was begun does not count', !replyUnseenAt(answered, 60, clock));
check('a reply shown after it was begun counts', replyUnseenAt(answered, 40, clock));

now = 80;
answered.messages.push(agent('more', 70));
clock.note({ threads: [answered] });
check('a second reply shown since it was begun counts', replyUnseenAt(answered, 60, clock));
check('a reply is shown once: noting it again keeps its first time', (clock.note({ threads: [answered] }), !replyUnseenAt(answered, 90, clock)));

const followedUp = { id: 'followedUp', messages: [user('q', 10, 1), agent('a', 20), user('and?', 30, 2)] };
now = 50;
clock.note({ threads: [followedUp] });
check('a follow-up sent after the last reply waits again', replyUnseenAt(followedUp, 60, clock));

check('no begin time stamps nothing', !replyUnseenAt(waiting, undefined, clock));

const all = [draft, waiting, answered, followedUp];
const onBlock = (t) => t.id === 'waiting' || t.id === 'answered';
check('only threads on the block are named', JSON.stringify(unseenReplies(all, 60, clock, onBlock)) === '["waiting","answered"]',
  unseenReplies(all, 60, clock, onBlock));
check('a reply\'s own thread is named wherever it is',
  JSON.stringify(unseenReplies(all, 60, clock, () => false, 'followedUp')) === '["followedUp"]');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
