// Tests for src/sent-words.js: the user's words in a comment send.

const assert = require('assert');
const { threadSendWords, threadSendPassage, terminalCommentWords, editResultText } = require('../src/sent-words');

let testsPassed = 0;
let testsFailed = 0;

function test(name, fn) {
  try {
    fn();
    testsPassed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    testsFailed++;
    console.log(`  ✗ ${name}`);
    console.log(`      ${err.message}`);
  }
}

const user = (body, turn) => ({ author: 'user', body, ts: 1, ...(turn ? { turn } : {}) });
const agent = (body) => ({ author: 'agent', body, ts: 2, turn: 1 });
const HEADING_EDIT = '[Edit]\n# <del>Copy a doc into a message</del><ins> Smart copy</ins>\n[/Edit]';

console.log('sent-words');

test('a comment gives its words', () => {
  assert.strictEqual(threadSendWords([{ messages: [user('this paragraph seems too detailed')] }]),
    'this paragraph seems too detailed');
});

test('an edit with a note gives the note', () => {
  assert.strictEqual(threadSendWords([{ messages: [user(HEADING_EDIT), user('This doc should be about all copy.')] }]),
    'This doc should be about all copy.');
});

test('an edit with no note has no words, and gives its passage after the edit, without the heading marker', () => {
  assert.strictEqual(threadSendWords([{ messages: [user(HEADING_EDIT)] }]), '');
  assert.strictEqual(threadSendPassage([{ messages: [user('a comment'), user(HEADING_EDIT)] }]), 'Smart copy');
  assert.strictEqual(threadSendPassage([{ messages: [user('a comment'), user(HEADING_EDIT, 1)] }]), '');
});

test('a comment later in the batch is preferred over an edit with no note', () => {
  assert.strictEqual(threadSendWords([
    { messages: [user(HEADING_EDIT)] },
    { messages: [user('also say it does rich text')] },
  ]), 'also say it does rich text');
});

test('a follow-up gives the reply, not what went before it', () => {
  assert.strictEqual(threadSendWords([{
    messages: [user('first ask', 1), agent('done'), user('not quite: keep the table')],
  }]), 'not quite: keep the table');
});

test('a batch with nothing unsent gives nothing', () => {
  assert.strictEqual(threadSendWords([{ messages: [user('sent before', 1), agent('ok')] }]), '');
  assert.strictEqual(threadSendWords([]), '');
});

test('an edit passage drops what was struck and keeps what was put in', () => {
  assert.strictEqual(editResultText('[Edit]\nso nothing<ins> needs to be</ins> <del>is</del> retyped\n[/Edit]'),
    'so nothing needs to be retyped');
});

test('a line edit keeps its context and new lines', () => {
  assert.strictEqual(editResultText('[Edit]\n  const a = 1;\n- old();\n+ next();\n[/Edit]'), 'const a = 1; next();');
});

test('a terminal comment gives the words of its first comment block', () => {
  const message = [
    'My selection and comment on terminal output:',
    '...',
    '[selected]  2. README.md:120 still describes the old page.[/selected]',
    '[Comment on selection]',
    'yes, all 3. but keep the readme one short',
    '[/Comment]',
    '...',
  ].join('\n');
  assert.strictEqual(terminalCommentWords(message), 'yes, all 3. but keep the readme one short');
});

test('a line comment and a numbered selection comment are read too', () => {
  assert.strictEqual(terminalCommentWords('x\n[Comment]\nwhy this?\n[/Comment]'), 'why this?');
  assert.strictEqual(terminalCommentWords('x\n[Comment on selection 2]\nand this\n[/Comment]'), 'and this');
  assert.strictEqual(terminalCommentWords('no comment here'), '');
});

console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
process.exit(testsFailed > 0 ? 1 : 0);
