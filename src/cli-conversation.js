// The CLI's own id for the conversation a session runs, so a pick in the
// picker resumes that conversation by id instead of sending /resume and
// leaving the user to find it in the CLI's resume dialog (resume-hint.js).
// Three CLIs take the id on their command line: Cursor Agent
// (`agent --resume <chat id>`), Claude Code (`claude --resume <session id>`)
// and Codex (`codex resume <thread id>`). Every other CLI resumes through
// its dialog.
//
// Where Cursor's id comes from. Cursor keeps each chat in
// <config dir>/chats/<md5 of the workspace path>/<chat id>/store.db. Linux
// and WSL read the foreground agent's per-process log when it switches chats
// (cursor-chat-probe.py). Cursor 2026.11.17 blocked same-user descriptor
// inspection there. The open store still works on macOS and for earlier
// Linux versions that have no usable log. A chat with no messages is not
// yet resumable.
//
// Where Cursor must resume from. `agent --resume <id>` looks the chat up
// only under the md5 of its working directory, and an id it cannot find
// there opens as a new, empty chat under that id rather than failing. So
// the directory is recorded with the id, and only one whose md5 names the
// chat's bucket: the chat's own meta.json cwd, else the agent's cwd. If
// neither matches (an old chat without a cwd, opened from another
// workspace, or Cursor changing its scheme), the chat is recorded as
// unknown and the resume goes through the dialog.
//
// Where Claude's id comes from. Every interactive Claude Code writes
// <config dir>/sessions/<its pid>.json from startup on: `sessionId` is the
// conversation on screen, and an in-CLI /resume rewrites it at once
// (Claude Code 2.1.319). The config directory is the one that Claude was
// started with, which two Claudes on one machine need not share
// (CLAUDE_SESSIONS_DIR_SH). `cwd` is the directory it runs in, which the
// resume starts from; `claude --resume <id>` also found a conversation from
// another directory, so that choice is a safe one rather than a required
// one. The same record already serves the WSL spin heal (wsl-spin-watch.js),
// which reads it for the shell's direct children only and on Linux only.
//
// Where Codex's id comes from. Codex runs its threads in a shared daemon,
// so the processes under the window's shell hold nothing that names the
// thread: the daemon holds every live thread's rollout, and Codex has no
// option that sets or prints the id (it appears only in the line Codex
// prints on exit). What the window does have is the thread's name, which
// Codex's default title carries (ai-title.js codexThreadName). Codex keeps
// each thread's name and directory in its thread store,
// <codex home>/state_<n>.sqlite, so the name and the session's directory
// find the thread: one of the user's threads (not a helper's, such as a
// guardian review) with that name in that directory, or, when none ran
// there, the only one with that name anywhere (a thread the CLI's own
// /resume brought in from another directory, which then resumes from its
// own). Two threads with one name leave the record cleared, and the session
// resumes through the dialog, unless the name was just read off the
// session's title and only one of them was updated in the last two minutes:
// that one is on screen (readCodexThread). On 2026-11-06 no two of the
// user's 25 named Codex threads shared a name in one directory, but Codex
// named two test threads with the same prompt alike. Codex's own `codex resume
// <name>` was not used: how it picks between two threads with one name is
// unknown, and the store answers that. The store is read through python3's
// sqlite3, read-only; without python3, or with a store whose shape changed,
// nothing is found and the dialog stays. A thread renamed with /rename is
// found again once its new name reaches the title; renames after the last
// title are not followed (the user does not rename threads).
//
// When main asks: Cursor's live log after PTY output and at quit; the open
// store and Claude a few seconds after each prompt the capture logs
// (main.js scheduleConversationProbe); Codex when a title with
// its thread's name is logged (main.js scheduleCodexLookup), and at a pick
// of a session recorded before that, which has a name and no id. The answer
// is logged as a `conversation` event when it changes (sessions-log.js), and
// the picker's resume reads it back.
//
// The probe and the reading are separate so the reading can be tested on
// real output; the hash is passed in, so this module stays free of Node
// builtins and the renderer can import resumeLaunch.

'use strict';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STORE_RE = /\/chats\/([0-9a-f]{32})\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/store\.db$/i;

// POSIX: runs `body` once per descendant of the shell, with the
// descendant's pid in $c. `pidExpr` is shell text that yields the shell's
// pid (a number, or a $(cat …) of the pid file). The descendants come from
// one ps listing, which Linux and macOS print the same way. The listing
// includes the probe's own short-lived ps and awk, gone by their turn, so
// a body must take a pid that has exited in its stride. The script exits 0
// once the walk ran, whatever the last body returned, and 1 when the pid
// cannot be read.
function forEachDescendant(pidExpr, body) {
  return `pid=${pidExpr} || exit 1; `
    + 'if [ -d /proc/self/fd ]; then proc=1; else proc=; fi; '
    + 'for c in $(ps -e -o pid= -o ppid= | awk -v root="$pid" '
    + "'{ up[$1] = $2 } END { for (p in up) { q = p; n = 0; "
    + 'while (q in up && q != root && n++ < 64) q = up[q]; '
    + "if (q == root && p != root) print p } }'); do "
    + body
    + ' done; exit 0';
}

// POSIX: one line per chat store held open by a descendant of the shell,
// "chat<TAB><store path><TAB><that process's cwd><TAB><the chat's meta.json
// on one line>". Linux and WSL read /proc; macOS has none and asks lsof.
// The platform is settled once ($proc): lsof on a pid that has exited takes
// seconds on Linux.
function cursorChatScript(pidExpr) {
  return forEachDescendant(pidExpr,
    'if [ -n "$proc" ]; then '
    + "files=$(ls -l \"/proc/$c/fd\" 2>/dev/null | sed -n 's/.* -> //p'); "
    + 'cwd=$(readlink "/proc/$c/cwd" 2>/dev/null); '
    + 'else '
    + "files=$(lsof -p \"$c\" -Fn 2>/dev/null | sed -n 's/^n//p'); "
    + "cwd=$(lsof -a -p \"$c\" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p'); "
    + 'fi; '
    + "printf '%s\\n' \"$files\" | grep '/chats/[0-9a-fA-F]*/[0-9a-fA-F-]*/store\\.db$' | sort -u | "
    + 'while IFS= read -r s; do '
    + "printf 'chat\\t%s\\t%s\\t' \"$s\" \"$cwd\"; "
    + 'tr -d \'\\n\\t\' < "${s%/store.db}/meta.json" 2>/dev/null; echo; '
    + 'done;');
}

// The probe's answer, for either CLI:
//   null                          nothing found: no conversation reached
//                                 yet, or the CLI has exited. Keep what was
//                                 recorded.
//   { id, dir }                   the conversation on screen, and the
//                                 directory to resume it from
//   { id: null }                  something was found that cannot be resumed
//                                 by id (two at once, or for Cursor no
//                                 directory that names its bucket): what was
//                                 recorded no longer holds, so it is cleared
// `md5` maps a string to its lowercase hex digest. Lines other than the
// probe's (a login shell's profile noise) are ignored.
function readCursorChat(stdout, md5) {
  const chats = new Map();
  for (const line of String(stdout || '').split('\n')) {
    const [tag, store, cwd, meta] = line.replace(/\r$/, '').split('\t');
    if (tag !== 'chat' || !store) continue;
    const m = STORE_RE.exec(store);
    if (!m) continue;
    const id = m[2].toLowerCase();
    if (chats.has(id)) continue;
    let metaCwd = null;
    try {
      const parsed = JSON.parse(meta || '');
      if (parsed && typeof parsed.cwd === 'string' && parsed.cwd) metaCwd = parsed.cwd;
    } catch {}
    chats.set(id, { id, bucket: m[1].toLowerCase(), candidates: [metaCwd, cwd || null] });
  }
  if (chats.size === 0) return null;
  if (chats.size > 1) return { id: null };
  const chat = chats.values().next().value;
  const dir = chat.candidates.find((d) => d && md5(d) === chat.bucket);
  return dir ? { id: chat.id, dir } : { id: null };
}

// POSIX: sets $dir to the sessions directory of the Claude Code running as
// pid $c, which is under the config directory that process was started with:
// its own CLAUDE_CONFIG_DIR, else ~/.claude. The probe's shell cannot stand
// in for it where the variable is set per launch (an account per folder), so
// Linux and WSL read the process's environment. Where that cannot be read
// (macOS has no /proc), the probe's own CLAUDE_CONFIG_DIR is used.
const CLAUDE_SESSIONS_DIR_SH = 'if [ -r "/proc/$c/environ" ]; then '
  + "dir=$({ tr '\\0' '\\n' < \"/proc/$c/environ\"; } 2>/dev/null | sed -n 's/^CLAUDE_CONFIG_DIR=//p' | head -n 1); "
  + 'else dir=$CLAUDE_CONFIG_DIR; fi; '
  + 'dir="${dir:-$HOME/.claude}/sessions"; ';

// POSIX: "claude<TAB><the record on one line>" for each descendant of the
// shell that has a Claude Code session record.
function claudeRecordScript(pidExpr) {
  return forEachDescendant(pidExpr,
    CLAUDE_SESSIONS_DIR_SH
    + 'if [ -f "$dir/$c.json" ]; then printf \'claude\\t\'; tr -d \'\\n\\t\' < "$dir/$c.json"; echo; fi;');
}

// The interactive sessions among the records. A `claude -p` the agent runs
// as a tool is a descendant too, and is not the conversation on screen; a
// record without `kind` (older Claude Code) counts as interactive.
function claudeRecords(stdout) {
  const records = [];
  for (const line of String(stdout || '').split('\n')) {
    const tab = line.indexOf('\t');
    if (tab < 0 || line.slice(0, tab) !== 'claude') continue;
    let rec;
    try { rec = JSON.parse(line.slice(tab + 1).replace(/\r$/, '')); } catch { continue; }
    if (!rec || typeof rec.sessionId !== 'string' || !UUID_RE.test(rec.sessionId)) continue;
    if (rec.kind !== undefined && rec.kind !== 'interactive') continue;
    records.push(rec);
  }
  return records;
}

function readClaudeRecord(stdout) {
  const sessions = new Map();
  for (const rec of claudeRecords(stdout)) {
    const id = rec.sessionId.toLowerCase();
    if (!sessions.has(id)) sessions.set(id, typeof rec.cwd === 'string' && rec.cwd.startsWith('/') ? rec.cwd : null);
  }
  if (sessions.size === 0) return null;
  if (sessions.size > 1) return { id: null };
  const [[id, dir]] = sessions;
  return dir ? { id, dir } : { id: null };
}

// What a Claude Code has under way that ends with it, by the `status` of its
// record (2.1.358): 'command' where it is idle with a command running in the
// background (`shell`), 'work' where it is anything else but idle, which an agent in
// the background is too (`busy`), and null where it is idle or does not say.
// Codex needs no such thing: its commands run in its daemon, and go on when the
// window closes (0.180.0).
function claudeUnderway(status) {
  if (!status || status === 'idle') return null;
  return status === 'shell' ? 'command' : 'work';
}

function readClaudeUnderway(stdout) {
  const all = claudeRecords(stdout).map((rec) => claudeUnderway(rec.status));
  return all.find((what) => what === 'work') || all.find(Boolean) || null;
}

// python3, given a directory and a thread name: "codexdb<TAB><id><TAB><cwd>
// <TAB><seconds since Codex last updated it>" for each of the user's Codex
// threads with that name, from the newest state_<n>.sqlite in Codex's home.
// The age is taken on the side that runs Codex, so a clock that differs on
// the app's side (Windows, against WSL) cannot skew it. Any failure (no
// store, another shape) prints nothing. No single quotes: the shell passes it
// in them.
const CODEX_LOOKUP_PY = String.raw`
import glob, os, re, sqlite3, sys, time, urllib.parse
try:
    home = os.environ.get("CODEX_HOME") or os.path.expanduser("~/.codex")
    stores = sorted(glob.glob(os.path.join(home, "state_*.sqlite")), key=lambda p: int(re.findall(r"state_(\d+)\.sqlite$", p)[0]))
    if stores:
        db = sqlite3.connect("file:" + urllib.parse.quote(stores[-1]) + "?mode=ro", uri=True)
        where = " from threads where name = ? and (thread_source = ? or thread_source is null)"
        try:
            rows = db.execute("select id, cwd, updated_at" + where, (sys.argv[2], "user")).fetchall()
        except sqlite3.OperationalError:
            rows = [row + (None,) for row in db.execute("select id, cwd" + where, (sys.argv[2], "user")).fetchall()]
        now = time.time()
        for thread, cwd, updated in rows:
            age = str(int(now - updated)) if isinstance(updated, (int, float)) else ""
            print("\t".join(["codexdb", str(thread), " ".join(str(cwd or "").split()), age]))
except Exception:
    pass
`;

// POSIX: the store's threads named `name`. `shellEscape` quotes an argument
// for the shell; the directory travels along for symmetry with the reading.
function codexThreadScript(dir, name, shellEscape) {
  return `python3 -c '${CODEX_LOOKUP_PY}' ${shellEscape(dir)} ${shellEscape(name)} 2>/dev/null; exit 0`;
}

// The thread for a session in `dir`, by the rule in the header: null when
// none is named so, { id: null } when two could be it. `live` is set when the
// name was just read off the session's own title: the thread on screen is
// then the one Codex updated a moment ago, which tells it from an older
// thread that happens to share its name (Codex names similar prompts alike,
// "Reply PONG" twice in one directory). A pick reads an older name, where
// recency says nothing.
const LIVE_THREAD_MAX_AGE_S = 120;
function readCodexThread(stdout, dir, { live = false } = {}) {
  const rows = [];
  for (const line of String(stdout || '').split('\n')) {
    const [tag, id, cwd, age] = line.replace(/\r$/, '').split('\t');
    if (tag !== 'codexdb' || !id || !UUID_RE.test(id)) continue;
    if (!rows.some((r) => r.id === id.toLowerCase())) {
      rows.push({ id: id.toLowerCase(), cwd: cwd || '', age: /^-?\d+$/.test(age || '') ? Number(age) : null });
    }
  }
  const here = rows.filter((r) => r.cwd === dir);
  let pick = here.length > 0 ? here : rows;
  if (live && pick.length > 1) {
    const recent = pick.filter((r) => r.age !== null && r.age <= LIVE_THREAD_MAX_AGE_S);
    if (recent.length === 1) pick = recent;
  }
  if (pick.length === 0) return null;
  if (pick.length > 1) return { id: null };
  return pick[0].cwd.startsWith('/') ? { id: pick[0].id, dir: pick[0].cwd } : { id: null };
}

// Per CLI (cli-detect.js names): the probe script and its reading. Codex has
// none: its id is looked up by name (codexThreadScript).
const PROBES = {
  agent: { script: cursorChatScript, read: readCursorChat },
  claude: { script: claudeRecordScript, read: readClaudeRecord },
};

// The probe for a CLI, or null for one without.
function conversationProbe(cli) {
  return Object.prototype.hasOwnProperty.call(PROBES, cli) ? PROBES[cli] : null;
}

// The arguments after the CLI's name that resume a conversation by id.
const RESUME_ARGS = {
  agent: (id) => ['--resume', id],
  claude: (id) => ['--resume', id],
  codex: (id) => ['resume', id],
};

// How a picked session resumes by id, or null when it goes through the
// CLI's dialog. One rule for main (which launches it) and the renderer
// (which then shows no resume band).
//   cwd   the directory to start the CLI in
//   args  the arguments after the CLI's name
function resumeLaunch(session) {
  if (!session || !Object.prototype.hasOwnProperty.call(RESUME_ARGS, session.cli)) return null;
  const c = session.conversation;
  if (!c || typeof c.id !== 'string' || !UUID_RE.test(c.id)) return null;
  if (typeof c.dir !== 'string' || !c.dir.startsWith('/')) return null;
  return { cwd: c.dir, args: RESUME_ARGS[session.cli](c.id) };
}

// Whether two recorded conversations are the same; a cleared one ({ id:
// null }) is the same as none.
function sameConversation(a, b) {
  const key = (c) => (c && c.id ? `${c.id}\n${c.dir}` : '');
  return key(a) === key(b);
}

module.exports = {
  cursorChatScript,
  readCursorChat,
  CLAUDE_SESSIONS_DIR_SH,
  claudeRecordScript,
  readClaudeRecord,
  claudeUnderway,
  readClaudeUnderway,
  codexThreadScript,
  readCodexThread,
  conversationProbe,
  resumeLaunch,
  sameConversation,
};
