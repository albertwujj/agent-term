// Sessions log + active-window registry.
//
// Three on-disk artifacts under <userData>/:
//
//   sessions.jsonl
//     Append-only newline-delimited JSON event log. Events:
//       { e:"started",  id, hue,    t }
//       { e:"cli",      id, cli, options, t }   // the options it was started with, by name (cli-detect.js)
//       { e:"title",    id, title,  t }
//       { e:"prompt",   id, prompt, start?, attachments?, t }
//         start: where the user's own words begin in it, or -1 where it has
//         none; left out where they begin it (session-identity.js)
//         attachments: [{ kind:"image", path }] for newly captured clipboard
//         images. Legacy prompt events simply omit it; readers do not infer or
//         rewrite attachments from old prompt text.
//       { e:"cwd",      id, cwd,    t }   // POSIX dir the CLI was launched from
//       { e:"page",     id, url, title, t }   // the web page it was started on (page-launch.js)
//       { e:"conversation", id, conversation, dir?, t }
//         the CLI's own id for the conversation the window last ran, and
//         the POSIX dir to resume it from; conversation null clears it
//         (Cursor Agent, Claude Code and Codex; src/cli-conversation.js)
//       { e:"branches", id, repo, branch, t }   // git branch captured from a review://
//       { e:"closed",   id, touchedAt?, t }   // the user closed the window or exited the shell
//       { e:"lost",     id, touchedAt?, t }   // the window died under a live process (see main.js exitAsGhost)
//         touchedAt: the window's timer when it ended (docs/dev/auto-hide.md)
//     Reading the log and folding by id yields the current state of every
//     session ever recorded. Newer events override older for fields like title;
//     the identity prompt is built from the first ones (session-identity.js).
//
//   active/<id>.json
//     Per-live-window file: { pid, bootTime, ... } where bootTime is rounded
//     to the nearest minute (cross-boot reuse of pids becomes detectable).
//     Schema is open for extensions (e.g., a TCP port for future flash-focus).
//     Created on window start, deleted on graceful close. The pid is the
//     owner: a window merges into or deletes a record only while the pid is
//     its own (updateActiveFile, releaseActiveFile). A record naming another
//     live pid means that window was handed the id because this one read as
//     dead, and this one exits instead of writing.
//
//   ids/<n>
//     One empty marker per session id ever claimed. claimSessionId creates
//     the marker exclusively, which is what makes ids unique across windows
//     launching in the same instant; icon-counter is only the hint of where
//     to start looking.
//
// All operations are file-system based (no in-process state) so multiple
// Agent Term instances can read/write concurrently. Writes use either
// atomic-rename or POSIX append-O_APPEND semantics, both of which serialize
// correctly across processes on the platforms we ship to.

const fs = require('fs');
const path = require('path');
const os = require('os');
const {
  normalizeSearchText,
  parseSearchTerms,
  textMatchesSearchTerms,
  findAllTermRanges,
} = require('./search-terms');
const { currentGuiSession } = require('./gui-session');
const { processStartTime } = require('./process-start');
const { writeFileAtomicSync } = require('./atomic-file');
const { isConversationTitle } = require('./ai-title');
const { identityFromPrompts } = require('./session-identity');

const RECENT_WINDOW_MS = 56 * 24 * 60 * 60 * 1000;   // 8 weeks: the picker shows a session this long after it was last touched, the log keeps it this long after its last event

// Round to the nearest minute so os.uptime()'s second-resolution ticks don't
// break equality comparisons across rapid-fire reads/writes within one boot.
function currentBootTime() {
  return Math.round((Date.now() - os.uptime() * 1000) / 60000) * 60000;
}

// How far two boot stamps may drift and still mean the same boot.
//
// The stamp is derived (now − uptime), so it inherits the platform's uptime
// source. macOS reads kern.boottime, a wall-clock instant, so every process
// computes the same stamp for the whole boot. Windows derives uptime from a
// performance counter that does not advance across sleep/hibernate and drifts
// as the wall clock resyncs, so the derived stamp walks forward while the
// machine stays up — two live windows can hold stamps hours apart. Rounding
// adds its own flip when the true value sits near a 30s boundary.
//
// Equality therefore read live Windows windows as dead: they were skipped by
// the cap and the picker, gc deleted their records, and a user close saw zero
// visible sessions and relaunched even with other windows on screen.
//
// Live windows restamp on every activity heartbeat (ACTIVITY_REFRESH_MS), so
// the tolerance only has to cover one refresh interval plus the rounding flip.
// A record from an earlier boot is a whole boot session away.
const BOOT_TIME_TOLERANCE_MS = 5 * 60 * 1000;

function isSameBoot(a, b) {
  if (typeof a !== 'number' || typeof b !== 'number') return false;
  return Math.abs(a - b) <= BOOT_TIME_TOLERANCE_MS;
}

function isPidAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (e) { return !!e && e.code === 'EPERM'; }   // EPERM means process exists but signal denied
}

// Whether a record's pid still names the process that wrote it. macOS hands a
// freed pid out again within the hour, sooner while builds run, so a window
// killed before it could release its record leaves a pid that can come to name
// an unrelated process. That process would pass for the window: the picker
// would bring it forward and close itself on a pick that shows nothing, and the
// last-window check would count it as on screen. A process that started after
// the record's processStartedAt is not its writer; the slack covers ps's
// whole-second precision. Unknown (a record without processStartedAt, Windows,
// a failed ps; see src/process-start.js) falls back to the pid alone.
const PROCESS_START_SLACK_MS = 5000;

function isRecordProcessAlive(record) {
  if (!isPidAlive(record.pid)) return false;
  if (typeof record.processStartedAt !== 'number') return true;
  const started = processStartTime(record.pid);
  return started === null || started <= record.processStartedAt + PROCESS_START_SLACK_MS;
}

// ---- paths ----

function paths(userDataDir) {
  return {
    log:     path.join(userDataDir, 'sessions.jsonl'),
    active:  path.join(userDataDir, 'active'),
    ids:     path.join(userDataDir, 'ids'),
    counter: path.join(userDataDir, 'icon-counter'),
  };
}

function ensureDirs(userDataDir) {
  const p = paths(userDataDir);
  try { fs.mkdirSync(userDataDir, { recursive: true }); } catch {}
  try { fs.mkdirSync(p.active, { recursive: true }); } catch {}
  try { fs.mkdirSync(p.ids, { recursive: true }); } catch {}
}

// ---- session ids ----

// Claim the next unused session id. The counter file says where to start;
// the claim itself is the exclusive create of ids/<n>, which the file system
// serializes across processes. Two windows that read the same counter in the
// same instant still leave with different ids.
function claimSessionId(userDataDir) {
  ensureDirs(userDataDir);
  const p = paths(userDataDir);
  let n = 0;
  try { n = parseInt(fs.readFileSync(p.counter, 'utf8').trim(), 10) || 0; } catch {}
  for (;;) {
    try {
      fs.writeFileSync(path.join(p.ids, String(n)), '', { flag: 'wx' });
      break;
    } catch (err) {
      if (err && err.code === 'EEXIST') { n += 1; continue; }
      throw err;
    }
  }
  fs.writeFileSync(p.counter, String(n + 1));
  return n;
}

// ---- log: append-only events ----

function appendEvent(userDataDir, event) {
  ensureDirs(userDataDir);
  const p = paths(userDataDir);
  const enriched = { t: Date.now(), ...event };
  // O_APPEND on POSIX guarantees atomic appends < PIPE_BUF; on Windows, fs.appendFile
  // calls WriteFile under FILE_APPEND_DATA which is also atomic for small writes.
  fs.appendFileSync(p.log, JSON.stringify(enriched) + '\n');
}

function readLog(userDataDir) {
  const p = paths(userDataDir);
  let raw;
  try { raw = fs.readFileSync(p.log, 'utf8'); }
  catch { return []; }
  const events = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try { events.push(JSON.parse(trimmed)); } catch {}
  }
  return events;
}

function normalizePromptForSearch(value) {
  return normalizeSearchText(value);
}

// When a session last drew the user: the timer auto-hide ages its window by
// and the phone viewer orders it by (docs/dev/auto-hide.md). The log records
// it as each desk prompt lands and when the window ends, so a session's
// touchedAt is the latest of those; events the machine writes on its own (a
// CLI's title, a background report) leave it where it was.
function touch(s, t) {
  if (Number.isFinite(t) && t > (s.touchedAt || 0)) s.touchedAt = t;
}

// Fold the event log into a {id -> session} map. Newer events override older
// fields. Sessions are kept regardless of completeness; callers filter as needed.
function listSessions(userDataDir) {
  const events = readLog(userDataDir);
  const map = new Map();
  // The prompts fed to the identity so far, per session, kept only until
  // the identity is complete (session-identity.js).
  const identityFeed = new Map();
  for (const ev of events) {
    if (typeof ev.id !== 'number') continue;
    let s = map.get(ev.id);
    if (!s) {
      s = { id: ev.id, startedAt: null, lastEventAt: ev.t, touchedAt: null, hue: null, cli: null, title: null, lastTitle: null, prompt: null, named: false, identityPrompts: [], page: null, lastPrompt: null, cwd: null, conversation: null, capturedBranches: [], closedBy: null, token: null };
      map.set(ev.id, s);
    }
    s.lastEventAt = ev.t;
    switch (ev.e) {
      case 'started': s.startedAt = ev.t; if (typeof ev.hue === 'number') s.hue = ev.hue; if (ev.token) s.token = ev.token; break;
      // The window's AGENT_SESSION_ID, stored so a resume inherits it (agent-lock's
      // owner record and agent-jobs' events carry it). 'started' records it for
      // new sessions; 'token' backfills one recorded before tokens were stored.
      case 'token':   if (ev.token) s.token = ev.token; break;
      case 'cli':     if (ev.cli) { s.cli = ev.cli; s.options = ev.options || []; } break;
      // Title fold: `s.title` is the session's identity title — the FIRST
      // title the CLI emitted after the first prompt, i.e. the name it gave
      // this conversation. It always agrees with `s.prompt`. Titles before
      // any prompt are boot banners and never qualify. `s.lastTitle` is
      // LAST-WINS: what the window most recently ran, which differs from
      // the identity when a resume picked another conversation in the
      // CLI's own dialog. Identity surfaces (resume hint, picker title
      // line) use `title`; the picker's search and drift line use both.
      case 'title':
        // Repair existing Cursor banners and Codex project/UUID labels on
        // read. Claude's OSC identity and drift semantics stay unchanged.
        if ((s.cli === 'agent' || s.cli === 'codex') && !isConversationTitle(ev.title, s.cli)) break;
        if (ev.title) {
          s.lastTitle = ev.title;
          if (!s.title && s.prompt) s.title = ev.title;
        }
        break;
      // Prompt fold: s.prompt is the session's identity — the user's words in
      // the first prompt, joined with the next one or two while short, or a
      // stand-in for them while s.named is false (session-identity.js),
      // the same rule the live window applies to its own `firstPrompt`, so
      // the chrome bar, icon letters, window title and picker agree.
      // s.identityPrompts are the prompts it is built from, with their
      // times, so a resume can keep feeding it. s.lastPrompt is LAST-WINS
      // (recency — what the user was most recently working on). Each one
      // is also a touch.
      case 'prompt':
        if (ev.prompt) {
          touch(s, ev.t);
          let feed = identityFeed.get(ev.id);
          if (!feed && !s.prompt) { feed = []; identityFeed.set(ev.id, feed); }
          if (feed) {
            feed.push({ prompt: ev.prompt, t: ev.t || 0, start: ev.start });
            const identity = identityFromPrompts(feed);
            s.prompt = identity.text;
            s.named = identity.named;
            s.identityPrompts = identity.prompts;
            if (identity.complete) identityFeed.delete(ev.id);
          }
          s.lastPrompt = ev.prompt;
        }
        break;
      // The POSIX directory the CLI was launched from (WSL path on Windows,
      // native on macOS — both in the terms of the shell that replays it).
      // Last-wins; a resume cds here before relaunching the CLI.
      case 'cwd':
        if (ev.cwd) s.cwd = ev.cwd;
        break;
      // The picker's search finds the session by it: a change's number is in the
      // address alone.
      case 'page':
        if (ev.url) s.page = { url: ev.url, title: ev.title || '' };
        break;
      // Last-wins: the conversation a resume opens by id (cli-conversation.js),
      // or null for one to find in the CLI's own dialog.
      case 'conversation':
        s.conversation = (typeof ev.conversation === 'string' && ev.conversation && typeof ev.dir === 'string')
          ? { id: ev.conversation, dir: ev.dir }
          : null;
        break;
      // Every branch captured from a review:// in this session, deduped — kept
      // as history so the picker's search can match a session by any of them.
      case 'branches':
        if (ev.branch && !s.capturedBranches.includes(ev.branch)) s.capturedBranches.push(ev.branch);
        break;
      // closedBy names what closed it while hidden, when that was not the user:
      // 'cap', the live-session cap, or 'unused', for long (window-cap.js).
      case 'closed':  s.closedBy = ev.by || null; touch(s, ev.touchedAt); break;
      // The window died under a live process: its last end was the loss, so
      // an earlier closedBy no longer applies.
      case 'lost':    s.closedBy = null; touch(s, ev.touchedAt); break;
      // 'runid' and 'blockid' events are no-ops in the union model — the
      // hub auto-generates fresh runIds per process and the block concept
      // is gone. We don't strip them from disk (forward-compat); the fold
      // just ignores them.
    }
  }
  return Array.from(map.values());
}

// ---- active-window registry ----

function activeFilePath(userDataDir, id) {
  return path.join(paths(userDataDir).active, `${id}.json`);
}

// active/<id>.json schema (open for extensions):
//   pid           process id of the window (required for liveness check)
//   bootTime      OS boot time when this record was written (cross-boot pid reuse guard)
//   guiSession    compositor-session stamp (macOS only; see src/gui-session.js)
//   hiddenAt      timestamp when auto-hide hid the window, or null/missing
//   cameInChromeAt timestamp when a picker last had Chrome come forward with the
//                 session, whose terminal is in its panel; or null
//   lastWorkingAt timestamp of the most recent PTY output (proxy for "AI working")
//   touchedClock  the input clock's reading when the window's timer last
//                 restarted (src/input-clock.js)
//   touchedAt     wall-clock time of that restart
//   processStartedAt when the window's process started, which dates the code
//                 it runs (a hidden window older than the checkout's last
//                 change resumes on the current code when brought back) and
//                 tells the window from a later process given its pid
//                 (isRecordProcessAlive)
//   token         the window's AGENT_SESSION_ID; lets a window find the holder of
//                 agent-lock's lock/agent (its owner record stores the token)
// The window-cap module hides stale windows and caps live sessions by
// touchedClock, touchedAt, lastWorkingAt, and hiddenAt.

function writeActiveFile(userDataDir, id, payload) {
  ensureDirs(userDataDir);
  writeFileAtomicSync(activeFilePath(userDataDir, id), JSON.stringify(payload));
}

// Whether `record` names a live process other than `pid`.
function heldByAnotherLivePid(record, pid) {
  return !!record && typeof record.pid === 'number' && record.pid !== pid && isRecordProcessAlive(record);
}

// Merge a partial update into the caller's own active file. Used by windows to
// refresh their lastWorkingAt / touchedClock / hiddenAt without rewriting the
// whole record. Returns:
//   'merged'   the record is ours and was updated
//   'taken'    the record names another live pid: that window was handed this
//              id because we read as dead, so the id is no longer ours
//   'unowned'  no record, or a record left by a dead holder
function updateActiveFile(userDataDir, id, partial, ownerPid) {
  const existing = readActiveFile(userDataDir, id);
  if (heldByAnotherLivePid(existing, ownerPid)) return 'taken';
  if (!existing || existing.pid !== ownerPid) return 'unowned';
  writeActiveFile(userDataDir, id, { ...existing, ...partial });
  return 'merged';
}

// Delete the active file only while it is still the caller's own record.
// Returns whether a file was deleted. A record another window has since
// written under this id is left alone: deleting it would hide a live window
// from the cap, the picker, and the last-window relaunch check.
function releaseActiveFile(userDataDir, id, ownerPid) {
  const existing = readActiveFile(userDataDir, id);
  if (!existing || existing.pid !== ownerPid) return false;
  deleteActiveFile(userDataDir, id);
  return true;
}

function readActiveFile(userDataDir, id) {
  try {
    return JSON.parse(fs.readFileSync(activeFilePath(userDataDir, id), 'utf8'));
  } catch { return null; }
}

function deleteActiveFile(userDataDir, id) {
  try { fs.unlinkSync(activeFilePath(userDataDir, id)); } catch {}
}

function listActiveIds(userDataDir) {
  const dir = paths(userDataDir).active;
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  const ids = [];
  for (const n of names) {
    const m = /^(\d+)\.json$/.exec(n);
    if (m) ids.push(parseInt(m[1], 10));
  }
  return ids;
}

// The active record carrying this session token (plus its id), or null. The
// caller judges liveness with isSessionActive.
function findActiveByToken(userDataDir, token) {
  if (!token) return null;
  for (const id of listActiveIds(userDataDir)) {
    const rec = readActiveFile(userDataDir, id);
    if (rec && rec.token === token) return { id, ...rec };
  }
  return null;
}

// `record` is the result of readActiveFile (may be null). Returns true iff the
// recorded process is still alive (and is still the one that wrote the record),
// was created during the current boot, and its window still belongs to the
// live compositor session.
//
// The compositor guard is what catches a window that died out from under a
// surviving process (macOS WindowServer crash): the pid is alive and nothing
// rebooted, so pid + bootTime alone would call that ghost active forever. It
// is only decisive when both sides are stamped — an unstamped record (written
// by an older build) or an unstamped platform (Windows, Linux; see
// src/gui-session.js) falls through to the pid check unchanged.
function isSessionActive(record, opts = {}) {
  const bootTime = opts.bootTime || currentBootTime();
  if (!record || typeof record.pid !== 'number') return false;
  if (!isSameBoot(record.bootTime, bootTime)) return false;
  const guiSession = (opts.guiSession !== undefined) ? opts.guiSession : currentGuiSession();
  if (guiSession && record.guiSession && record.guiSession !== guiSession) return false;
  return isRecordProcessAlive(record);
}

// Whether a record may be deleted, which is a stricter question than whether
// its session is active. Deleting is destructive across processes: the owning
// window only merges into an existing file, so a wrongly reaped record leaves a
// live window invisible to the cap, the picker, and the last-window relaunch
// check. Reap only on evidence the window is gone — a malformed record, a dead
// pid, a pid now held by a process younger than the record, or a live pid
// whose window died with an earlier compositor session. A
// boot-stamp mismatch is not evidence (see BOOT_TIME_TOLERANCE_MS); such a
// record is already skipped by isSessionActive and is reaped once its pid dies.
function isSessionReapable(record, opts = {}) {
  if (!record || typeof record.pid !== 'number') return true;
  const guiSession = (opts.guiSession !== undefined) ? opts.guiSession : currentGuiSession();
  if (guiSession && record.guiSession && record.guiSession !== guiSession) return true;
  return !isRecordProcessAlive(record);
}

// Sweep the active/ directory and remove records whose window is provably gone.
// Called on app start and before the last-window relaunch check.
function gcActiveFiles(userDataDir, opts = {}) {
  for (const id of listActiveIds(userDataDir)) {
    const rec = readActiveFile(userDataDir, id);
    if (isSessionReapable(rec, opts)) {
      deleteActiveFile(userDataDir, id);
    }
  }
}

// ---- compaction ----

// Drop the sessions whose last event is older than RECENT_WINDOW_MS (or
// override via opts.maxAgeMs). Atomic rewrite — we only touch the file if
// something was dropped. Returns the number of events removed. Called at app
// start to keep load time bounded for long-lived installs.
//
// A session goes whole or stays whole. The window runs from its last event,
// never earlier than a touch the log records, and a live window's own timer
// never meets compaction (it runs only with no live records), so every session
// the picker shows survives. The fold identifies a session by its
// first events: `started` carries the hue and token, `cli` says what to
// relaunch, and the first `prompt` is the identity. Dropping events one by
// one left a session that ran past the window with its recent prompts but no
// `cli`, which every picker query skips, so the picker showed nothing to
// resume; its identity prompt drifted to the oldest surviving one too. An
// event with no session id (none is written today) is kept on its own age.
//
// The rewrite replaces the whole file, so an event another window appends
// between the read and the rename is lost. Only the sole window may compact:
// appends come from live windows only, and at startup the calling window has
// not written its own record yet, so any live record belongs to someone else.
function compactSessionsLog(userDataDir, opts = {}) {
  if (hasLiveRecords(userDataDir, opts)) return 0;
  const cutoff = Date.now() - (opts.maxAgeMs || RECENT_WINDOW_MS);
  const events = readLog(userDataDir);
  if (events.length === 0) return 0;
  const lastEventAt = new Map();
  for (const e of events) {
    if (typeof e.id !== 'number') continue;
    const t = e.t || 0;
    if (t > (lastEventAt.get(e.id) || 0)) lastEventAt.set(e.id, t);
  }
  const kept = events.filter(e => {
    const t = typeof e.id === 'number' ? lastEventAt.get(e.id) : (e.t || 0);
    return t >= cutoff;
  });
  if (kept.length === events.length) return 0;
  const body = kept.length ? kept.map(JSON.stringify).join('\n') + '\n' : '';
  writeFileAtomicSync(paths(userDataDir).log, body);
  return events.length - kept.length;
}

function hasLiveRecords(userDataDir, opts = {}) {
  const bootTime = opts.bootTime || currentBootTime();
  for (const id of listActiveIds(userDataDir)) {
    const rec = readActiveFile(userDataDir, id);
    if (isSessionActive(rec, { bootTime, guiSession: opts.guiSession })) return true;
  }
  return false;
}

// ---- public picker queries ----

// Read all `title` events for a session id from the log, filtered for the
// live-preview timeline:
//   · t >= afterTime  — drop boot-banner / pre-first-prompt titles (they're
//                       not "the session's title," they're the CLI's startup
//                       banner). Caller passes firstPrompt.t.
//   · meaningfully shaped — length ≥ 8 chars, contains whitespace; keeps
//                       one-word labels and stray glyphs out of the
//                       timeline.
//   · deduped consecutive identical titles — CLIs sometimes re-emit the
//                       same title; we only want CHANGES in the timeline.
// Each returned entry is `{ title, t }`. Chronological (oldest first).
function getRecentTitlesForSession(userDataDir, id, opts = {}) {
  const afterTime = opts.afterTime || 0;
  const events = readLog(userDataDir);
  const out = [];
  // Dedupe by VALUE, not just consecutive repeats. CLIs frequently re-emit
  // the same OSC title many times during a session (every time the user
  // returns to the input prompt, on internal state changes, etc.). The
  // timeline only wants the FIRST occurrence of each distinct title —
  // i.e., the moment the title actually changed to that string.
  const seen = new Set();
  for (const ev of events) {
    if (ev.id !== id) continue;
    if (ev.e !== 'title') continue;
    if (typeof ev.title !== 'string') continue;
    const t = ev.title.trim();
    if (t.length < 8) continue;
    if (!/\s/.test(t)) continue;
    if (ev.t && ev.t < afterTime) continue;
    if (seen.has(t)) continue;
    seen.add(t);
    out.push({ title: t, t: ev.t || 0 });
  }
  return out;
}

// Read all `prompt` events for a session id from the log, in chronological
// order. Caps the returned list by total chars (`maxChars`, default 600) by
// dropping oldest entries — the activity-timeline thumbnail prefers showing
// the most recent prompts, and an old long paste should not crowd out a
// newer short one. Each entry is `{ prompt, attachments?, t }`.
function getRecentPromptsForSession(userDataDir, id, opts = {}) {
  const maxChars = opts.maxChars || 600;
  const events = readLog(userDataDir);
  const prompts = [];
  for (const ev of events) {
    if (ev.id !== id) continue;
    if (ev.e !== 'prompt') continue;
    if (typeof ev.prompt !== 'string' || ev.prompt.length === 0) continue;
    const prompt = { prompt: ev.prompt, t: ev.t || 0 };
    if (Array.isArray(ev.attachments) && ev.attachments.length > 0) {
      prompt.attachments = ev.attachments;
    }
    prompts.push(prompt);
  }
  let total = prompts.reduce((acc, p) => acc + p.prompt.length, 0);
  while (total > maxChars && prompts.length > 1) {
    total -= prompts.shift().prompt.length;
  }
  return prompts;
}

function searchHiddenPromptMatchesForSession(session, promptEvents, query, opts = {}) {
  const normalizedQuery = normalizePromptForSearch(query);
  const terms = parseSearchTerms(normalizedQuery);
  const minChars = opts.minChars || 1;
  if (normalizedQuery.length < minChars || terms.length === 0) return null;
  if (!session || typeof session.id !== 'number' || !session.prompt) return null;

  // The prompts the picker's primary line already shows: the identity's
  // constituents (a session from the fold), else the prompt itself.
  const shown = new Set(
    (Array.isArray(session.identityPrompts) && session.identityPrompts.length
      ? session.identityPrompts.map(p => p.prompt)
      : [session.prompt])
      .map(p => normalizePromptForSearch(p).toLowerCase()),
  );
  const matches = [];
  for (const ev of promptEvents || []) {
    if (ev.e !== 'prompt') continue;
    if (ev.id !== session.id) continue;
    if (typeof ev.prompt !== 'string' || ev.prompt.length === 0) continue;

    const text = normalizePromptForSearch(ev.prompt);
    if (!text) continue;
    const lower = text.toLowerCase();
    if (shown.has(lower)) continue;

    if (!textMatchesSearchTerms(text, terms)) continue;
    const ranges = findAllTermRanges(text, terms);
    if (ranges.length === 0) continue;
    matches.push({
      text,
      ranges,
      t: ev.t || 0,
    });
  }

  if (matches.length === 0) return null;
  return { id: session.id, matchCount: matches.length, matches };
}

// Search saved follow-up prompt events that are not already represented by
// the picker's primary prompt line. Returns session-grouped match evidence,
// with each match carrying a normalized one-line copy of the full prompt and
// every matched term range inside that normalized text.
function searchHiddenPromptMatches(userDataDir, query, opts = {}) {
  const normalizedQuery = normalizePromptForSearch(query);
  const terms = parseSearchTerms(normalizedQuery);
  const minChars = opts.minChars || 1;
  if (normalizedQuery.length < minChars || terms.length === 0) return [];

  const cutoff = Date.now() - (opts.maxAgeMs || RECENT_WINDOW_MS);
  const sessions = listSessions(userDataDir)
    .filter(s => s.cli && s.prompt && (s.touchedAt || 0) >= cutoff);
  const sessionsById = new Map(sessions.map(s => [s.id, s]));
  const eventsById = new Map();
  for (const ev of readLog(userDataDir)) {
    if (ev.e !== 'prompt') continue;
    if (typeof ev.id !== 'number') continue;
    if (!sessionsById.has(ev.id)) continue;
    if (!eventsById.has(ev.id)) eventsById.set(ev.id, []);
    eventsById.get(ev.id).push(ev);
  }

  const out = [];
  for (const session of sessions) {
    const group = searchHiddenPromptMatchesForSession(
      session,
      eventsById.get(session.id) || [],
      normalizedQuery,
      { minChars },
    );
    if (group) out.push(group);
  }
  return out;
}

// Sessions visible in the startup all-past picker: everything touched in the
// last RECENT_WINDOW_MS that has a CLI, most recently touched first — sessions
// without a prompt have no recognizable content to resume against, and
// "Start new <cli>" already covers the empty-launch case.
function menuList(userDataDir, opts = {}) {
  const bootTime = opts.bootTime || currentBootTime();
  const cutoff = Date.now() - RECENT_WINDOW_MS;
  const out = [];
  for (const s of listSessions(userDataDir)) {
    if (!s.cli || !s.prompt) continue;
    const rec = readActiveFile(userDataDir, s.id);
    // A window still holding the session carries its running timer.
    const touchedAt = Math.max(s.touchedAt || 0, (rec && rec.touchedAt) || 0);
    if (touchedAt < cutoff) continue;
    const isActive = isSessionActive(rec, { bootTime, guiSession: opts.guiSession });
    out.push({ ...s, touchedAt, isActive });
  }
  out.sort((a, b) => b.touchedAt - a.touchedAt);
  return out;
}

module.exports = {
  // basic
  currentBootTime,
  isSameBoot,
  paths,
  ensureDirs,
  // ids
  claimSessionId,
  // log
  appendEvent,
  readLog,
  listSessions,
  // active
  writeActiveFile,
  updateActiveFile,
  releaseActiveFile,
  readActiveFile,
  deleteActiveFile,
  listActiveIds,
  findActiveByToken,
  isSessionActive,
  isSessionReapable,
  gcActiveFiles,
  // queries
  menuList,
  getRecentPromptsForSession,
  getRecentTitlesForSession,
  searchHiddenPromptMatchesForSession,
  searchHiddenPromptMatches,
  // maintenance
  compactSessionsLog,
  // constants
  RECENT_WINDOW_MS,
  BOOT_TIME_TOLERANCE_MS,
};
