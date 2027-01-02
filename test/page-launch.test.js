// A session started on a web page (src/page-launch.js): the line for its CLI's prompt is
// plain text on one row, whatever the page's title is.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pageToStart, startFolders, shortFolder, pageLine } = require('../src/page-launch');
const { own, pastesOf } = require('../src/own-words');

const url = 'https://example.com/acme/app/pull/12';
const lineOf = (page) => pageLine(pageToStart({ cli: 'claude', url, title: 'Fix the parser', ...page }));

test('the line names the page, for the user to go on from', () => {
  for (const cli of ['claude', 'codex']) assert.equal(lineOf({ cli }), `Web page ${url} "Fix the parser":`);
  for (const title of ['', url]) assert.equal(lineOf({ title }), `Web page ${url}:`); // one still loading has its address for a title
});

test('only a web page, and only a CLI this is for', () => {
  for (const page of [{ cli: 'rm -rf', url }, { cli: 'copilot', url }, { url }]) assert.equal(pageToStart(page), null);
  assert.equal(pageToStart(), null);
  assert.deepEqual(pageToStart({ cli: 'codex', url, title: 'A', tab: 12 }), { cli: 'codex', url, title: 'A', tab: 12, folder: null });
  assert.equal(pageToStart({ cli: 'claude', url: 'https://me:secret@example.com/a' }).url, 'https://example.com/a');
});

test('a tab with no web page has no line', () => {
  for (const there of [undefined, 'chrome://newtab/', 'file:///etc/passwd', `https://example.com/${'a'.repeat(3000)}`]) {
    assert.deepEqual(pageToStart({ cli: 'codex', url: there, title: 'New Tab', tab: '7; ls' }), { cli: 'codex', url: null, title: '', tab: null, folder: null });
    assert.equal(lineOf({ url: there }), null);
  }
});

const HOSTILE = [
  'a\r\ntouch owned\r', '\x1b[201~\x15touch owned\r', 'tab\there \x03 \x04 \x7f \x0e \x0f', '"; touch owned; "',
  '\u202Eevil\u2066 zero\u200Bwidth', '/exit', '!ls', '@/etc/passwd and @.env', '　wide　space',
];
test('a title is text in the prompt, whatever it says', () => {
  for (const title of HOSTILE) {
    const line = lineOf({ title });
    assert.doesNotMatch(line, /\p{C}|(^|\s)@/u, title);
    assert.match(line, /^Web page https:\/\/example\.com\/acme\/app\/pull\/12 "[^"]+":$/, title);
  }
  assert.equal(lineOf({ title: 'Move @acme/parser out of @.env' }), `Web page ${url} "Move \\@acme/parser out of \\@.env":`);
  assert.equal(lineOf({ title: "The parser's `end` is C:\\temp" }), `Web page ${url} "The parser's \`end\` is C:\\temp":`, 'and reads as it is');
  assert.doesNotMatch(lineOf({ url: 'https://example.com/a\x1b[201~\r"b"?q=\x15' }).split(' "Fix')[0], /[\p{C}"]/u);
});

test('the longest is in pieces that a CLI shows, with the cursor under it', () => {
  const line = lineOf({ url: `https://example.com/${'a'.repeat(1900)}`, title: 'b'.repeat(200) });
  const pieces = pastesOf(own(`${line}\n`));
  assert.equal(pieces.join(''), `${line}\n`);
  assert.ok(pieces.every((one) => one.length <= 500));
  assert.deepEqual(pastesOf(own(`${lineOf()}\n`)), [`${lineOf()}\n`]);
});

test('a long title is cut between letters', () => {
  const { title } = pageToStart({ cli: 'claude', url, title: '😀'.repeat(200) });
  assert.equal(title, `${'😀'.repeat(120)}…`);
});

test('the folders offered: where it starts without a choice, then those of the windows, each once', () => {
  const windows = [{ cwd: '/a/tables' }, { cwd: '/a/parser' }, { cwd: '/a/old', shell: '/a/tables' }, { cwd: null }];
  assert.deepEqual(startFolders({ startsIn: '/a/parser' }, windows), ['/a/parser', '/a/tables']);
  assert.deepEqual(startFolders({ shell: '/a/notes', startsIn: '/a/notes' }, windows), ['/a/notes', '/a/tables', '/a/parser']);
  assert.deepEqual(startFolders({ cwd: '/a/tables', startsIn: '/a/parser' }, []), ['/a/parser'], 'with none in sight');
  assert.deepEqual(startFolders(undefined, []), []);
  const chosen = (folder) => pageToStart({ cli: 'claude', url, folder }).folder;
  assert.deepEqual(['/a/parser', 'parser', ['/a'], ''].map(chosen), ['/a/parser', null, null, null]);
});

test('a folder is shown from the user\'s own', () => {
  const shown = (folder) => shortFolder(folder, '/Users/me');
  assert.deepEqual(['/Users/me/app', '/Users/me', '/Users/mean/app', '/srv/app'].map(shown), ['~/app', '~', '/Users/mean/app', '/srv/app']);
  assert.equal(shortFolder('/home/me/app', null), '/home/me/app');
});
