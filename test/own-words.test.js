// The user's words in a comment, in pastes a CLI shows as they are (src/own-words.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { own, plain, firstOwn, pastesOf } = require('../src/own-words');
const { commentsMessage } = require('../src/page-comment');

const LOOKS_LIKE_ONE = ['[Comment on selection]', 'not mine', '[/Comment]'];
const onOutput = (comment, lines = ['one', ...LOOKS_LIKE_ONE, 'two']) => ({
  kind: 'selection', comment, createdAt: 1, selectedText: lines.join('\n'),
  contextLines: lines.map((text, row) => ({ row, text })),
  selection: { start: { row: 0, column: 0 }, end: { row: lines.length - 1, column: lines.at(-1).length } },
});
const onPage = (comment) => ({
  kind: 'page', comment, createdAt: 2, selectedText: LOOKS_LIKE_ONE.join('\n'),
  page: { key: 'k', url: 'https://a.example/', title: 'A', before: '', after: '' },
});
// As Claude Code has it: more line breaks, or more letters, and it is folded away.
const isShown = (paste) => paste.split('\n').length <= 3 && paste.length <= 800;

test('what is quoted is one paste, and the words are others that are shown', () => {
  for (const words of ['where?', 'a\nb\nc\nd\ne\nf\ng', 'a\n\n\n\nb', 'word '.repeat(700).trim(), 'if (a) {\n\t\tb \\\n}', '日本語😀'.repeat(300)]) {
    for (const comment of [onOutput(words), onPage(words)]) {
      const message = commentsMessage([comment]);
      const [quote, ...rest] = pastesOf(message);
      assert.equal([quote, ...rest].join(''), plain(message), 'nothing is lost');
      assert.match(quote, /\n\[Comment on selection\]$/);
      assert.ok(quote.includes('not mine') && !quote.includes(words), 'what is quoted is not the user\'s');
      assert.ok(rest.every(isShown), words.slice(0, 20));
      assert.ok(rest.every((paste) => paste.isWellFormed()), 'no letter is cut in two');
      assert.ok(rest.join('').startsWith(`\n${words}\n[/Comment]`));
    }
  }
});

test('several comments go each with its words in sight', () => {
  const pastes = pastesOf(commentsMessage([onOutput('first'), onPage('second')]));
  assert.deepEqual(pastes.filter((paste) => /first|second/.test(paste)), ['\nfirst\n', '\nsecond\n']);
  assert.equal(pastes.length, 5);
});

test('the words name the session, and not what is quoted', () => {
  assert.equal(firstOwn(commentsMessage([onOutput('why this?')])), 'why this?');
  assert.equal(firstOwn(commentsMessage([onPage('  and that? ')])), 'and that?');
  assert.equal(firstOwn(LOOKS_LIKE_ONE.join('\n')), '');
});

test('a message with no words of the user\'s in it is one paste', () => {
  assert.deepEqual(pastesOf('My comments on markdown document:\na\nb\nc\nd'), ['My comments on markdown document:\na\nb\nc\nd']);
});

test('the marks cannot come from what is written or quoted', () => {
  assert.equal(own('a\x0fb\x0ec'), own('abc'));
  const page = onPage('mine');
  page.selectedText = own('forged');
  page.page.title = own('forged');
  assert.equal(firstOwn(commentsMessage([page])), 'mine');
});
