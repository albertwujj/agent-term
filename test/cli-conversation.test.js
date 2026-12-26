// Tests for src/cli-conversation.js: reading the probes' output, the resume
// rule, and the probe scripts themselves against real processes: one holding
// a Cursor chat store open, and ones with a Claude Code session record.

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const {
  cursorChatScript,
  readCursorChat,
  claudeRecordScript,
  readClaudeRecord,
  readClaudeUnderway,
  codexThreadScript,
  readCodexThread,
  conversationProbe,
  resumeLaunch,
  sameConversation,
} = require('../src/cli-conversation');

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`PASS ${name}`);
}

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
const CHAT = 'e9a5cddb-0e7d-454c-bf8f-9f1cd6c56270';
const line = (store, cwd, meta) => `chat\t${store}\t${cwd}\t${meta}`;
const storeFor = (dir, id = CHAT) => `/home/u/.cursor/chats/${md5(dir)}/${id}/store.db`;

(async () => {
  await check('a held chat resumes from the cwd its meta.json names', () => {
    // Real probe output for a session on 2026-11-06 that had moved to this
    // chat with the CLI's own /resume.
    const out = line('/home/developer/.cursor/chats/d0ba9f16d111d9e97fd03955430d5cde/' + CHAT + '/store.db',
      '/home/developer/primary',
      '{"schemaVersion":1,"createdAtMs":1793979798199,"hasConversation":true,"updatedAtMs":1793980976981,"cwd":"/home/developer/primary"}') + '\n';
    assert.deepStrictEqual(readCursorChat(out, md5), { id: CHAT, dir: '/home/developer/primary' });
  });

  await check('only a directory whose md5 names the bucket is taken', () => {
    // An old chat has no cwd in its meta.json: the agent's cwd stands in.
    assert.deepStrictEqual(readCursorChat(line(storeFor('/w/a'), '/w/a', '{"schemaVersion":1}'), md5),
      { id: CHAT, dir: '/w/a' });
    // A chat the CLI's own /resume opened from another workspace resumes
    // from that workspace, which its meta.json names, not the agent's cwd.
    assert.deepStrictEqual(readCursorChat(line(storeFor('/w/b'), '/w/a', '{"cwd":"/w/b"}'), md5),
      { id: CHAT, dir: '/w/b' });
    // Neither names it: resuming by id from either would open an empty chat.
    assert.deepStrictEqual(readCursorChat(line(storeFor('/w/c'), '/w/a', '{"cwd":"/w/b"}'), md5), { id: null });
    assert.deepStrictEqual(readCursorChat(line(storeFor('/w/c'), '', ''), md5), { id: null });
  });

  await check('two chats at once cannot be told apart; one chat seen twice is one', () => {
    const other = '0d96eecd-5e1d-47ba-adf1-545fd873f436';
    const two = [line(storeFor('/w/a'), '/w/a', ''), line(storeFor('/w/a', other), '/w/a', '')].join('\n');
    assert.deepStrictEqual(readCursorChat(two, md5), { id: null });
    const same = [line(storeFor('/w/a'), '/w/a', ''), line(storeFor('/w/a'), '/w/a', '')].join('\r\n');
    assert.deepStrictEqual(readCursorChat(same, md5), { id: CHAT, dir: '/w/a' });
  });

  await check('nothing held, or nothing but noise, is no answer', () => {
    assert.strictEqual(readCursorChat('', md5), null);
    assert.strictEqual(readCursorChat('Welcome to Ubuntu\nchat\t/home/u/notes/store.db\t/w\t\n', md5), null);
  });

  await check('resumeLaunch: a Cursor, Claude or Codex session with a recorded conversation, else the dialog', () => {
    const conversation = { id: CHAT, dir: '/home/u/repo' };
    assert.deepStrictEqual(resumeLaunch({ cli: 'agent', conversation }),
      { cwd: '/home/u/repo', args: ['--resume', CHAT] });
    assert.deepStrictEqual(resumeLaunch({ cli: 'claude', conversation }),
      { cwd: '/home/u/repo', args: ['--resume', CHAT] });
    assert.deepStrictEqual(resumeLaunch({ cli: 'codex', conversation }),
      { cwd: '/home/u/repo', args: ['resume', CHAT] });
    assert.strictEqual(resumeLaunch({ cli: 'copilot', conversation }), null);
    assert.strictEqual(resumeLaunch({ cli: 'agent', conversation: null }), null);
    assert.strictEqual(resumeLaunch({ cli: 'agent' }), null);
    assert.strictEqual(resumeLaunch({ cli: 'agent', conversation: { id: 'x; rm -rf ~', dir: '/w' } }), null);
    assert.strictEqual(resumeLaunch({ cli: 'agent', conversation: { id: CHAT, dir: 'relative' } }), null);
    assert.strictEqual(resumeLaunch(null), null);
  });

  await check('a Claude record names the session on screen and the directory it runs in', () => {
    // Real record (trimmed) of a Claude Code 2.1.319 session on 2026-11-06.
    const rec = '{"pid":3503872,"sessionId":"0cf37dde-178d-4396-9d8a-06aa40218778","cwd":"/home/developer/agent-term-debug",'
      + '"startedAt":1793985107291,"version":"2.1.319","kind":"interactive","entrypoint":"cli","status":"busy"}';
    assert.deepStrictEqual(readClaudeRecord(`Welcome to Ubuntu\nclaude\t${rec}\n`),
      { id: '0cf37dde-178d-4396-9d8a-06aa40218778', dir: '/home/developer/agent-term-debug' });
  });

  await check('a Claude record says what would end with it', () => {
    const record = (status, extra = {}) => 'claude\t' + JSON.stringify({ sessionId: CHAT, cwd: '/w', status, ...extra });
    assert.strictEqual(readClaudeUnderway(record('idle')), null);
    assert.strictEqual(readClaudeUnderway(record('shell')), 'command'); // idle, a command in the background
    assert.strictEqual(readClaudeUnderway(record('busy')), 'work');
    assert.strictEqual(readClaudeUnderway(record('something newer')), 'work');
    assert.strictEqual(readClaudeUnderway(record(undefined)), null);
    assert.strictEqual(readClaudeUnderway([record('shell'), record('busy')].join('\n')), 'work');
    assert.strictEqual(readClaudeUnderway(record('busy', { kind: 'print' })), null); // a tool of the agent's
    assert.strictEqual(readClaudeUnderway(null), null); // the probe told nothing
  });

  await check('Claude: only interactive sessions count, and two of them cannot be told apart', () => {
    const record = (sessionId, extra = {}) => 'claude\t' + JSON.stringify({ sessionId, cwd: '/w', ...extra });
    const other = '0d96eecd-5e1d-47ba-adf1-545fd873f436';
    // A `claude -p` the agent runs as a tool is a descendant too.
    assert.deepStrictEqual(readClaudeRecord([record(CHAT, { kind: 'interactive' }), record(other, { kind: 'print' })].join('\n')),
      { id: CHAT, dir: '/w' });
    // An older record without kind counts as interactive.
    assert.deepStrictEqual(readClaudeRecord(record(CHAT)), { id: CHAT, dir: '/w' });
    assert.deepStrictEqual(readClaudeRecord([record(CHAT), record(other)].join('\n')), { id: null });
    assert.deepStrictEqual(readClaudeRecord([record(CHAT), record(CHAT)].join('\r\n')), { id: CHAT, dir: '/w' });
    // No usable directory: the id alone would resume from wherever the shell is.
    assert.deepStrictEqual(readClaudeRecord(record(CHAT, { cwd: 'relative' })), { id: null });
    assert.strictEqual(readClaudeRecord(record('not-a-uuid')), null);
    assert.strictEqual(readClaudeRecord('claude\t{not json\n'), null);
    assert.strictEqual(readClaudeRecord(''), null);
  });

  await check('Codex lookup: the named thread in the session\'s directory, else the only one anywhere', () => {
    const A = '01a1b21a-2714-77f3-bdb7-0eb1a0a5b5d6';
    const B = '01a0d986-d8d8-7a11-81ef-277863951c88';
    const row = (id, cwd) => `codexdb\t${id}\t${cwd}`;
    assert.deepStrictEqual(readCodexThread(row(A, '/w/repo'), '/w/repo'), { id: A, dir: '/w/repo' });
    // A thread of that name in this directory wins over one elsewhere.
    assert.deepStrictEqual(readCodexThread([row(B, '/w/other'), row(A, '/w/repo')].join('\n'), '/w/repo'), { id: A, dir: '/w/repo' });
    // None here: the only one anywhere, resumed from its own directory.
    assert.deepStrictEqual(readCodexThread(row(B, '/w/other'), '/w/repo'), { id: B, dir: '/w/other' });
    // Two candidates either way cannot be told apart.
    assert.deepStrictEqual(readCodexThread([row(A, '/w/repo'), row(B, '/w/repo')].join('\n'), '/w/repo'), { id: null });
    assert.deepStrictEqual(readCodexThread([row(A, '/w/x'), row(B, '/w/y')].join('\n'), '/w/repo'), { id: null });
    assert.strictEqual(readCodexThread('', '/w/repo'), null);
    assert.strictEqual(readCodexThread('codexdb\tnot-a-uuid\t/w/repo', '/w/repo'), null);
  });

  await check('Codex lookup: a name just read off the title picks the thread Codex just updated', () => {
    const A = '01a1b276-df21-7481-b370-33e6093c7dc8';
    const B = '01a1b278-7b06-7883-8aee-b45438a6d7b3';
    const row = (id, age) => `codexdb\t${id}\t/w/repo\t${age}`;
    // Codex named two threads alike ("Reply PONG"); the live one was updated seconds ago.
    const two = [row(A, 3600), row(B, 4)].join('\n');
    assert.deepStrictEqual(readCodexThread(two, '/w/repo', { live: true }), { id: B, dir: '/w/repo' });
    // At a pick the name is old news: recency says nothing.
    assert.deepStrictEqual(readCodexThread(two, '/w/repo'), { id: null });
    // Both recent, or no age at all: still two candidates.
    assert.deepStrictEqual(readCodexThread([row(A, 30), row(B, 4)].join('\n'), '/w/repo', { live: true }), { id: null });
    assert.deepStrictEqual(readCodexThread([row(A, ''), row(B, '')].join('\n'), '/w/repo', { live: true }), { id: null });
  });

  await check('conversationProbe: Cursor and Claude, nothing else', () => {
    assert.strictEqual(conversationProbe('agent').script, cursorChatScript);
    assert.strictEqual(conversationProbe('claude').read, readClaudeRecord);
    for (const cli of ['codex', 'copilot', null, undefined, 'constructor', '__proto__']) {
      assert.strictEqual(conversationProbe(cli), null, String(cli));
    }
  });

  await check('sameConversation: a cleared record is the same as none', () => {
    assert.ok(sameConversation(null, { id: null }));
    assert.ok(sameConversation({ id: CHAT, dir: '/a' }, { id: CHAT, dir: '/a' }));
    assert.ok(!sameConversation({ id: CHAT, dir: '/a' }, { id: CHAT, dir: '/b' }));
    assert.ok(!sameConversation({ id: CHAT, dir: '/a' }, null));
  });

  let python = true;
  try { execFileSync('python3', ['-c', 'import sqlite3']); } catch { python = false; }
  if (python) {
    await check('Codex lookup script: reads the user\'s threads by name from the newest store, read-only', () => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-codex-'));
      const A = '01a1b21a-2714-77f3-bdb7-0eb1a0a5b5d6';
      const B = '01a0d986-d8d8-7a11-81ef-277863951c88';
      // An older store with another shape, and the current one.
      execFileSync('python3', ['-c', `
import sqlite3, sys
old = sqlite3.connect(sys.argv[1] + "/state_4.sqlite"); old.execute("create table threads (id text)"); old.commit()
db = sqlite3.connect(sys.argv[1] + "/state_5.sqlite")
db.execute("create table threads (id text primary key, cwd text, name text, thread_source text)")
db.executemany("insert into threads values (?, ?, ?, ?)", [
    ("${A}", "/w/repo", "Check uncommitted files", "user"),
    ("${B}", "/w/repo", "Guardian review", "guardian_review"),
    ("01a0d9a6-0000-7000-8000-000000000000", "/w/repo", "it's quoted", "user")])
db.commit()`, home]);
      const env = { ...process.env, CODEX_HOME: home };
      const shellEscape = (s) => "'" + s.replace(/'/g, "'\\''") + "'";
      const run = (name) => readCodexThread(execFileSync('bash', ['-c', codexThreadScript('/w/repo', name, shellEscape)], { env }).toString(), '/w/repo');
      try {
        assert.deepStrictEqual(run('Check uncommitted files'), { id: A, dir: '/w/repo' });
        assert.strictEqual(run('Guardian review'), null, 'a helper thread is not the conversation');
        assert.deepStrictEqual(run("it's quoted"), { id: '01a0d9a6-0000-7000-8000-000000000000', dir: '/w/repo' });
        assert.strictEqual(run('No such thread'), null);
        // A store with updated_at: each row carries its age, taken on this side.
        const aged = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-codex-aged-'));
        execFileSync('python3', ['-c', `
import sqlite3, sys, time
db = sqlite3.connect(sys.argv[1] + "/state_5.sqlite")
db.execute("create table threads (id text primary key, cwd text, name text, thread_source text, updated_at integer)")
db.executemany("insert into threads values (?, ?, ?, ?, ?)", [
    ("${A}", "/w/repo", "Reply PONG", "user", int(time.time()) - 3600),
    ("${B}", "/w/repo", "Reply PONG", "user", int(time.time()))])
db.commit()`, aged]);
        const out = execFileSync('bash', ['-c', codexThreadScript('/w/repo', 'Reply PONG', shellEscape)], { env: { ...env, CODEX_HOME: aged } }).toString();
        assert.deepStrictEqual(readCodexThread(out, '/w/repo', { live: true }), { id: B, dir: '/w/repo' }, out);
        assert.deepStrictEqual(readCodexThread(out, '/w/repo'), { id: null });
        fs.rmSync(aged, { recursive: true, force: true });
        // No store at all: nothing, and still exit 0.
        const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-codex-empty-'));
        assert.strictEqual(execFileSync('bash', ['-c', codexThreadScript('/w/repo', 'x', shellEscape)], { env: { ...env, CODEX_HOME: empty } }).toString(), '');
        fs.rmSync(empty, { recursive: true, force: true });
      } finally {
        fs.rmSync(home, { recursive: true, force: true });
      }
    });
  }

  if (fs.existsSync('/proc/self/fd') || process.platform === 'darwin') {
    await check('probe script: finds the chat a grandchild of the shell holds open', async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-chat-'));
      const workspace = path.join(root, 'work');
      fs.mkdirSync(workspace);
      const chatDir = path.join(root, 'chats', md5(workspace), CHAT);
      fs.mkdirSync(chatDir, { recursive: true });
      const store = path.join(chatDir, 'store.db');
      fs.writeFileSync(store, '');
      fs.writeFileSync(path.join(chatDir, 'meta.json'), JSON.stringify({ schemaVersion: 1, cwd: workspace }) + '\n');
      // The shell runs a wrapper (a child) that opens the store from the
      // workspace and runs the "agent" (a grandchild), both holding it open.
      const inner = 'cd "$1" && exec 3<"$2" && sleep 30';
      const shell = spawn('sh', ['-c', `sh -c '${inner}' _ "$1" "$2" & wait`, '_', workspace, store],
        { stdio: 'ignore', detached: true });
      const run = (pidExpr) => execFileSync('bash', ['-c', cursorChatScript(pidExpr)]).toString();
      try {
        let found = null;
        for (let i = 0; i < 50 && !found; i++) {
          found = readCursorChat(run(String(shell.pid)), md5);
          if (!found) await new Promise((r) => setTimeout(r, 100));
        }
        assert.deepStrictEqual(found, { id: CHAT, dir: workspace });
        // Another shell's tree sees none of it.
        assert.strictEqual(readCursorChat(run('$$'), md5), null);
      } finally {
        try { process.kill(-shell.pid, 'SIGKILL'); } catch {}
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    await check('Claude probe script: reads the record of the child that has one; exits 0 with none, 1 without a pid', async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-claude-'));
      const sessions = path.join(root, 'claude', 'sessions');
      fs.mkdirSync(sessions, { recursive: true });
      // The children and the probe share one config directory, as they do
      // when it is set for the whole login.
      const env = { ...process.env, CLAUDE_CONFIG_DIR: path.join(root, 'claude') };
      const shell = spawn('sh', ['-c', 'sleep 30 & sleep 30 & wait'], { stdio: 'ignore', detached: true, env });
      const run = (pidExpr) => execFileSync('bash', ['-c', claudeRecordScript(pidExpr)], { env, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
      try {
        let children = [];
        for (let i = 0; i < 50 && children.length < 2; i++) {
          try { children = execFileSync('pgrep', ['-P', String(shell.pid)]).toString().trim().split(/\s+/).filter(Boolean); } catch {}
          if (children.length < 2) await new Promise((r) => setTimeout(r, 100));
        }
        assert.strictEqual(children.length, 2, 'the shell runs two children');
        // Nothing recorded yet: the walk still ends well.
        assert.strictEqual(readClaudeRecord(run(String(shell.pid))), null);
        fs.writeFileSync(path.join(sessions, `${children[0]}.json`),
          JSON.stringify({ pid: Number(children[0]), sessionId: CHAT, cwd: root, kind: 'interactive' }) + '\n');
        assert.deepStrictEqual(readClaudeRecord(run(String(shell.pid))), { id: CHAT, dir: root });
        assert.throws(() => run('$(cat -- /nonexistent/agent-term-pid)'), (err) => err.status === 1);
      } finally {
        try { process.kill(-shell.pid, 'SIGKILL'); } catch {}
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  }

  if (fs.existsSync('/proc/self/environ')) {
    await check('Claude probe script: looks under the config directory each process was started with, not the probe\'s', async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-claude-'));
      const home = path.join(root, 'home');
      const own = path.join(root, 'own');
      const probes = path.join(root, 'probes');
      const sessionsOf = (configDir) => path.join(configDir, 'sessions');
      for (const dir of [path.join(home, '.claude'), own, probes]) fs.mkdirSync(sessionsOf(dir), { recursive: true });
      const plain = { ...process.env, HOME: home };
      delete plain.CLAUDE_CONFIG_DIR;
      // One child started with a config directory of its own (an account
      // kept for one folder), one with none; the probe's shell has a third.
      const shell = spawn('sh', ['-c', 'CLAUDE_CONFIG_DIR="$1" sleep 30 & sleep 30 & wait', '_', own],
        { stdio: 'ignore', detached: true, env: plain });
      const run = () => readClaudeRecord(execFileSync('bash', ['-c', claudeRecordScript(String(shell.pid))],
        { env: { ...plain, CLAUDE_CONFIG_DIR: probes }, stdio: ['ignore', 'pipe', 'pipe'] }).toString());
      const record = (configDir, pid, sessionId) => fs.writeFileSync(path.join(sessionsOf(configDir), `${pid}.json`),
        JSON.stringify({ pid: Number(pid), sessionId, cwd: root, kind: 'interactive' }) + '\n');
      const OTHER = '0b6f3c52-7a1e-4d0c-9a55-3f6a8f1d2c47';
      try {
        // Each child's environment is its own once the shell's fork has
        // become the sleep.
        const ownsConfig = (pid) => {
          try { return fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes(`CLAUDE_CONFIG_DIR=${own}`); } catch { return false; }
        };
        const isSleep = (pid) => {
          try { return fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim() === 'sleep'; } catch { return false; }
        };
        let children = [];
        for (let i = 0; i < 50; i++) {
          try { children = execFileSync('pgrep', ['-P', String(shell.pid)]).toString().trim().split(/\s+/).filter(Boolean); } catch {}
          if (children.length === 2 && children.every(isSleep) && children.filter(ownsConfig).length === 1) break;
          await new Promise((r) => setTimeout(r, 100));
        }
        const withOwn = children.find(ownsConfig);
        const withNone = children.find((pid) => !ownsConfig(pid));
        assert.ok(withOwn && withNone && children.length === 2, 'the shell runs one child of each kind');
        // Records under the probe's own config directory are neither child's.
        record(probes, withOwn, OTHER);
        record(probes, withNone, OTHER);
        assert.strictEqual(run(), null);
        record(own, withOwn, CHAT);
        assert.deepStrictEqual(run(), { id: CHAT, dir: root });
        fs.rmSync(path.join(sessionsOf(own), `${withOwn}.json`));
        // A process started with no config directory keeps its record under ~/.claude.
        record(path.join(home, '.claude'), withNone, OTHER);
        assert.deepStrictEqual(run(), { id: OTHER, dir: root });
      } finally {
        try { process.kill(-shell.pid, 'SIGKILL'); } catch {}
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  }

  console.log(`\n${passed} passed`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
