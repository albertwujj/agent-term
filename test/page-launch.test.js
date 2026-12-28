// A session started on a web page (src/page-launch.js): what the shell gets is one
// quoted string, whatever the page's title is.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { pageToStart, startFolders, shortFolder, pageLaunch } = require('../src/page-launch');
const { launchOptions, detectCli } = require('../src/cli-detect');
const { aiCliLaunchCommand } = require('../src/ai-title');

const url = 'https://example.com/acme/app/pull/12';
const start = (page) => pageLaunch(pageToStart({ cli: 'claude', url, title: 'Fix the parser', ...page }));

test('Claude Code has the page in its prompt, and an address what is typed next cannot run into; Codex is asked to wait', () => {
  assert.deepEqual(start({}), { line: `claude --prefill 'Web page ${url} "Fix the parser":'`, words: 'Fix the parser', sent: false });
  assert.deepEqual(start({ cli: 'codex' }), {
    line: `codex 'This session is about the web page ${url} "Fix the parser" - wait for what I ask about it.'`, words: 'Fix the parser', sent: true,
  });
  assert.equal(start({ title: '' }).line, `claude --prefill 'Web page ${url} :'`);
  assert.equal(start({ title: url }).words, url, 'a page still loading has its address for a title');
});

test('only a web page, and only a CLI this is for', () => {
  for (const page of [{ cli: 'rm -rf', url }, { cli: 'copilot', url }, { url }]) assert.equal(pageToStart(page), null);
  assert.equal(pageToStart(), null);
  assert.deepEqual(pageToStart({ cli: 'codex', url, title: 'A', tab: 12 }), { cli: 'codex', url, title: 'A', tab: 12, folder: null });
  assert.equal(pageToStart({ cli: 'claude', url: 'https://me:secret@example.com/a' }).url, 'https://example.com/a');
});

test('a tab with no web page starts the CLI on nothing', () => {
  for (const there of [undefined, 'chrome://newtab/', 'file:///etc/passwd', `https://example.com/${'a'.repeat(3000)}`]) {
    assert.deepEqual(pageToStart({ cli: 'codex', url: there, title: 'New Tab', tab: '7; ls' }), { cli: 'codex', url: null, title: '', tab: null, folder: null });
    assert.deepEqual(start({ url: there }), { line: 'claude', words: '', sent: false });
  }
});

const HOSTILE = [
  `'; touch /tmp/owned; '`, `\\'; touch owned; \\'`, '$(touch owned) `touch owned` ${HOME} !! !touch', 'a\r\ntouch owned\r', '\x1b[201~\x15touch owned\r',
  'tab\there \x03 \x04 \x7f', '"; touch owned; "', '\u202Eevil\u2066 zero\u200Bwidth', '/exit', '!ls', '@/etc/passwd and @.env', '--resume', '　wide　space',
];
test('a title is text to the shell and to the CLI, whatever it says', () => {
  for (const title of HOSTILE) {
    for (const cli of ['claude', 'codex']) {
      const { line, words } = start({ cli, title });
      assert.doesNotMatch(line, /[\p{C}\\@]/u, title);
      assert.equal(line.split("'").length, 3, title);
      const args = JSON.parse(execFileSync('/bin/sh', ['-c', line.replace(/^\w+/, '"$NODE" -e "console.log(JSON.stringify(process.argv.slice(1)))" --')], {
        env: { ...process.env, NODE: process.execPath }, encoding: 'utf8',
      }));
      assert.equal(args.length, cli === 'claude' ? 2 : 1, title);
      assert.match(args.at(-1), cli === 'claude' ? /^Web page .*pull\/12 .*:$/ : /^This session is about .* about it\.$/);
      assert.ok(args.at(-1).includes(words), title);
    }
  }
  const { line } = start({ url: `https://example.com/a'b?q=\\'#'\\'; touch owned` });
  assert.equal(line.split("'").length, 3);
  assert.doesNotMatch(line, /\\/);
});

test('a long title is cut between letters', () => {
  const { words } = start({ title: '😀'.repeat(200) });
  assert.equal(words, `${'😀'.repeat(120)}…`);
});

test('the line is a launch of its CLI, with no option of the user\'s in it', () => {
  for (const cli of ['claude', 'codex']) {
    const line = aiCliLaunchCommand(start({ cli, title: 'Use codex --model x; claude -c' }).line);
    assert.equal(detectCli(line), cli);
    assert.deepEqual(launchOptions(line), []);
  }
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
