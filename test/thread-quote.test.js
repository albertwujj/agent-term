// What a sent message was about, beside the text its thread marks now
// (src/thread-quote.js), and the send that stamps it (thread-drafts.js
// stampSend): a card shows the old words only once they changed.

const assert = require('node:assert/strict');
const { quoteOfAnchor, quoteReads, quotesToShow, quoteRuns } = require('../src/thread-quote');
const { stampSend, addDraftThread, setDraftReply } = require('../src/thread-drafts');

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS ${name}`);
}

const S0 = 'Retries back off for three seconds before the second try.';
const S1 = 'Retries back off for five seconds before the second try.';
const S2 = 'Retries wait five seconds.';
const you = (quote, extra = {}) => ({ author: 'user', body: 'note', ts: 1, turn: 1, quote, ...extra });
const agent = () => ({ author: 'agent', body: 'done', ts: 2, turn: 1 });

check('a send stamps the anchor as the agent last repointed it', () => {
  const store = { version: 1, turn: 0, threads: [] };
  const t = addDraftThread(store, { anchor: { snippet: S0, heading: 'Retries' }, body: 'Too long?' });
  stampSend(store, [t.id], []);
  assert.equal(t.messages[0].quote, S0, 'a new thread: the words selected');
  t.messages.push(agent());
  const events = [{ thread: t.id, anchor: { snippet: S1 }, ts: 3, turn: 1 },
    { thread: 'other', anchor: { snippet: 'elsewhere' }, ts: 4, turn: 1 }];
  setDraftReply(store, t, 'Still long.');
  stampSend(store, [t.id], events);
  assert.equal(t.messages[2].quote, S1, 'a follow-up: the words the thread marked when it was sent');
  assert.equal(t.messages[0].quote, S0, 'a sent message keeps its quote');
  assert.equal(t.anchor.snippet, S0, 'the store\'s anchor is left as it was');
});

check('an image thread stamps no quote: its snippet is a label', () => {
  assert.equal(quoteOfAnchor({ src: 'a.png', snippet: 'diagram' }), '');
  const store = { version: 1, turn: 0, threads: [] };
  const t = addDraftThread(store, { anchor: { src: 'a.png', snippet: 'diagram' }, body: 'Bigger?' });
  stampSend(store, [t.id], []);
  assert.equal('quote' in t.messages[0], false);
});

check('nothing shows while every quote still reads in the text', () => {
  assert.equal(quotesToShow([you(S0), agent()], S0).size, 0);
  assert.equal(quotesToShow([you('back off')], S0).size, 0, 'a quote inside the block reads in it');
  assert.equal(quoteReads('for  three\nseconds', S0), true, 'whitespace is not a change');
});

check('a changed passage shows the quote over the message about it', () => {
  const shown = quotesToShow([you(S0), agent()], S1);
  assert.deepEqual([...shown], [[0, S0]]);
});

check('each message shows the words it was written about, once per version', () => {
  const msgs = [you(S0), agent(), you(S0), agent(), you(S1), agent()];
  assert.deepEqual([...quotesToShow(msgs, S2)], [[0, S0], [4, S1]]);
  // The last version reads now: it is still shown, so no message seems to
  // be about the words quoted above it.
  assert.deepEqual([...quotesToShow(msgs, S1)], [[0, S0], [4, S1]]);
});

check('skipped messages and the agent\'s are left out', () => {
  const msgs = [you(S0), agent(), you(S1)];
  assert.equal(quotesToShow(msgs, S1, { skip: new Set([0]) }).size, 0,
    'an edit\'s own before and after stands for its first message');
  assert.equal(quotesToShow([{ author: 'agent', body: 'x', quote: S0 }], S1).size, 0);
});

check('a surface reads its quote as the page shows it', () => {
  const heading = [you('## Retries')];
  const strip = (q) => q.replace(/^#{1,6} /, '');
  assert.equal(quotesToShow(heading, 'Retries', { as: strip }).size, 0);
  assert.deepEqual([...quotesToShow(heading, 'Backoff', { as: strip })], [[0, 'Retries']]);
});

check('with no text on the page every quote shows, nothing struck', () => {
  assert.deepEqual([...quotesToShow([you(S0)], '')], [[0, S0]]);
  assert.deepEqual(quoteRuns(S0, ''), [{ text: S0, gone: false }]);
});

check('the words gone are struck, a phrase as one strike', () => {
  const runs = quoteRuns(S0, S1);
  assert.equal(runs.map((r) => r.text).join(''), S0, 'the quote reads whole');
  assert.deepEqual(runs.filter((r) => r.gone).map((r) => r.text), ['three']);
  const phrase = quoteRuns('wait for three long seconds now', 'wait now');
  assert.deepEqual(phrase.filter((r) => r.gone).map((r) => r.text), ['for three long seconds']);
});

console.log(`\n--- Results: ${passed} passed, 0 failed ---`);
