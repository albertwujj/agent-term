const { app, BrowserWindow, ipcMain, nativeTheme, Menu, dialog, clipboard, shell, nativeImage, screen, globalShortcut, session, powerMonitor, systemPreferences } = require('electron');
const { execFile, spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const util = require('util');
const { dependencyProblem, missingRuntimeDependencies } = require('./dep-freshness');
const { createDoubleClickIntervalReader } = require('./double-click-interval');
const { opensExternally, handoffLabel } = require('./url-open');
const { showStartupError } = require('./startup-error');
const { MAX_LOG_BYTES, rotateIfLarge, trimToTail } = require('./log-cap');
const { RUNTIME_SOURCE, latestSourceChange } = require('./runtime-source');
const runtimeSource = app[RUNTIME_SOURCE];
const checkoutRoot = runtimeSource?.root || process.env.AGENT_TERM_DEV_SOURCE_WIN || app.getAppPath();

// Before anything native loads, because the requires below are the ones that
// would crash. Top-level return is a CommonJS module's own exit.
//
// Two conditions, sorted by what they cost. A package the launch path loads
// and cannot find takes node-pty down at require time, so nothing can run and
// nothing exists to explain it afterwards: that one stops here, with a window.
// It earns the check by being invisible — a window opened from the Dock has no
// console, so without this the process simply dies. A lockfile that merely
// drifted almost always runs, and npm itself does not check this on `npm run`,
// so refusing to start would take a working terminal away over a transitive
// bump. That one starts, and says so in the terminal. What only builds and
// tests need is checked by neither (dep-freshness.js draws that line).
const startupWarnings = [];
if (!app.isPackaged) {
  const root = runtimeSource && process.platform === 'darwin' ? checkoutRoot : path.join(__dirname, '..');
  const missing = missingRuntimeDependencies({ fs, root });
  if (missing.length) {
    showStartupError({ app, BrowserWindow }, {
      heading: 'Dependencies are not installed',
      detail: `${missing.length === 1 ? 'A package' : 'Packages'} listed in package.json `
        + `${missing.length === 1 ? 'is' : 'are'} missing from node_modules, so loading `
        + 'them would fail before AgentTerm could tell you why.',
      output: missing.join('\n'),
      command: 'npm ci',
    });
    return;
  }
  const stale = dependencyProblem({ fs, crypto, root });
  if (stale) startupWarnings.push({ code: 'EDEPSTALE', text: stale });
}

const { commentHeader } = require('./comment-format');
const { threadSendWords, threadSendPassage, terminalCommentWords } = require('./sent-words');
const { quotesPage } = require('./page-comment');
const { own, plain, quotesNoFile, pastesOf } = require('./own-words');
const { mdStorePosixPath, windowsFromPosix } = require('./md-thread-store');
const { fileUrl, posixFromFileUrl } = require('./wsl-unc');
const { threadRefDir, readThreadRef, keepThreadRefs, numberThreads } = require('./thread-ref-index');
const {
  threadRetractError, unseenRepliesField, addDraftThread, reviseDraftThread,
  setDraftReply, discardUnsent, stampSend, threadWasSent, applyDrafts,
} = require('./thread-drafts');
const { VOICE_RUNBOOK, voicePromptPrefix } = require('./voice-prompt');
const { agentThreadsClonePrompt } = require('./loop-install');
const { REVIEW_PYTHON_MODULE, reviewDepInstallPrompt } = require('./review-python-dep');
const { checkoutPointer } = require('./checkout-pointer');
const { helpPage, isHelpPage } = require('./help-pages');
const { CHECK_COMMAND, createNewCode, readCheck } = require('./new-code');
const net = require('net');
const pty = require('node-pty');
const {
  getCaretDiagnostics,
  getCaretPosition,
  navigateToFile,
  navigateToSymbol,
} = require('./navigation');
const {
  shouldInsertCaretPositionShortcut,
  shouldShowCaretDiagnosticsShortcut,
} = require('./caret-shortcut');
const { getViewerShortcutAction } = require('./viewer-shortcut');
const { createPromptCapture } = require('./prompt-capture');
const { createTitleActivityTracker, isAgentWorking } = require('./cli-title-status');
const { createOscTitleWatcher } = require('./osc-title-watch');
const { identityFromPrompts } = require('./session-identity');
const promptThumbnail = require('./prompt-thumbnail');
const dwm = require('./dwm-thumbnail');
const sessionsLog = require('./sessions-log');
const { writeFileAtomic } = require('./atomic-file');
const guiSession = require('./gui-session');
const lockStatus = require('./lock-status'); // pure lock-icon decision (agent-lock)
const jobWatch = require('./job-watch'); // pure background-job monitor logic (docs/dev/job-events.md)
const { isTerminalProtocol } = require('./terminal-input');
const {
  ICON_OKLCH_L,
  ICON_OKLCH_C,
  ICON_LETTERS_N,
  TASKBAR_TITLE_REST_MAX,
  firstLettersAndRest,
  letterCandidates,
  iconRenderScript,
  dockIconScript,
  pickerIconScript,
  shellIconScript,
  dockLetterCandidates,
  dockWords,
  truncatePathsForTaskbar,
  extractPathsAndUrls,
  splitChromeTopAndOverflow,
} = require('./icon-render');
const windowCap = require('./window-cap');
const { createInputClock } = require('./input-clock');
const cliIcons = require('./cli-icons');
const { folderName, shellTitle } = require('./folder-name');
const { pickNextHue } = require('./hue-assign');
const {
  chooseSuccessorStartCwd,
  resolveLatestRelaunchTarget,
  spawnNewInstance,
} = require('./relaunch');
const { APP_NAME, namedLaunchPath, restoreNamedBundleLink } = require('./electron-app-name');
const { createDockHover } = require('./dock-hover');
const { createDockTiles } = require('./dock-tiles');
const { createImageUnderBar } = require('./dock-image');
const { launchEnvFile, writeLaunchEnv, taskbarTask } = require('./windows-launch-env');
// Successors (Cmd/Ctrl+Shift+N, relaunch) start from the path that carries the
// app's name; on macOS that is the AgentTerm.app link the build makes.
const successorExecPath = namedLaunchPath(process.execPath, { fs });
// A hidden window that started before the last source edit can resume on updated code.
const PROCESS_STARTED_AT = Date.now() - Math.round(process.uptime() * 1000);
const { rebuildRuntimeBundles } = require('./runtime-build');
const { StreamClient } = require('./stream/client');
const { CHROME_PANEL } = require('./stream/config');
const { createPanelServer } = require('./panel/server');
const { pagesBySession } = require('./panel/pages');
const { setUpPanel, hasChrome } = require('./panel/setup');
const { createPanelOffer } = require('./panel/offer');
const { createForeground } = require('./win-foreground');
const { StreamState } = require('./stream/stream-state');
const { cleanAiTitle, aiTitleDedupeKey, isConversationTitle, aiCliLaunchCommand, codexThreadName } = require('./ai-title');
const { detectCli, launchOptions, leftOutNote, commandRunsCli } = require('./cli-detect');
const { pageToStart, pageLine } = require('./page-launch');
const { conversationProbe, readClaudeUnderway, resumeLaunch, sameConversation, codexThreadScript, readCodexThread } = require('./cli-conversation');
const { aiCliRendererEnv } = require('./cli-renderer-env');
const { inheritableEnv } = require('./inheritable-env');
const { isReviewPackagePath } = require('./review-package-path');
const { DISK_LIST_PY, DISK_TIER_CAP, diskTiers } = require('./viewer-disk-search');
const { mentionedFolderCandidates, sanitizeMentionedFolders } = require('./mentioned-folders');
const { DISK_SEARCH_EXTENSIONS } = require('./band-viewable');
const {
  journalPathForStore,
  parseJournal,
  repointsKey,
  mergeStoreWithJournal,
  threadAwaitsAgent,
  threadIsAnswered,
  threadHasAgentEvents,
} = require('./agent-journal');
const { isConfirmMessage } = require('./decision-confirm');
const { parseScopeArg, createReviewSync, REVIEW_POLL_MS, nextPollDelay } = require('./review-sync');
const {
  SPIN_PROBE_MS,
  spinProbeScript,
  sessionProcess,
  createSpinWatch,
  claudeSessionScript,
  parseClaudeSession,
  healPlan,
  resumeCommand,
} = require('./wsl-spin-watch');
const {
  orderedRunbookCandidates,
  repoRunbookRoots,
} = require('./runbook-resolution');
const {
  wslCommandArgs,
  wslExecutable,
  wslShellArgs,
  wslenvForPty,
} = require('./wsl-launch');
const { WslCommandRunner, helperBootstrap } = require('./wsl-command-runner');
const { requireSourceStartCwd } = require('./source-start-cwd');
const { createTaskbarIconRestorer } = require('./taskbar-icon');

// Anchor for the very first session ever (when there are no other live
// sessions to space against). 210° = sky/cyan at the L=65 / C=0.27 ring,
// a friendly productivity-tool primary. Subsequent sessions still use
// max-min around it.
const START_HUE = 210;

// Sizes for the DWM iconic thumbnail and live preview bitmaps. Thumbnail size
// matches Windows 11 default; live preview is a clean 16:9 large enough to look
// crisp during Aero Peek without waste.
// Iconic thumbnail bitmap size. MUST be ≤ 200×200 pixels per the
// DwmSetIconicThumbnail API contract — bitmaps exceeding that get
// E_INVALIDARG when pushed inside a WM_DWMSENDICONICTHUMBNAIL handler
// (the previous eager-push pattern silently tolerated bigger bitmaps,
// but the hook-based pattern is strict). 200×112 = 16:9 aspect within
// the hard limit. On HiDPI displays the thumbnail will be upscaled to
// physical size and may appear soft; that's an unavoidable trade-off
// of DWM's 200×200 constraint on the thumbnail-specific bitmap.
const THUMB_W = 200;
const THUMB_H = 112;
// Live-preview bitmap dimensions are now DYNAMIC — set per push to match
// the window's actual content bounds (see renderAndPushIconicBitmaps).
// Static 640/720/1280 sizes all produced liveOk=true but DWM silently
// declined to display them on Win11. Matching the source-window size
// exactly removes the only ambiguous variable in the MSDN constraint
// ("bitmap must not exceed source window").

// IntelliJ Navigator plugin connection settings (the IDE jump)
const NAVIGATOR_HOST = '127.0.0.1';
const NAVIGATOR_PORT = 8765;
const FRONTEND_PORT = 8766;

// Main-process log: the renderer's DevTools and a per-process file under
// <userData>/logs, never the terminal the app was started from. That terminal
// can close while the window lives on, and a write to its broken pipe throws
// EPIPE out of whatever line happened to log, as an uncaught exception with a
// dialog of its own. The file is what survives: a relaunched window runs with
// stdio ignored, and a window whose compositor died has no renderer left to
// receive the message. The renderer send comes last and never throws; the
// exit paths below log through here from a process whose window is gone.
const LOG_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
let diskLogPath;
let diskLogFd;
let diskLogBytes = 0;
let lastSlowDiskWriteMs = 0;
let lastSlowDiskWriteAt = 0;

// A window opened from inside the app inherits no terminal, so the console a
// user would have read from `npm run start` is written here instead. Separate
// from the structured main-<pid>.log on purpose: this file is a verbatim
// transcript, not our own log, and mixing the two would make neither readable.
// pruneDiskLogs sweeps the whole directory by mtime, so both age out together.
//
// One file per spawn, never shared. The child's pid would be the natural name
// but does not exist yet — the parent has to open the file to hand over the
// descriptor — so the name carries the spawning pid and a counter, which
// cannot collide within a process, alongside a clock stamp that sorts and
// separates pid reuse across runs.
let consoleLogCounter = 0;
function newConsoleLogPath() {
  try {
    const dir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(dir, { recursive: true });
    consoleLogCounter += 1;
    return path.join(dir, `console-${Date.now()}-${process.pid}-${consoleLogCounter}.log`);
  } catch {
    return null;
  }
}

// Set by the parent that opened the file, so a window knows where its own
// stdout and stderr are going. Absent when started from a terminal, which is
// the case that never needed this.
function ownConsoleLogPath() {
  const value = process.env.AGENT_TERM_CONSOLE_LOG;
  return typeof value === 'string' && value ? value : null;
}

// Nothing of ours counts the bytes in that file: they are written by the kernel
// when Node or Electron print, with no code of ours in the path. So check its
// size on a slow timer and trim it in place, keeping the most recent output
// (log-cap.js explains why rotating it is not possible). A window filling four
// megabytes is a symptom rather than housekeeping, so the first trim says so in
// the terminal, once, where the user and the agent both see it.
const CONSOLE_TRIM_INTERVAL_MS = 60 * 1000;
let consoleTrimReported = false;
function watchOwnConsoleLog() {
  const file = ownConsoleLogPath();
  if (!file) return; // started from a terminal: its console is the user's own
  const timer = setInterval(() => {
    let trimmed;
    try {
      trimmed = trimToTail({ fs, file });
    } catch (err) {
      // Stop rather than retry every minute on a file we cannot rewrite.
      clearInterval(timer);
      log('[main] console log trim failed: ' + (err && err.message));
      return;
    }
    if (!trimmed) return;
    log(`[main] console log trimmed: dropped ${trimmed.dropped} bytes, kept ${trimmed.kept}`);
    if (consoleTrimReported) return;
    consoleTrimReported = true;
    try {
      const mb = Math.round(MAX_LOG_BYTES / (1024 * 1024));
      if (mainWindow && mainWindow.webContents) {
        sendTerminalOutput(
          `\r\n[agent-term] Node output passed ${mb} MB in ${file}; older lines were dropped to cap it.\r\n`);
      }
    } catch {}
  }, CONSOLE_TRIM_INTERVAL_MS);
  timer.unref();
}

function diskLog(line) {
  if (diskLogPath === null) return;
  try {
    if (diskLogPath === undefined) {
      const dir = path.join(app.getPath('userData'), 'logs');
      fs.mkdirSync(dir, { recursive: true });
      diskLogPath = path.join(dir, `main-${process.pid}.log`);
    }
    // Keep the append handle open. Besides avoiding an open/close pair for
    // every ordinary log line, this makes the diagnostic write immediately
    // before a synchronous native call as small as possible. A crash still
    // closes the handle in the OS; each process has its own PID-named file.
    if (diskLogFd === undefined) {
      diskLogFd = fs.openSync(diskLogPath, 'a');
      // A recycled pid lands on an existing file, so start from what is there.
      try { diskLogBytes = fs.statSync(diskLogPath).size; } catch { diskLogBytes = 0; }
    }
    const text = new Date().toISOString() + ' ' + line + '\n';
    const writeStartedAt = process.hrtime.bigint();
    fs.writeSync(diskLogFd, text);
    diskLogBytes += Buffer.byteLength(text);
    const writeMs = Number(process.hrtime.bigint() - writeStartedAt) / 1e6;
    if (writeMs >= 50) {
      // Do not recursively log a slow diagnostic write. The main-loop monitor
      // includes this measurement in its next bounded report instead.
      lastSlowDiskWriteMs = writeMs;
      lastSlowDiskWriteAt = Number(process.hrtime.bigint()) / 1e6;
    }
    // One rotation, one previous generation: the age sweep bounds how long
    // logs live, this bounds how large one of them gets before then. Close
    // first, because Windows will not rename a file with a live handle on it.
    // A rename that fails falls to the catch below and disables the log, which
    // is the honest outcome: growing without a cap is what this exists to stop.
    if (diskLogBytes > MAX_LOG_BYTES) {
      const bytes = diskLogBytes;
      fs.closeSync(diskLogFd);
      diskLogFd = undefined;
      diskLogBytes = 0;
      rotateIfLarge({ fs, file: diskLogPath, bytes });
    }
  } catch (err) {
    if (Number.isInteger(diskLogFd)) {
      try { fs.closeSync(diskLogFd); } catch {}
    }
    diskLogFd = null;
    diskLogPath = null;
    // The console writes to this file too (below), so DevTools is all that is left.
    log('[main] disk log disabled:', err && err.message);
  }
}

// Everything else that prints, ours and our dependencies', follows log() into
// the file for the same reason. Lines printed before this point come from
// startup, while the starting terminal is still certainly there.
for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
  console[level] = (...args) => diskLog(util.format(...args));
}

function pruneDiskLogs() {
  const dir = path.join(app.getPath('userData'), 'logs');
  const cutoff = Date.now() - LOG_KEEP_MS;
  let names;
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const name of names) {
    const file = path.join(dir, name);
    try { if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file); } catch {}
  }
}

function log(...args) {
  const line = args.join(' ');
  diskLog(line);
  try {
    if (mainWindow && mainWindow.webContents) mainWindow.webContents.send('main-log', line);
  } catch {}
}

// This timer does not write a heartbeat. It emits one line only after the
// main event loop has actually missed its deadline by a noticeable amount.
// It therefore distinguishes a main-process stall from a renderer-only one
// without creating steady-state disk traffic. A system suspend also delays
// the loop, so the message deliberately preserves that possibility for later
// correlation with Windows events.
const MAIN_LOOP_SAMPLE_MS = 1000;
const MAIN_LOOP_DELAY_LOG_MS = 2000;
let mainLoopDelayTimer = null;
let lastMainLoopDelayLogAt = 0;

function monotonicMs() {
  return Number(process.hrtime.bigint()) / 1e6;
}

// A WSL session started as Windows enters or leaves standby can leave WSL
// refusing every later one (Wsl/Service/E_UNEXPECTED) until `wsl --shutdown`,
// so the helper holds new sessions back until the machine has been awake a
// minute: a brief maintenance wake is over by then, and after a real one the
// VM has caught up. A loop gap this long is a suspend; a blocked main thread
// that long only delays a helper that was not running anyway.
const WAKE_GAP_MS = 30_000;
const WSL_START_HOLD_AFTER_WAKE_MS = 60_000;
let mainLoopExpectedAt = null;
let lastWakeAt = -Infinity;

function noteWake() { lastWakeAt = monotonicMs(); }

function wslStartHoldMs() {
  const now = monotonicMs();
  // Timers that fell due during the suspend run in an order of libuv's
  // choosing, so a probe can come before the heartbeat has seen the gap;
  // an overdue heartbeat is that gap.
  if (mainLoopExpectedAt !== null && now - mainLoopExpectedAt >= WAKE_GAP_MS) noteWake();
  return Math.max(0, lastWakeAt + WSL_START_HOLD_AFTER_WAKE_MS - now);
}

function startMainLoopDelayDiagnostics() {
  if (mainLoopDelayTimer) return;
  mainLoopExpectedAt = monotonicMs() + MAIN_LOOP_SAMPLE_MS;
  mainLoopDelayTimer = setInterval(() => {
    const observedAt = monotonicMs();
    const delayMs = observedAt - mainLoopExpectedAt;
    mainLoopExpectedAt = observedAt + MAIN_LOOP_SAMPLE_MS;
    if (delayMs >= WAKE_GAP_MS) noteWake();
    if (delayMs >= MAIN_LOOP_DELAY_LOG_MS &&
        observedAt - lastMainLoopDelayLogAt >= 10_000) {
      lastMainLoopDelayLogAt = observedAt;
      const recentDiskWrite = observedAt - lastSlowDiskWriteAt <= 10_000
        ? ' recentSlowDiskWriteMs=' + Math.round(lastSlowDiskWriteMs)
        : '';
      log('[main-loop] delayed=' + Math.round(delayMs) + recentDiskWrite +
          ' (main thread blocked or machine suspended)');
    }
  }, MAIN_LOOP_SAMPLE_MS);
  if (typeof mainLoopDelayTimer.unref === 'function') mainLoopDelayTimer.unref();
}

let mainWindow;
let ptyProcess;
let chromePanel = null; // the terminal in a Chrome side panel (src/panel/server.js)
let panelOffer = null; // to who has not got the panel, or has it closed (src/panel/offer.js)
const foreground = createForeground({ log: (line) => log(line) });
let userClosed = false;
// Set once the app is on its way out (a typed exit, the live cap, a logout or
// shutdown): from then on a window's close is a real one, never a hide.
let quitting = false;
const taskbarIconRestorer = createTaskbarIconRestorer({
  platform: process.platform,
  getWindow: () => mainWindow,
  log,
});

// Preserve Linux's ordinary BrowserWindow icon path while letting Windows
// remember the last successfully applied image for power/session restoration.
function setWindowIcon(img) {
  if (!img || !mainWindow) return false;
  if (process.platform === 'win32') return taskbarIconRestorer.apply(img);
  mainWindow.setIcon(img);
  return true;
}

function restoreTaskbarIconAfter(source) {
  taskbarIconRestorer.scheduleRestore(source);
}

function onPowerResume() {
  noteWake();
  restoreTaskbarIconAfter('resume');
}
function onPowerUnlockScreen() { restoreTaskbarIconAfter('unlock-screen'); }
// The real OS color scheme, captured before we force the app's UI dark. The
// embedded web viewer emulates this for guest pages so they render the way they
// do in a normal browser instead of inheriting our dark.
let guestColorScheme = 'light';

function sendHint(channel, payload) {
  try {
    if (mainWindow && mainWindow.webContents) {
      mainWindow.webContents.send(channel, payload);
    }
  } catch {}
}
// All that the terminal prints goes through here: to the window's terminal, and
// to the Chrome panel showing the same one.
function sendTerminalOutput(data) {
  sendHint('pty-output', data);
  if (chromePanel) chromePanel.output(data);
}
// What happens to what stands in front of the terminal (session-front.js), told
// to the page that has it: the window's, or the Chrome panel's.
function sendFront(name, payload) {
  if (chromePanel && chromePanel.front(name, payload)) return;
  sendWindowFront(name, payload);
}
function sendWindowFront(name, payload) {
  try { if (mainWindow) mainWindow.webContents.send('front', name, payload); } catch {}
}
function notifyResumeHintSubmit() { sendFront('resume-hint-submit'); }
// The intercept was cancelled by non-Enter input; the hint drops its
// "press Enter" promise and shows the manual /resume guidance instead.
function notifyResumeHintInterceptOff() { sendFront('resume-hint-intercept-off'); }

// --- Per-window taskbar icon ---
// Recipe: pure colored rounded square + faint inset top highlight; hue advances
// 24 degrees per session in OKLCH (perceptually uniform — equal-feeling step
// across the wheel, unlike HSL which jumps in the red->yellow band).
// 15 perceptually-distinct hues per full rotation; cycle repeats every 15 sessions.
//
// Lock-on-first-OSC-title rule: the icon is generated once, on the first usable
// terminal title, then frozen for the lifetime of the window. The session index
// (and therefore hue) comes from a monotonic on-disk counter shared by all
// Agent Term instances, so the user can memorize "this orange one is the auth
// refactor" and that mapping never shifts.
//
// Design history & alternative recipes considered:
//   scripts/preview-variants.js   — per-session secondary cues (shape/split/corner)
//   scripts/preview-aesthetic.js  — surface treatments (flat/linear/radial/inset)
const ICON_HUE_STEP = 24;
// ICON_OKLCH_L / ICON_OKLCH_C / ICON_LETTERS_N / iconRenderScript /
// firstLettersAndRest live in src/icon-render.js (so the preview script can
// share the exact production renderer).

let sessionIndex = null;
let iconLocked = false;
let launchLine = ''; // what was typed in the shell to start detectedCli
let lockedTitle = null;
let lockedHue = null;
let sessionStartTime = null;
let tooltipInterval = null;
// The session's identity text: the user's words in the first prompt, joined
// with the next one or two while short (session-identity.js), under its
// historical name. While sessionNamed is false it is the first prompt as it is,
// which names nothing: the window's bar and the picker show it in grey, and every
// other place has the CLI's name.
let firstPrompt = null;
let sessionNamed = false;
// The prompts the identity is built from, with their times, and whether a
// later prompt can still join. Kept in step with the fold in sessions-log
// by using the same rule, so the window and the picker agree.
let identityPrompts = [];
let identityComplete = false;
// Directory the established agent session was launched from. Unlike the PTY's
// live cwd, this only gains meaning once an initial prompt promotes the window
// to a session (or a recorded session is resumed). Successor windows use it in
// that state; pre-session windows retain shellStartCwd().
let sessionCwd = null;
// The CLI's own id for the conversation this session runs, and the directory
// to resume it from, as last logged: { id, dir }, or null. A resume inherits
// it; the live probes log changes (src/cli-conversation.js).
let sessionConversation = null;
let conversationProbeTimer = null;
let cursorChatTimer = null;
let cursorChatInFlight = null;
let cursorChatReports = 0;
// Boot vocabulary: dedupe keys of every OSC title seen before the first
// prompt. A session title worth logging is, by definition, something the
// CLI could not have said before it saw a prompt — so anything in this set
// (brand banners like "✳ Claude Code", shell noise, and their spinner-frame
// variants) stays out of the title event log. CLI-agnostic by construction:
// no per-CLI knowledge needed here. One key is released at the first prompt:
// the title on screen at that moment, when it is a real name and not a
// banner (see onPromptCaptured). The user resumed a conversation in the
// CLI's own dialog before typing here, and that conversation's topic is
// the session's name, not boot noise.
const bootTitleKeys = new Set();
// Dedupe key of the last title event appended to the sessions log. OSC
// titles arrive per spinner frame ("✳ Fix bug" / "✻ Fix bug" …); gating
// appends on the semantic key keeps the log one-event-per-subject-change.
let lastTitleEventKey = null;
let promptCapture = null;
// Paths created by save-clipboard-image and not yet observed in a bracketed
// paste. Exact registration keeps attachment classification provenance-based:
// an ordinary pasted path — even one named clipboard-*.png — remains text.
const pendingClipboardImagePaths = new Set();
let streamClient = null;
let streamState = null;
const hiddenPromptSearches = new Map();
const viewerDiskSearches = new Map();
let dwmIconicEnabled = false;
let detectedCli = null;
let startOptions = []; // the names of those it runs with; a resume leaves them out
let activeFileWritten = false;
// Resume flow: when a past session is picked, arm this flag. The user's
// first \r keystroke is intercepted and replaced with a "/resume" submission
// — the user's Enter serves as the "CLI is ready for input" timing signal.
// Any non-Enter input cancels the intercept (user is typing their own
// thing). The visual resume hint already tells them what to filter for —
// this just saves them the /resume keystrokes when they're ready.
let pendingResumeIntercept = false;
// A window opened to take a session over from the one that launched it (the
// new-code notice's restart): the id arrives in the environment, read once
// so no window this one opens inherits it.
const resumeSessionAtStart = (() => {
  const raw = process.env.AGENT_TERM_RESUME_SESSION;
  delete process.env.AGENT_TERM_RESUME_SESSION;
  const id = Number(raw);
  return raw && Number.isInteger(id) && id >= 0 ? id : null;
})();
// A window opened in another's place (moveToNewWindow) says when it is up by
// creating this file, which the other window waits for before it closes.
const readyFileAtStart = (() => {
  const file = process.env.AGENT_TERM_READY_FILE || null;
  delete process.env.AGENT_TERM_READY_FILE;
  return file;
})();
// It opens right over the other window: `over`, which window that is. If the
// other's terminal is in Chrome, this one takes its place there too: `replaces`,
// which process that was.
const placeAtStart = (() => {
  const { AGENT_TERM_REPLACES: pid, AGENT_TERM_OVER: over } = process.env;
  delete process.env.AGENT_TERM_REPLACES;
  delete process.env.AGENT_TERM_OVER;
  return { over: over || null, replaces: pid ? Number(pid) : null };
})();
// Without the keyboard, then: the user is not at the other window, or has its
// terminal in Chrome.
function opensBehind() {
  if (!placeAtStart.over) return false;
  const other = placeAtStart.replaces === null && sessionsLog.readActiveFile(app.getPath('userData'), resumeSessionAtStart);
  return !(other && other.inFront);
}
// A window opened for a session on a web page, which the Chrome panel asked for.
const pageAtStart = (() => {
  const raw = process.env.AGENT_TERM_START_PAGE;
  delete process.env.AGENT_TERM_START_PAGE;
  try { return raw ? pageToStart(JSON.parse(raw)) : null; } catch { return null; }
})();
function announceWindowReady() {
  if (!readyFileAtStart) return;
  try {
    if (path.dirname(readyFileAtStart) !== app.getPath('userData')
        || !path.basename(readyFileAtStart).startsWith('window-ready-')) return;
    fs.writeFileSync(readyFileAtStart, String(process.pid));
  } catch (err) {
    log('[new-instance] could not say this window is up: ' + (err && err.message));
  }
}
// Launch flow: a picker start-new with Shift+Enter types the command into
// the shell and leaves it there, unsubmitted (see picker-start-new). This
// holds the CLI's name (null for a shell command) while that line awaits
// the user's Enter, and drives the launch band in the renderer. It ends on
// Enter (the shell runs whatever the line became), on a cleared line
// (Ctrl+C, Ctrl+U), or when a later pick clears the line to write its own.
let pendingLaunch = null;
// Submit timing: write body, wait until the CLI ECHOES output (proving
// it's read the body and rendered a frame — therefore back at its read
// loop), then send CR after a small post-echo margin. The CR lands in
// its own PTY read because the CLI is between reads, not mid-render.
//
// This is adaptive — fast CLIs submit in ~30-130ms, slow CLIs wait as
// long as they need. A fallback timer fires the CR after FALLBACK_MS
// if no echo is ever observed (CLI not echoing, or in alt-screen
// transition that swallows the echo).
const SUBMIT_POST_ECHO_MS = 100;     // margin after echo before CR
const SUBMIT_FALLBACK_MS = 1500;     // outer bound if no echo seen

// Resume submission is always user-driven (Enter after picker-pick →
// the pty-input intercept calls writeAsSubmission('/resume')). No
// auto-fire — every CLI we support has its own quirks that defeat
// reliable output-pattern readiness detection, and a 1-keystroke
// human-in-the-loop check is both simpler and more robust.

// `terminator` may instead be a function, for the next write in an echo-gated
// chain.
function writeBodyThenSubmit(body, terminator = '\r') {
  if (!ptyProcess || typeof body !== 'string' || !body) return false;
  const tBeforeBody = lastPtyOutputTime;
  try { ptyProcess.write(body); } catch (e) {
    log('[submit] body write FAILED: ' + (e && e.message));
    return false;
  }
  const t0 = Date.now();
  let crSent = false;
  const sendCR = (reason) => {
    if (crSent || !ptyProcess) return;
    crSent = true;
    clearInterval(echoTimer);
    clearTimeout(fallbackTimer);
    try {
      if (typeof terminator === 'function') terminator();
      else ptyProcess.write(terminator);
    } catch (e) { log('[submit] CR FAILED: ' + (e && e.message)); return; }
    log('[submit] terminator sent (' + reason + ') @ ' + (Date.now() - t0) + 'ms');
  };
  // Poll for an echo every 30ms. Echo = lastPtyOutputTime advanced
  // since we started, meaning the CLI has read the body and emitted
  // at least one byte (typically the rendered input field update).
  const echoTimer = setInterval(() => {
    if (lastPtyOutputTime > tBeforeBody) {
      clearInterval(echoTimer);
      setTimeout(() => sendCR('echo'), SUBMIT_POST_ECHO_MS);
    }
  }, 30);
  // Outer-bound fallback: send CR even if no echo was observed, so a
  // CLI that doesn't echo (or echoes invisibly) still gets a submit.
  const fallbackTimer = setTimeout(() => sendCR('fallback'), SUBMIT_FALLBACK_MS);
  return true;
}

// Write `body`, wait for the CLI to echo (proving the body was read +
// rendered), then send a CR-as-submit. Adaptive — fast CLIs finish in
// ~130ms, slow ones wait until they're ready. Used by the resume
// intercept and the remote-input drain.
function writeAsSubmission(body, terminator) {
  return writeBodyThenSubmit(body, terminator);
}

function normalizeInlineCommentSubmission(body) {
  if (typeof body !== 'string') return '';
  return quotesNoFile(body
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    // Do not allow user/comment text to terminate bracketed paste mode.
    .replace(/\x1b/g, '')
    .trim());
}

// CLIs verified LIVE to take several pastes from one write, each as its own, so
// that the user's words in a comment are shown as written (own-words.js). Another
// has the message in one paste, as before. claude: 2.1.358; codex: 0.180.0, both
// live 2026-12-31.
const TAKES_SEVERAL_PASTES_CLIS = new Set(['claude', 'codex']);
function asPastes(text) {
  const pastes = TAKES_SEVERAL_PASTES_CLIS.has(detectedCli) ? pastesOf(text) : [plain(text)];
  return pastes.map((one) => `\x1b[200~${one}\x1b[201~`).join('');
}

function writeAsBracketedPasteSubmission(body, terminator) {
  const text = normalizeInlineCommentSubmission(body);
  if (!text) return false;
  return writeBodyThenSubmit(asPastes(text), terminator);
}

// CLIs verified LIVE to treat a bare LF (Ctrl+J) as insert-newline in their
// composer. For these, To prompt sends its two separator newlines AFTER the
// closing paste bracket, so the cursor visibly sits on its own line below
// the [Pasted text] chip instead of gluing to it. For every other CLI the
// newlines ride INSIDE the bracket — bracketed-paste content is inert text
// in any TUI, where a bare LF could mean submit and would fire the batch
// early. Same wire format either way: batch, blank line, the user's words.
// Verify a CLI (paste, write '\n', watch: newline or submit?) before adding
// it here. codex: 0.144.6, live 2026-08-23; claude: 2.1.314; agent
// (cursor-agent): 2026.10.22-27dcf5f; copilot: 1.0.105, which takes the pair of
// LFs as one newline — live, 2026-10-30.
const LF_INSERTS_NEWLINE_CLIS = new Set(['claude', 'agent', 'codex', 'copilot']);

// What a To prompt lands in. detectedCli outlives its CLI, and a bare LF at the
// shell left behind is Enter: it would run the line. So a LF outside the paste
// needs the probe's word that a program has the terminal, and an answer that
// never comes costs only the look of the paste, never the paste.
const PROMPT_READ_TIMEOUT_MS = 1500;
function readPromptTarget() {
  const unknown = { cliInFront: false, holdsInput: false };
  if (!detectedCli || !mainWindow || mainWindow.isDestroyed()) return Promise.resolve(unknown);
  const read = async () => {
    if ((await shellAtPrompt()) !== false) return unknown;
    const holdsInput = await mainWindow.webContents.executeJavaScript('window.promptHoldsInput()');
    return { cliInFront: true, holdsInput };
  };
  return Promise.race([
    read(),
    new Promise((resolve) => setTimeout(resolve, PROMPT_READ_TIMEOUT_MS, unknown)),
  ]).catch(() => unknown);
}

// "To prompt": the same message, pasted into the CLI's input and left there
// for the user to finish — no CR. The renderer is told so it can roll the
// viewer up and focus the terminal: the user is about to type there. Text
// already in the composer gets a newline first, so the message does not run on
// from it; an empty composer takes the message as it is.
function writeAsBracketedPasteToPrompt(body, landed = () => {}) {
  const text = normalizeInlineCommentSubmission(body);
  if (!text || !ptyProcess) return false;
  readPromptTarget().then(({ cliInFront, holdsInput }) => {
    // The LFs must be SEPARATE writes around the paste, each after the CLI has
    // echoed the last: claude drops the whole paste when LFs share its chunk,
    // and a LF inside the bracket vanishes into a [Pasted text] chip. Same
    // echo-then-finish pattern as a submission, with LFs instead of the CR.
    const writePaste = () => writeBodyThenSubmit(asPastes(text), () => {
      ptyProcess.write('\n\n');
      landed();
    });
    const lfSafe = cliInFront && LF_INSERTS_NEWLINE_CLIS.has(detectedCli);
    const ok = lfSafe
      ? (holdsInput ? writeBodyThenSubmit('\n', writePaste) : writePaste())
      : (() => {
          try { ptyProcess.write(`\x1b[200~${holdsInput ? '\n' : ''}${plain(text)}\n\n\x1b[201~`); return true; } catch (e) {
            log('[to-prompt] body write FAILED: ' + (e && e.message));
            return false;
          }
        })();
    if (!ok) return;
    if (!lfSafe) landed();
    tellToPrompt();
  });
  return true;
}
// Calls next once the CLI has drawn what it was just given: it has printed
// something and stopped, or DRAWN_MOST_MS has gone by, since one at work goes on
// printing.
const DRAWN_QUIET_MS = 200;
const DRAWN_MOST_MS = 1000;
function onceDrawn(next) {
  const from = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    const drawn = lastPtyOutputTime > from && now - lastPtyOutputTime >= DRAWN_QUIET_MS;
    if (!drawn && now - from < DRAWN_MOST_MS) return;
    clearInterval(timer);
    next();
  }, 30);
}
// Calls next once what is being printed now is all there, or the same time has gone
// by. Nothing more need come: a CLI may have drawn its prompt already.
function onceStill(next) {
  const from = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    if (now - Math.max(from, lastPrintedTime) < DRAWN_QUIET_MS && now - from < DRAWN_MOST_MS) return;
    clearInterval(timer);
    next();
  }, 30);
}
function tellToPrompt() {
  try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('to-prompt'); } catch {}
}

// One writer for every comment send: submit, or hand to the prompt. landed: all
// of it has been written.
function pasteCommentMessage(body, { toPrompt = false, landed = () => {} } = {}) {
  if (toPrompt) return writeAsBracketedPasteToPrompt(body, landed);
  return writeAsBracketedPasteSubmission(body, () => { ptyProcess.write('\r'); landed(); });
}

// The renderer auto-opens an agent's handoff (a review:// link, a conversation
// doc) only in output that answers a turn the user started in this window: a
// prompt typed or sent from the phone, a shell command, a Send from a viewer.
// Launching a CLI and /resume disarm it until the next one, since what follows
// them is the CLI reprinting a conversation, and a link in that history is not
// a handoff. A window starts disarmed: nothing it prints before the first turn
// was asked for here.
let viewerAutoOpenArmed = false;
function setViewerAutoOpenArmed(armed) {
  if (viewerAutoOpenArmed === armed) return;
  viewerAutoOpenArmed = armed;
  try {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('viewer-auto-open', armed);
  } catch {}
}

// One finisher for every user-initiated agent ping (inline comment, review
// send, review banner nudge, md pointer): paste, then the bookkeeping the
// paste implies — the prompt went to a live CLI, so a still-armed resume
// intercept is stale; the click was the user's input (the job monitor reads
// it); and the typing suppression releases so the progress
// bar can show the pickup. Text left in the prompt has no pickup to show: it is
// a composition like any typed line, and the compose hold must cover it, or a
// host notice's CR submits it. `words` are the user's own in a comment send
// (sent-words.js): the prompt capture takes them for the pointer, so a session
// worked through its documents and reviews is named for what the user said.
// `passage` is what an edit sent without any reads as now, which only stands in.
//
// Sent from this window while its terminal is in Chrome, the user goes on here:
// the terminal comes back, once the CLI has drawn the message. Before that, the
// change of width has it clear the screen and print only its last rows, the
// message among them, and the rows that pushed off are nowhere. inPanel: sent there.
// ofPanel: sent from this window, with the comments the panel has.
function pasteAgentPing(body, { toPrompt = false, words = '', passage = '', inPanel = false, ofPanel = false } = {}) {
  const landed = () => {
    if (inPanel || !keptInChrome()) return;
    onceDrawn(() => {
      if (!keptInChrome()) return;
      chromePanel.giveBack('sent');
      if (toPrompt) tellToPrompt(); // the keyboard is the terminal's to have only now
    });
  };
  if (!pasteCommentMessage(body, { toPrompt, landed })) return false;
  if (ofPanel && chromePanel) chromePanel.dropComments(); // before the terminal comes back with them
  if (promptCapture) promptCapture.handleSend(words || passage, { submit: !toPrompt, byUser: !!words });
  setViewerAutoOpenArmed(true);
  pendingResumeIntercept = false;
  lastInputTime = Date.now();
  lastTypingTime = toPrompt ? Date.now() : 0;
  lastInputByte = '';
  return true;
}

// "AI working" indicator state — drives the taskbar progress bar.
let lastPtyOutputTime = 0;
let lastPrintedTime = 0; // of output that has text in it (osc-title-watch.js)
const titleActivity = createTitleActivityTracker({
  multiplexer: !!(process.env.TMUX || process.env.STY || process.env.ZELLIJ),
});
// The "agent active" signal the job-done nudge gates on. Fed by the stream
// pipeline's screen watcher (renderer-watch.js), not the raw byte clock
// above: only a SUBSTANTIAL screen change — real content, judged by
// isSubstantialChange in stream/encoder.js — counts, so spinner frames,
// token counters, and a status line clearing don't read as the agent
// working, and a CLI that repaints while idle cannot hold a job report
// forever. Changes within USER_QUIET_MS of a keystroke are
// the CLI echoing the composer, not the agent — see noteAgentScreenActivity.
let lastAgentOutputTime = 0;
// When this window's shell came up: a job that finished earlier counts as
// finishing then for the nudge's quiet period (job-watch.js).
let ptyStartedAt = 0;
let progressBarOn = false;
let agentAtWorkOn = false; // computeIsAtWork, as last sent to the window
let progressInterval = null;
// PTY quiet for >this → considered idle (no progress bar / isWorking=false
// in stream snapshots). Bumped from 1.5s to 5s because Claude's "thinking"
// phase produces output sporadically — token counters update every ~2s
// with pauses in between. At 1.5s the viewer flickered "your turn" between
// updates; 5s smooths that out without making the progress bar noticeably
// stale after work actually stops.
const PROGRESS_IDLE_MS = 5000;
const PROGRESS_POLL_MS = 500;
// UX rule: while the user is at the keyboard composing a prompt, suppress
// the progress bar — distraction outweighs status info, even if the AI is
// genuinely working on a previous turn. Detection: "≤ USER_QUIET_MS since
// last *composing* keystroke." The window covers normal mid-prompt
// thinking pauses. Submit (plain Enter, not preceded by `\`) explicitly
// resets the timer so the bar fires the moment the AI starts responding.
//
// Tracked separately from `lastInputTime`, which every real keystroke bumps:
// a submit-Enter is input like any other, but it ends the typing, and the
// user is now watching the AI.
const USER_QUIET_MS = 5000;
let lastTypingTime = 0;
// The prompt box belongs to the user from the first text they put there, typed
// or pasted, until they submit (lastTypingTime resets to 0 on submit-Enter). Host
// injections (job notices, branch warnings) hold during that span — a
// paste mid-compose would splice into their text and the auto-CR would
// submit the fragment.
//
// "Composing" is a STATE, not an age. lastTypingTime resets to 0 on a submit,
// so a non-zero value already means typed-and-not-yet-submitted; the old
// 30-minute stale-out on top of it was a clock answering a question the clock
// cannot see. It cannot tell an abandoned half-prompt from a coffee break, and
// it failed in the direction that costs the user: step away mid-sentence, come
// back past the bound, and a notice has been pasted into the line you were
// writing. Holding instead costs a late notice, and the notice is queued, not
// dropped — it lands on the next submit.
//
// The other hazard the bound covered — terminal-protocol auto-responses
// bumping the timer with no human present — is handled at the source
// (isAutoTerminalProtocol gates the bump). The compositions that end WITHOUT a
// submit clear the flag themselves (Ctrl+C / Ctrl+U below), so the hold cannot
// latch on a line the user already wiped.
function userComposing() {
  return lastTypingTime > 0;
}
// Backslash-Enter (`\<Enter>`) is treated as newline by many AI CLIs (Claude
// Code at minimum) — the user is still composing, not submitting. We watch
// the byte immediately preceding `\r` so backslash-Enter keeps the typing
// timer alive. Other newline conventions (Shift+Enter, Alt+Enter via xterm
// modifyOtherKeys) look like plain `\r` to us and will be classified as
// submits — false-positive surface area is small since `\<Enter>` is the
// common convention.
let lastInputByte = '';
// Window-cap state: hidden flag, last user input time (any keystroke from
// the renderer), the periodic refresh timer for active-file timestamps,
// the cap-control file watcher teardown function, and the once-a-minute
// health timer (ghost check + live cap).
let windowHidden = false;
let hiddenAt = null;
let hiddenClock = null; // the input clock's reading then
// Whether this window's picker is showing: it is the picker in front that a
// second Cmd/Ctrl+Shift+N turns into the hidden session used most recently.
let pickerOpen = false;
// This window's timer on the input clock (src/input-clock.js): the clock's
// reading when the user last focused or used it, or its agent last finished a
// turn, and the wall-clock time of that restart, which breaks ties in the
// close order. Auto-hide judges staleness by it (docs/dev/auto-hide.md).
let inputClock = null;
let touchedClock = null;
let touchedAt = 0;
const turnTracker = windowCap.createTurnTracker();
// Overridable so an end-to-end test can outwait it.
const WORKING_GRACE_MS = Number(process.env.AGENT_TERM_WORKING_GRACE_MS) || windowCap.WORKING_GRACE_MS;
let lastInputTime = Date.now();
let lastPromptTime = 0;
let activityRefreshInterval = null;
let capControlWatcherTeardown = null;
let healthCheckInterval = null;
// The compositor session our window was created in, resolved once and then
// frozen. Freezing is the point: if WindowServer restarts under us the window
// is gone and this process is a ghost, so re-reading would let it re-certify
// itself as live. Null off macOS — see src/gui-session.js.
let ownGuiSession;
function getOwnGuiSession() {
  if (ownGuiSession === undefined) ownGuiSession = guiSession.currentGuiSession();
  return ownGuiSession;
}

function isUsableTitle(s) {
  if (!s) return false;
  const t = s.trim();
  if (t.length < 4) return false;
  if (/^([~/]|[a-z]:\\)/i.test(t)) return false;       // raw path: ConPTY's own title is that of wsl.exe
  if (/[@:].*[$#>]\s*$/.test(t)) return false;        // shell prompt-ish
  if (/^[a-zA-Z0-9_.-]+@[a-zA-Z0-9_.-]+/.test(t)) return false; // user@host
  if (t.includes('.agent-term-pid-')) return false;   // the command createPty gives the shell first
  return true;
}

// Which string drives the taskbar icon letters + window-title rest? The
// verbatim first prompt — it's what the user typed and what they
// recognise. Verbatim prompts often contain URLs / paths / @-mentions;
// callers should run them through truncatePathsForTaskbar before splitting.
function identityString() {
  return firstPrompt || '';
}

// The prompts the identity is made of, as text. Surfaces that show the
// identity once (the chrome bar, the thumbnail header) drop these from
// their prompt lists, or the same words would appear twice.
function identityPartSet() {
  if (identityPrompts.length > 0) return new Set(identityPrompts.map(p => p.prompt));
  return new Set(firstPrompt ? [firstPrompt] : []);
}

function cycleIconParams(idx) {
  return {
    hue: (idx * ICON_HUE_STEP) % 360,
  };
}

// Renders the icon and returns { img, n } where n is the actual letter count
// the canvas chose to draw (3 or 4 — whichever fit at the target font size
// without truncation). The caller uses n to keep the window-title "rest"
// in sync with the icon, so the same character never appears in both.
async function makeIconImage(hue, prompt) {
  if (!mainWindow || !mainWindow.webContents) return null;
  const candidates = letterCandidates(prompt);
  const raw = await mainWindow.webContents.executeJavaScript(iconRenderScript(hue, candidates));
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!parsed || !parsed.url) return null;
  const img = nativeImage.createFromDataURL(parsed.url);
  if (img.isEmpty()) return null;
  return { img, n: parsed.n || ICON_LETTERS_N };
}

// Render the CLI brand icon (Claude / Codex / Copilot / Cursor) as a
// 256×256 PNG NativeImage suitable for mainWindow.setIcon. Used pre-prompt
// — before the user has typed anything, the session has no hue identity
// yet, so the taskbar carries the brand of the running CLI — and, underlined
// in the hue, from a first prompt with no words of the user's to the first
// that has some. Returns null for unknown CLIs (caller leaves the icon as it is).
async function makeBrandIconImage(cli, hue = null) {
  if (!mainWindow || !mainWindow.webContents) return null;
  const script = cliIcons.brandIconScript(cli, hue === null ? null : `oklch(${ICON_OKLCH_L}% ${ICON_OKLCH_C} ${hue})`);
  if (!script) return null;
  const raw = await mainWindow.webContents.executeJavaScript(script);
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!parsed || !parsed.url) return null;
  const img = nativeImage.createFromDataURL(parsed.url);
  if (img.isEmpty()) return null;
  return { img };
}

// Windows taskbar icon before any CLI: the picker's list (see
// pickerIconScript), the counterpart of the Dock app tile, or a shell's prompt.
async function makeAppIconImage(shell) {
  if (!mainWindow || !mainWindow.webContents) return null;
  const raw = await mainWindow.webContents.executeJavaScript(shell ? shellIconScript() : pickerIconScript());
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!parsed || !parsed.url) return null;
  const img = nativeImage.createFromDataURL(parsed.url);
  if (img.isEmpty()) return null;
  return { img };
}

// macOS: the per-process Dock tile is the counterpart of the Windows
// taskbar icon. app.dock.setIcon sets the running process's application
// icon (each AgentTerm window is its own process, so each Dock tile is its
// own session), and Cmd-Tab shows the same image. The tile form lives in
// icon-render.js (dockIconScript): hue-filled rounded square with the
// prompt's leading letters, or the CLI brand glyph while the session has no
// name; the glyph on a neutral tile pre-prompt; and before any CLI the app
// tile, session-coloured rows on the neutral tile, or a plain shell's prompt.
async function makeDockIconImage({ hue = null, prompt = '', cli = null, shell = false, folder = '' } = {}) {
  if (!mainWindow || !mainWindow.webContents) return null;
  const script = dockIconScript({
    hue: typeof hue === 'number' ? hue : null,
    letterCandidates: dockLetterCandidates(prompt),
    brandSvg: cliIcons.iconSvg(cli, 256, '#ffffff'),
    shell,
    words: folder || dockWords(prompt),
  });
  if (!script) return null;
  const raw = await mainWindow.webContents.executeJavaScript(script);
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!parsed || !parsed.url) return null;
  const img = nativeImage.createFromDataURL(parsed.url);
  if (img.isEmpty()) return null;
  return { img, words: parsed.words ? nativeImage.createFromDataURL(parsed.words) : null };
}

// The n images on the way from one to the other, for the tile's fade.
function imagesBetween(a, b, n) {
  const [from, to, size] = [a.toBitmap(), b.toBitmap(), a.getSize()];
  return Array.from({ length: n }, (_, i) => {
    const share = (i + 1) / (n + 1);
    const mixed = Buffer.allocUnsafe(from.length);
    for (let at = 0; at < from.length; at++) mixed[at] = from[at] + (to[at] - from[at]) * share;
    return nativeImage.createFromBitmap(mixed, size);
  });
}

const dockTiles = createDockTiles({
  name: APP_NAME,
  isTrusted: () => systemPreferences.isTrustedAccessibilityClient(false),
  log: (line) => log(line),
});
const putUnderBar = createImageUnderBar({ log: (line) => log(line) });
const dockTile = createDockHover({
  look: () => (windowHidden ? null : { point: screen.getCursorScreenPoint(), displays: screen.getAllDisplays() }),
  isMine: dockTiles.isMine,
  set: (img, fading = false) => {
    if (fading && progressBarOn && putUnderBar(img)) return;
    try { app.dock.setIcon(img); } catch {}
    if (progressBarOn) showProgressBar(); // a new image takes it off the tile
  },
  between: imagesBetween,
});

// A tile that comes back does so in its own time.
function claimDockTile(tries = 20) {
  if (windowHidden || dockTiles.claimLast() || tries <= 1) return;
  setTimeout(claimDockTile, 100, tries - 1);
}

// words: the tile while the pointer is on it (dock-hover.js), if it has them.
function setDockIcon(img, words = null) {
  if (process.platform !== 'darwin' || !app.dock || !img) return;
  dockTile.show(img, words);
}

function relativeTime(ageMs) {
  const m = Math.floor(ageMs / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

function formatTooltip() {
  if (!sessionStartTime) return '';
  // Prefer the verbatim user prompt; fall back to the OSC title.
  const body = (sessionNamed && firstPrompt) || lockedTitle || detectedCli;
  if (!body) return '';
  return `${body}\n\nStarted ${relativeTime(Date.now() - sessionStartTime)}`;
}

function refreshTooltip() {
  if (!iconLocked || !mainWindow) return;
  try { mainWindow.setThumbnailToolTip(formatTooltip()); } catch {}
}

// Single source of truth for the "AI working" flag used by the taskbar
// progress bar, the chrome-bar dot, and the thumbnail header. Requires:
//   · A CLI is locked (so shell-only output never fires).
//   · The CLI printed text recently (within PROGRESS_IDLE_MS).
//   · No recognized CLI title explicitly reports idle or waiting for input.
//   · User isn't at the keyboard (within USER_QUIET_MS of the last
//     keystroke). Submit-Enter resets lastTypingTime to 0 so this check
//     passes immediately after the user hits Enter.
function computeIsWorking() {
  return isAgentWorking({ iconLocked, now: Date.now(), lastPrintedTime,
    lastTypingTime, titleWorking: titleActivity.working,
    idleMs: PROGRESS_IDLE_MS, userQuietMs: USER_QUIET_MS });
}

// The same with the user's typing left out of it. computeIsWorking calls the
// window idle while they type, so that their own echo does not show as work.
// That drops in the middle of the agent's turn whenever they type a word to
// it, and what the agent has yet to print is still to come then: a thread's
// reply that leads to the terminal waits by this one (renderer.js,
// terminalPassages). Typing to an idle agent can read as work here where the
// CLI's title does not say; nothing is waited for from before that began.
function computeIsAtWork() {
  return isAgentWorking({ iconLocked, now: Date.now(), lastPrintedTime,
    lastTypingTime: 0, titleWorking: titleActivity.working,
    idleMs: PROGRESS_IDLE_MS, userQuietMs: USER_QUIET_MS });
}

// Build the activity-card payload for the thumbnail renderer. Reads recent
// prompts from the session log, builds a body-list excluding firstPrompt
// (it lives in the header, not the body), and reflects the live working
// state plus the CLI-emitted title pair. Pure data — the canvas script
// lives in prompt-thumbnail.js.
function thumbnailPayload() {
  const isWorking = computeIsWorking();
  const userDataDir = app.getPath('userData');
  let logEntries = [];
  if (sessionIndex !== null) {
    try {
      logEntries = sessionsLog.getRecentPromptsForSession(userDataDir, sessionIndex);
    } catch {}
  }
  const allPrompts = logEntries.filter(p => p && p.prompt);
  const identityParts = identityPartSet();
  // Body list (small thumbnail) shows recent prompts newest-first, EXCLUDING
  // the identity's prompts — they live in the header and shouldn't appear
  // again below.
  const recentPrompts = allPrompts.slice().reverse().filter(p => !identityParts.has(p.prompt));
  // Live-preview timeline: chronological merge of prompts + titles. Titles
  // are filtered to those AFTER firstPrompt's timestamp (boot-banner titles
  // aren't part of the session's narrative) and deduped against repeats.
  // Each event carries a type so the renderer can style prompts vs titles
  // differently — they're independent streams, not 1:1, so we show them
  // interleaved by their natural timing rather than glued together.
  const firstPromptTime = allPrompts.length > 0 ? allPrompts[0].t : 0;
  let allTitles = [];
  if (sessionIndex !== null && firstPromptTime > 0) {
    try {
      allTitles = sessionsLog.getRecentTitlesForSession(userDataDir, sessionIndex, {
        afterTime: firstPromptTime,
      });
    } catch {}
  }
  // AI CLIs commonly emit OSC titles that echo the user's prompt — Claude
  // Code et al. use the title bar as a "current task" indicator and set it
  // to the prompt text when work begins. Those titles show up at multiple
  // timestamps (the CLI alternates between sub-task and high-level task
  // titles), so they can land between subsequent prompts in the activity
  // timeline and read as a duplicate of firstPrompt — violating the
  // chrome top / thumb body / live preview "no repetition" principle.
  // Drop them at the events-build step after normalizing away spinner
  // prefixes, CLI brand labels, and duplicate dot-separated title chunks.
  // This handles raw OSC variants like "Claude Code · X · X" vs "✳ X"
  // as the same semantic title.
  const titleSeen = new Set();
  for (const part of identityParts) {
    const echoKey = aiTitleDedupeKey(part, detectedCli);
    if (echoKey) titleSeen.add(echoKey);
  }
  const filteredTitles = [];
  for (const t of allTitles) {
    // The same read-time repair listSessions applies: a Codex project label
    // or pre-name thread ID already in an older log was never a name for
    // this conversation, so it isn't a beat in its narrative either.
    if (!isConversationTitle(t.title || '', detectedCli)) continue;
    const cleanTitle = cleanAiTitle(t.title || '', detectedCli);
    const key = aiTitleDedupeKey(cleanTitle, detectedCli);
    if (!key || titleSeen.has(key)) continue;
    titleSeen.add(key);
    filteredTitles.push({ ...t, title: cleanTitle });
  }
  // Strip URLs / paths / @-mentions from title text in the activity timeline.
  // Even after the echo filter above, AI titles sometimes embed paths/URLs
  // verbatim — those are visual noise next to the prompt and get collapsed
  // for the activity-timeline render. firstPrompt's refs are still surfaced
  // by the live-preview footer (extracted separately below); titles' embedded
  // refs are dropped here without adding to the footer to keep that list
  // focused on the user's own input.
  const events = [
    ...allPrompts.map(p => ({ type: 'prompt', text: p.prompt, t: p.t || 0 })),
    ...filteredTitles.map(t => ({ type: 'title', text: truncatePathsForTaskbar(t.title), t: t.t || 0 })),
  ].sort((a, b) => a.t - b.t);
  // Small-thumbnail activity list: chronological (oldest first), excludes
  // firstPrompt (it's already in the window's chrome bar / taskbar button
  // — don't repeat). The thumbnail renders bottom-up so the newest activity
  // lands at the bottom edge — matches the way the actual terminal scrolls
  // (most recent at bottom) and stays consistent with the chronological
  // live preview layout.
  const recentActivity = events
    .filter(e => !(e.type === 'prompt' && identityParts.has(e.text)));
  // Pre-prompt state: no captured prompts yet but we have an OSC title.
  // Use the title as the header's "verbatim" stand-in so the card isn't
  // empty during the brief gap between CLI boot and the user's first Enter.
  const headerText = firstPrompt || lockedTitle || '';
  // Compute "what's NOT visible in the chrome top of the thumbnail popup."
  // We put the first TASKBAR_TITLE_REST_MAX chars of firstPrompt's rest
  // into the window title via setTitle(); everything past that point is
  // what the user can't see at the top of the popup. The card surfaces
  // that overflow so chrome-top + card together cover the whole prompt
  // with no overlap. Same input pipeline as the title
  // (truncatePathsForTaskbar of firstPrompt) so the cut point is
  // consistent.
  let firstPromptOverflow = '';
  // Refs (URLs, ≥3-segment paths, @-mentions) in the prompts the identity is
  // made of, whole: the name leaves out what is in front of the user's words.
  // Surfaced verbatim in the live-preview footer so the user can see what was
  // actually referenced.
  let refs = [];
  if (firstPrompt) {
    refs = extractPathsAndUrls(identityPrompts.map(p => p.prompt).join('\n')).refs;
    // firstPrompt-derived identity (verbatim with refs stripped) drives the
    // size-constrained chain: icon letters → window-title chrome → body.
    // The body — the thumb card AND the live-preview top section — both
    // render the SAME overflow text (chars beyond chrome top). They're
    // never visible simultaneously (live preview replaces the thumb), so
    // there's no duplication; the live preview just gets more vertical
    // room before its wrap-and-clip cuts in.
    const titleSource = truncatePathsForTaskbar(firstPrompt);
    // A prompt that is no name is not in the title, so the card has all of it.
    const split = sessionNamed
      ? splitChromeTopAndOverflow(firstLettersAndRest(titleSource, ICON_LETTERS_N).rest, TASKBAR_TITLE_REST_MAX)
      : { overflow: titleSource };
    // Word-boundary cuts read as clean continuations; mid-character
    // fallbacks (taskbar-only, when nothing else fits) get a '…' prefix
    // so the body reads as picking up mid-word from chrome top above.
    // The renderers handle their own pixel-accurate truncation via
    // wrapText + clipWithEllipsis using the same \W word definition —
    // so we hand them the full overflow rather than pre-clipping to a
    // char-count estimate.
    firstPromptOverflow = split.midWord ? '…' + split.overflow : split.overflow;
  }
  // Clipboard images are transport attachments, not prompt prose. New prompt
  // events carry them separately, and only the roomy live-preview reference
  // block surfaces their paths. Legacy events have no attachments field and
  // retain their old text-only rendering without any runtime inference.
  refs.push(...promptThumbnail.imageAttachmentRefs(allPrompts));
  return {
    cli: detectedCli || '',
    isWorking,
    firstPrompt: headerText,
    identityParts: [...identityParts],
    firstPromptOverflow,
    refs,
    recentPrompts,
    recentActivity,
    events,
    lockedTitle: lockedTitle || '',
    sessionStartTime: sessionStartTime || 0,
  };
}

// Render the thumbnail (small) + live-preview (full-window) bitmaps and
// push them to DWM. Two ideas drive this function's gating:
//   · Suppress while focused. The taskbar preview only matters when the
//     user is NOT looking at this window. Re-rendering on every prompt /
//     working flip while the window is in front is pure waste. We set a
//     pending-render flag and defer until the window loses focus.
//   · Live preview at full window resolution. Matching getContentBounds()
//     removes the only ambiguous variable in the MSDN "must not exceed
//     source window" constraint, and tests whether DWM's silent rejection
//     on Win11 is tied to size-mismatch with the source window.
let renderInFlight = false;
let renderQueued = false;
let pendingRender = false;
let everPushed = false;     // first push always happens regardless of focus
let lastPushedPayloadHash = null;
// Cached BGRA buffers for the iconic-representation bitmaps. Both
// surfaces (thumbnail and live preview) go through their respective
// WM_DWMSEND* hooks rather than being pushed eagerly — that matches
// the Microsoft TabThumbnails canonical pattern and avoids the
// thumbnail-cache vs invalidate footgun (any invalidate call would
// otherwise wipe an eagerly-pushed thumbnail until the next state
// change). Both caches are read synchronously inside the hook callbacks
// when DWM requests the bitmap; CreateDIBSection / DwmSet* / DeleteObject
// all run inside the hook, then DWM keeps its own copy.
// Cached HBITMAPs (Win32 GDI handles), pre-built outside the WM_DWMSEND*
// hooks so the hook callbacks themselves just call DwmSet*Bitmap with the
// already-built handle — no CreateDIBSection or memcpy inside the hot path.
// This minimizes our handler latency, which is the controllable portion of
// the Aero Peek white flash. (The other portion — DWM's transition frame
// before it sends the message — is fundamental and can't be eliminated.)
// We own the lifetime: must DeleteObject the old HBITMAP before replacing,
// and free both on window close to avoid leaking GDI objects.
let cachedThumbHBitmap = null;
let cachedLiveHBitmap = null;
// Dimensions retained alongside the handles for diagnostic logging only —
// the HBITMAP itself carries the actual pixel dimensions internally.
let cachedThumbSize = null;    // { width, height } or null
let cachedLiveSize = null;     // { width, height } or null
// Pre-resolved HWND captured at hook-install time so the hook callback
// doesn't have to call getNativeWindowHandle() on every WM_DWMSEND*
// dispatch. Live preview specifically isn't cached by DWM and the hook
// fires on every Aero Peek hover — saving every microsecond reduces the
// visible flash between transition start and our bitmap arriving.
let cachedHwnd = null;
let iconicHooksInstalled = false;
const WM_DWMSENDICONICTHUMBNAIL = 0x0323;
const WM_DWMSENDICONICLIVEPREVIEWBITMAP = 0x0326;
let dwmNativeCallSequence = 0;

// Koffi calls are synchronous on Electron's main thread. A JavaScript timeout
// cannot fire while one is blocked, so persist a boundary immediately before
// and after every DWM/GDI operation. A lone "begin" identifies the native
// boundary at which a hang or crash occurred; a late "end" measures a call
// that eventually recovered. These are rare, event-driven writes rather than
// a polling trace.
function runDwmNativeCall(operation, detail, invoke) {
  const id = ++dwmNativeCallSequence;
  const suffix = detail ? ' ' + detail : '';
  diskLog('[dwm-native] begin id=' + id + ' op=' + operation + suffix);
  const startedAt = process.hrtime.bigint();
  try {
    const result = invoke();
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    diskLog('[dwm-native] end id=' + id + ' op=' + operation +
        ' outcome=returned elapsedMs=' + elapsedMs.toFixed(3) + suffix);
    return result;
  } catch (err) {
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    const message = String(err && err.message ? err.message : err)
      .replace(/[\r\n]+/g, ' ').slice(0, 240);
    diskLog('[dwm-native] end id=' + id + ' op=' + operation +
        ' outcome=threw elapsedMs=' + elapsedMs.toFixed(3) +
        ' error=' + message + suffix);
    throw err;
  }
}

// Debug toggle: when true, the iconic hooks short-circuit without pushing
// any bitmap. Per Microsoft docs, if a window doesn't respond to the
// WM_DWMSENDICONIC* messages, DWM displays its generic preview surface —
// the silver-grey backdrop we suspect causes the residual transition
// flash. This switch is for pixel-picking that exact color: toggle ON,
// hover taskbar / engage Aero Peek, screenshot, sample. Toggled via
// Ctrl/Cmd+Shift+F11 (registered in app.whenReady).
let forceFallbackForScreenshot = false;

// Cheap hash of the payload fields that actually drive the rendered bitmap.
// Skipping renders when this is unchanged means redundant triggers (working
// flip that flaps back, repeat title events, etc.) don't burn CPU on a
// guaranteed-identical bitmap.
function payloadHash(p) {
  return JSON.stringify({
    cli: p.cli, isWorking: p.isWorking, firstPrompt: p.firstPrompt,
    events: (p.events || []).map(e => ({ type: e.type, text: e.text, t: e.t })),
    refs: p.refs || [],
    lockedTitle: p.lockedTitle,
  });
}

async function renderAndPushIconicBitmaps() {
  if (!mainWindow || !mainWindow.webContents || lockedHue === null) return;
  if (!dwm.isSupported) return;  // no-op on non-Windows; saves the renderer roundtrip
  // Suppress while focused (except for the very first push, which seeds the
  // iconic cache so the user gets *something* if they immediately glance
  // at the taskbar). The on('blur') handler fires the deferred push.
  if (everPushed && mainWindow.isFocused()) {
    pendingRender = true;
    return;
  }
  // Coalesce overlapping calls: we re-render on every prompt + activity flip,
  // but the canvas roundtrip is async. If a call comes in while one is in
  // flight, queue a single re-render after it finishes.
  if (renderInFlight) { renderQueued = true; return; }
  renderInFlight = true;
  pendingRender = false;
  try {
    const payload = thumbnailPayload();
    // Skip the render entirely if nothing that affects the bitmap has
    // changed since the last successful push. Cheap hash compare avoids
    // a couple-hundred-ms canvas roundtrip + DWM marshalling cost. The
    // hash includes the display's scale factor so a window move between
    // monitors of different DPIs invalidates the cache (we'd render at
    // a different physical size).
    let displayScale = 1;
    try {
      const d = screen.getDisplayMatching(mainWindow.getBounds());
      if (d && Number.isFinite(d.scaleFactor) && d.scaleFactor > 0) {
        displayScale = d.scaleFactor;
      }
    } catch {}
    const hash = payloadHash(payload) + '@' + displayScale;
    if (everPushed && hash === lastPushedPayloadHash) {
      return;
    }
    // Live preview matches the window's actual content bounds in PHYSICAL
    // pixels, not logical CSS pixels. DWM's compositor operates in
    // physical pixels; pushing a 1707x912 logical bitmap to a 300%-scaled
    // 5120x2880 display means DWM sees a bitmap that's 1/9 the physical
    // area of the source window and silently doesn't display it (the
    // chip-on-grey fallback). Multiply by the matching display's
    // scaleFactor (3 for 300% scale) so the bitmap dimensions equal the
    // window's actual on-screen pixel count.
    // While the window is minimized to the taskbar, Win32 reports the
    // iconic rect (≈ -32000,-32000 with tiny dimensions) and Electron's
    // getContentBounds() can return zero/negative content size. Falling
    // back to a hard-coded 1280x720 here used to poison the live-preview
    // cache with a small bitmap, which DWM then renders 1:1 in the
    // top-left of the larger Aero Peek frame ("not full screen, smaller,
    // aligned to top left"). Skip the render entirely when bounds are
    // unusable — the last good HBITMAP keeps serving, and the 'restore'
    // / 'resize' / 'move' handlers force a fresh render once the window
    // is back to a normal state.
    if (mainWindow.isMinimized && mainWindow.isMinimized()) {
      return;
    }
    let clientW = 0, clientH = 0;
    try {
      const b = mainWindow.getContentBounds();
      clientW = b.width; clientH = b.height;
    } catch {}
    if (clientW <= 0 || clientH <= 0) {
      log('[thumbnail] skipped — getContentBounds invalid (' +
          clientW + 'x' + clientH + '); keeping previous live-preview cache');
      return;
    }
    // Safety margin against rounding overshoot. Electron's getContentBounds
    // returns integer DIPs (1707 wide on a 5120-physical panel at 300% =
    // logical 1706.67 rounded up). Reconstructing physical via *scale
    // gives 5121 — 1 px wider than the actual 5120 panel-aligned client.
    // DWM's "bitmap must not exceed source window" check rejects that 1-px
    // overshoot silently (HRESULT 0 but no display). Floor + subtract 4
    // keeps us safely under the true physical client size; the visible
    // bitmap is essentially full-screen, a few pixels short of the edge.
    const physicalW = Math.max(1, Math.floor(clientW * displayScale) - 4);
    const physicalH = Math.max(1, Math.floor(clientH * displayScale) - 4);
    // Two complementary views:
    //   · Small thumbnail = at-a-glance status card: identity (firstPrompt)
    //     + most recent activity (newest-first) + distilled titles.
    //   · Live preview   = chronological session "story": prompts and
    //     titles interleaved by time, no elision (just stop drawing when
    //     the canvas fills).
    const thumbScript = promptThumbnail.buildScript({ ...payload, width: THUMB_W, height: THUMB_H });
    // Pass the display's scale factor so the live-preview renderer can
    // pick a font size in canvas pixels that displays at terminal-matching
    // CSS-pixel size on screen (16 CSS px × scaleFactor = canvas px).
    const liveScript  = promptThumbnail.buildLivePreviewScript({
      ...payload,
      width: physicalW,
      height: physicalH,
      displayScale,
      thumbWidth: THUMB_W,
      thumbHeight: THUMB_H,
    });
    const [thumbDataURL, liveDataURL] = await Promise.all([
      mainWindow.webContents.executeJavaScript(thumbScript),
      mainWindow.webContents.executeJavaScript(liveScript),
    ]);
    const thumbImg = nativeImage.createFromDataURL(thumbDataURL);
    const liveImg  = nativeImage.createFromDataURL(liveDataURL);
    if (thumbImg.isEmpty() || liveImg.isEmpty()) {
      log('[thumbnail] empty NativeImage from canvas — thumb url len=' +
          (thumbDataURL ? thumbDataURL.length : 'null') +
          ', live url len=' + (liveDataURL ? liveDataURL.length : 'null'));
      return;
    }
    const hwnd = mainWindow.getNativeWindowHandle();
    if (!dwmIconicEnabled) {
      const enableResult = runDwmNativeCall(
        'enableIconicMode', '', () => dwm.enableIconicMode(hwnd));
      dwmIconicEnabled = enableResult.ok;
      log('[thumbnail] enableIconicMode ok=' + enableResult.ok +
          ' has=' + enableResult.has +
          ' force=' + enableResult.force +
          ' disallowPeek=' + enableResult.disallowPeek +
          ' darkMode=' + enableResult.darkMode);
    }
    // Install the iconic-representation message hooks once. DWM sends:
    //   · WM_DWMSENDICONICTHUMBNAIL (0x0323) when it needs the small
    //     thumbnail (cache empty or invalidated).
    //   · WM_DWMSENDICONICLIVEPREVIEWBITMAP (0x0326) on every Aero Peek
    //     hover-into (live preview is never cached).
    // Inside each hook we build a fresh HBITMAP from the cached BGRA and
    // call DwmSet* synchronously. Pushing outside these hooks doesn't
    // work for live preview at all (silently discarded) and would mean
    // an asymmetric eager-push code path for the thumbnail; routing
    // both through their hooks keeps one mental model.
    installIconicHooks();

    const thumbBitmap = thumbImg.toBitmap();
    const liveBitmap  = liveImg.toBitmap();
    const expectedThumb = THUMB_W * THUMB_H * 4;
    const expectedLive  = physicalW * physicalH * 4;
    // Build the HBITMAPs NOW (outside the hooks) so the hook callbacks
    // can push them instantly. Atomic swap: build new, swap into cache,
    // delete previous handles. If a build fails, log and keep the old
    // cache rather than ending up with no bitmap at all.
    const newThumbHBitmap = runDwmNativeCall(
      'buildHBitmap', 'surface=thumbnail size=' + THUMB_W + 'x' + THUMB_H,
      () => dwm.buildHBitmap(thumbBitmap, THUMB_W, THUMB_H));
    const newLiveHBitmap = runDwmNativeCall(
      'buildHBitmap', 'surface=live-preview size=' + physicalW + 'x' + physicalH,
      () => dwm.buildHBitmap(liveBitmap, physicalW, physicalH));
    if (newThumbHBitmap && newLiveHBitmap) {
      const oldThumb = cachedThumbHBitmap;
      const oldLive  = cachedLiveHBitmap;
      cachedThumbHBitmap = newThumbHBitmap;
      cachedLiveHBitmap  = newLiveHBitmap;
      cachedThumbSize = { width: THUMB_W,   height: THUMB_H };
      cachedLiveSize  = { width: physicalW, height: physicalH };
      if (oldThumb) runDwmNativeCall(
        'deleteHBitmap', 'surface=old-thumbnail', () => dwm.deleteHBitmap(oldThumb));
      if (oldLive) runDwmNativeCall(
        'deleteHBitmap', 'surface=old-live-preview', () => dwm.deleteHBitmap(oldLive));
    } else {
      if (newThumbHBitmap) runDwmNativeCall(
        'deleteHBitmap', 'surface=failed-new-thumbnail',
        () => dwm.deleteHBitmap(newThumbHBitmap));
      if (newLiveHBitmap) runDwmNativeCall(
        'deleteHBitmap', 'surface=failed-new-live-preview',
        () => dwm.deleteHBitmap(newLiveHBitmap));
      log('[thumbnail] buildHBitmap failed thumb=' + !!newThumbHBitmap +
          ' live=' + !!newLiveHBitmap);
    }
    // Tell DWM both cached representations are stale so the NEXT display
    // request goes through our hooks. The hooks now push pre-built
    // HBITMAPs directly — sub-millisecond response.
    const invalidated = runDwmNativeCall(
      'invalidateIconicBitmaps', 'source=render', () => dwm.invalidate(hwnd));

    everPushed = true;
    lastPushedPayloadHash = hash;
    log('[thumbnail] cached both HBITMAPs invalidated=' + invalidated +
        ' thumbBytes=' + thumbBitmap.length + '/' + expectedThumb +
        ' liveBytes=' + liveBitmap.length + '/' + expectedLive +
        ' clientLogical=' + clientW + 'x' + clientH +
        ' thumbCachedSize=' + THUMB_W + 'x' + THUMB_H +
        ' liveCachedSize=' + physicalW + 'x' + physicalH +
        ' scale=' + displayScale +
        ' focused=' + (mainWindow.isFocused ? mainWindow.isFocused() : 'n/a'));
  } catch (err) {
    log('[thumbnail] render/push exception: ' + (err && err.message) +
        '\n' + (err && err.stack ? err.stack.split('\n').slice(0, 4).join(' | ') : ''));
  } finally {
    renderInFlight = false;
    if (renderQueued) {
      renderQueued = false;
      // Re-fire so the most recent state (latest prompt / working flip) wins.
      renderAndPushIconicBitmaps();
    }
  }
}

// Register per-message hooks for both DWM iconic-representation
// messages. We use Electron's BrowserWindow.hookWindowMessage (subscribe
// by specific message ID) rather than a koffi-based full WndProc
// subclass for two reasons:
//   · koffi callbacks for cross-thread invocations get queued to the
//     Node main thread — arriving too late to return LRESULT
//     synchronously from WndProc.
//   · A full subclass receives EVERY message (paint, mouse, timers —
//     thousands per second). Per-message hooks fire only when DWM
//     actually needs the bitmap: rare, on-demand.
//
// Inside each callback we build a fresh DIB-section HBITMAP from the
// cached BGRA, call the corresponding DwmSet*Bitmap synchronously, and
// DeleteObject immediately afterwards (DWM makes its own copy per the
// API contract — the Raymond Chen "create / set / delete" pattern).
function installIconicHooks() {
  if (iconicHooksInstalled || !mainWindow) return;
  if (typeof mainWindow.hookWindowMessage !== 'function') return;  // non-Windows
  try {
    // Cache the HWND once now so the hook callbacks don't repeatedly hit
    // getNativeWindowHandle() — that's a Buffer allocation per call, and
    // every microsecond we shave off the live-preview hook reduces the
    // visible flash during Aero Peek transitions.
    cachedHwnd = mainWindow.getNativeWindowHandle();

    // Thumbnail hook — pushes the pre-built thumbnail HBITMAP. No bitmap
    // creation inside the hook, just DwmSetIconicThumbnail with the
    // cached handle. DWM caches the bitmap after our response.
    mainWindow.hookWindowMessage(WM_DWMSENDICONICTHUMBNAIL, () => {
      if (forceFallbackForScreenshot) {
        setImmediate(() => log('[thumb-hook] skipped (forceFallbackForScreenshot=true)'));
        return;
      }
      if (!cachedThumbHBitmap || !cachedHwnd) return;
      const s = cachedThumbSize || { width: 0, height: 0 };
      const ok = runDwmNativeCall(
        'DwmSetIconicThumbnail', 'size=' + s.width + 'x' + s.height,
        () => dwm.pushThumbnailHBitmap(cachedHwnd, cachedThumbHBitmap));
      // Defer log so the hook returns to the OS dispatcher promptly.
      setImmediate(() => {
        log('[thumb-hook] push ok=' + ok + ' size=' + s.width + 'x' + s.height);
      });
    });
    // Live preview hook — pushes the pre-built live-preview HBITMAP.
    // DWM does NOT cache live preview, so this hook fires on every Aero
    // Peek hover. The pre-built HBITMAP gives us the fastest possible
    // response (sub-millisecond instead of ~10-30ms with CreateDIBSection
    // + memcpy inside the hook).
    mainWindow.hookWindowMessage(WM_DWMSENDICONICLIVEPREVIEWBITMAP, () => {
      if (forceFallbackForScreenshot) {
        setImmediate(() => log('[live-hook] skipped (forceFallbackForScreenshot=true)'));
        return;
      }
      if (!cachedLiveHBitmap || !cachedHwnd) return;
      const s = cachedLiveSize || { width: 0, height: 0 };
      const ok = runDwmNativeCall(
        'DwmSetIconicLivePreviewBitmap', 'size=' + s.width + 'x' + s.height,
        () => dwm.pushLivePreviewHBitmap(cachedHwnd, cachedLiveHBitmap));
      setImmediate(() => {
        log('[live-hook] push ok=' + ok + ' size=' + s.width + 'x' + s.height);
      });
    });
    iconicHooksInstalled = true;
    log('[iconic-hooks] installed for WM_DWMSENDICONICTHUMBNAIL (0x0323) and WM_DWMSENDICONICLIVEPREVIEWBITMAP (0x0326)');
  } catch (err) {
    log('[iconic-hooks] install failed: ' + (err && err.message));
  }
}

async function tryLockIcon(title, takesPaste) {
  if (iconLocked || !mainWindow || !isUsableTitle(title)) return;
  // A shell can have the line that starts the CLI for a title as it runs it, and whether the
  // CLI comes up is still to be seen. The shell takes no pastes by then. A CLI does, whose own
  // title may read the same: Codex in a folder named codex.
  if (!takesPaste && launchLine.includes(title.trim())) return;
  // Gate on detectedCli: only treat an OSC title as "AI CLI booted" when we
  // know a CLI was invoked (either via the picker or typed in shell). Shells
  // often emit OSC titles for the cwd (e.g., "agent-term"), which would
  // otherwise consume a session-index slot for a non-CLI window.
  if (!detectedCli) return;
  appIcon = null;
  iconLocked = true;          // claim the lock synchronously to prevent re-entry while the canvas renders
  lockedTitle = title;
  sessionStartTime = Date.now();

  // Deferred-identity policy: sessionIndex, hue, the active-file entry,
  // the "started" + "cli" log events, and the window-cap machinery do NOT
  // fire here. They wait for onPromptCaptured. Rationale: a CLI window
  // that boots but never gets a prompt shouldn't consume a hue rotation
  // slot or count toward the window cap — it's a transient pre-session.
  // Taskbar identity in this pre-prompt state is the CLI's brand icon
  // (Claude / Codex / Copilot / Cursor); when the first prompt arrives,
  // onPromptCaptured does the deferred work and replaces the brand icon
  // with the chip (letters + hue underline).
  if (detectedCli) {
    (async () => {
      try {
        if (process.platform === 'darwin') {
          const result = await makeDockIconImage({ cli: detectedCli });
          if (result) setDockIcon(result.img);
        } else {
          const result = await makeBrandIconImage(detectedCli);
          if (result) setWindowIcon(result.img);
        }
      } catch {}
    })();
  }

  if (promptCapture) promptCapture.notifyCliStarted();
  // Push the initial activity card (just the title, until prompts arrive).
  renderAndPushIconicBitmaps();
  refreshTooltip();
  if (!tooltipInterval) tooltipInterval = setInterval(refreshTooltip, 60_000);
  syncChromeState();
}

// Once the first prompt arrives, promote the window from "pre-session"
// to a real session: assign a sessionIndex + hue, write the active file,
// append the started/cli/title log events, and turn on the window-cap
// machinery. Idempotent — onPromptCaptured calls this once on the first
// captured prompt; resumeFromSession does its own equivalent setup along
// an inherited path.
// Read the hues of every currently-live session — used as the reference
// set for max-min hue selection. Live = active file present, pid alive,
// bootTime matches. Hue lookup falls through to listSessions (the log
// always has hue from the "started" event), so this works even if the
// active file pre-dates the hue-in-active-file change.
function getActiveSessionHues(userDataDir) {
  try {
    const liveIds = new Set(
      windowCap.listLiveRecords(userDataDir).map(r => r.id),
    );
    if (liveIds.size === 0) return [];
    const out = [];
    for (const s of sessionsLog.listSessions(userDataDir)) {
      if (!liveIds.has(s.id)) continue;
      if (typeof s.hue === 'number') out.push(s.hue);
    }
    return out;
  } catch {
    return [];
  }
}

function assignSessionIdentity() {
  if (sessionIndex !== null && activeFileWritten) return;
  if (sessionIndex === null) sessionIndex = sessionsLog.claimSessionId(app.getPath('userData'));
  // Dynamic max-min hue pick: choose the hue furthest from any currently-
  // live session's hue. When there are no concurrent sessions, the very
  // first session ever uses START_HUE (sky/cyan, a productivity-tool
  // primary); subsequent solo sessions fall back to the legacy index-
  // based cycle for backward compatibility.
  const userDataDir = app.getPath('userData');
  const activeHues = getActiveSessionHues(userDataDir);
  const fallback = sessionIndex === 0 ? START_HUE : cycleIconParams(sessionIndex).hue;
  const hue = pickNextHue(activeHues, fallback);
  lockedHue = hue;
  if (!activeFileWritten) {
    sessionsLog.writeActiveFile(userDataDir, sessionIndex, {
      pid: process.pid,
      bootTime: sessionsLog.currentBootTime(),
      guiSession: getOwnGuiSession(),
      processStartedAt: PROCESS_STARTED_AT,
      token: agentSessionId,
      hue,
      lastWorkingAt: lastPtyOutputTime,
      touchedClock,
      touchedAt,
      hiddenAt: null,
    });
    activeFileWritten = true;
    sessionsLog.appendEvent(userDataDir, { e: 'started', id: sessionIndex, hue, token: agentSessionId });
    if (detectedCli) {
      sessionsLog.appendEvent(userDataDir, { e: 'cli', id: sessionIndex, cli: detectedCli, options: startOptions });
    }
    // The CLI runs as the shell's foreground child, so the shell's cwd is
    // frozen at the directory the CLI was launched from — sample it now
    // (POSIX on both platforms: /proc/<pid>/cwd in WSL, lsof on macOS) so a
    // resume can cd back before relaunching.
    const cwdSessionId = sessionIndex;
    getPrimaryCwd().then((cwd) => {
      if (cwd) {
        if (sessionIndex === cwdSessionId) sessionCwd = cwd;
        sessionsLog.appendEvent(userDataDir, { e: 'cwd', id: cwdSessionId, cwd });
      }
    }).catch(() => {});
    startCapControlWatcher();
    startCapTimers();
  }
}

// Render the taskbar icon (3-4 letter chip + hue pill) and update the window
// title's "rest" from the current identity string (the first prompt).
// Idempotent — safe to call on first-prompt capture, on a grace-window title
// upgrade, or on resume. The icon canvas reports which letter-count candidate
// (3 or 4) it actually drew so the title-rest starts from the matching index.
// macOS window title. The native title bar sits directly above the chrome
// band, which already shows the verbatim prompt (or "waiting for prompt…"),
// so the title must not repeat either. It also can't host the icon-letter
// split (setIcon is a Windows/Linux API; the letters go on the Dock tile
// instead, see makeDockIconImage). It carries what the band doesn't show:
// the CLI name plus the CLI's latest distilled OSC task title, drifting as
// the session progresses ("claude · Fix window titles"). Before the first
// conversation title — or while the OSC title is a brand, project label,
// or unnamed Codex thread UUID — it's the CLI name alone. The Dock's
// window list uses this same title, so apply the session-log predicate here.
function macWindowTitle() {
  const subject = isConversationTitle(lockedTitle, detectedCli)
    ? cleanAiTitle(lockedTitle, detectedCli) : '';
  if (detectedCli && subject) return `${detectedCli} · ${subject}`;
  return detectedCli || subject;
}

// Recompose the darwin title from current state. Returns true when darwin
// owns the title (callers skip their platform-default setTitle), false
// elsewhere. Empty compositions (shell window, nothing locked) leave the
// existing title untouched so shell OSC passthrough survives.
function syncMacWindowTitle() {
  if (process.platform !== 'darwin') return false;
  if (mainWindow) {
    const t = macWindowTitle();
    if (t) { try { mainWindow.setTitle(t); } catch {} }
  }
  return true;
}

function renderIdentityIconAndTitle() {
  const text = identityString();
  if (!mainWindow || !text) return;
  const named = sessionNamed;
  // The verbatim prompt typically contains URLs/paths/@-mentions that
  // need stripping for the size-constrained surfaces.
  const displayText = truncatePathsForTaskbar(text);
  if (syncMacWindowTitle()) {
    if (lockedHue === null) return;
    (async () => {
      try {
        const result = await makeDockIconImage({ hue: lockedHue, prompt: named ? displayText : '', cli: detectedCli });
        if (result) setDockIcon(result.img, result.words);
      } catch {}
    })();
    return;
  }
  if (lockedHue !== null) {
    (async () => {
      try {
        const result = named ? await makeIconImage(lockedHue, displayText)
          : await makeBrandIconImage(detectedCli, lockedHue) || await makeIconImage(lockedHue, '');
        if (result && mainWindow) {
          if (!setWindowIcon(result.img)) return;
          if (!named) { mainWindow.setTitle(detectedCli || ''); return; }
          const { rest } = firstLettersAndRest(displayText, result.n);
          // Match the split used by thumbnailPayload so chrome top and
          // card overflow line up exactly — one cut, two surfaces.
          const split = splitChromeTopAndOverflow(rest, TASKBAR_TITLE_REST_MAX);
          const titleText = split.midWord ? split.title + '…' : split.title;
          try { mainWindow.setTitle(titleText); } catch {}
        }
      } catch {}
    })();
  } else {
    // No hue (shouldn't happen post-assignSessionIdentity, but be safe): default to N=3.
    const { rest } = firstLettersAndRest(displayText);
    const split = splitChromeTopAndOverflow(rest, TASKBAR_TITLE_REST_MAX);
    const titleText = split.midWord ? split.title + '…' : split.title;
    try { mainWindow.setTitle(titleText); } catch {}
  }
}

// start: where the user's own words begin in it, -1 for none.
function onPromptCaptured(promptText, mentions = null, attachments = [], start = 0) {
  if (typeof promptText !== 'string' || !promptText) return;
  setViewerAutoOpenArmed(true);
  const isFirst = !firstPrompt;
  lastPromptTime = Date.now();

  if (isFirst) assignSessionIdentity();

  if (sessionIndex !== null) {
    const event = { e: 'prompt', id: sessionIndex, prompt: promptText, ...(start ? { start } : {}) };
    if (Array.isArray(attachments) && attachments.length > 0) {
      event.attachments = attachments;
    }
    sessionsLog.appendEvent(app.getPath('userData'), event);
    scheduleConversationProbe();
  }

  // How often a Tab-completed @ mention survives into the prompt. A dropped
  // query is a reference this prompt cannot carry — to the live preview's ref
  // rows, or to the log line above — so the rate it happens at decides whether
  // recovery is worth hardening against edits and a composer that moved.
  // Only the query is named: the path that replaced it is what we could not read.
  if (mentions) {
    log('[prompt-capture] tab mention:', mentions.recovered ? 'recovered from the composer'
      : mentions.dropped.length ? 'dropped ' + mentions.dropped.join(' ')
        : 'kept as typed');
  }

  // The identity takes this prompt while it is still short (session-
  // identity.js): the same rule the fold applies to the log, so this window
  // and the picker name the session alike. Growth re-renders the surfaces
  // the first prompt did; the letters in front, once there, stay as they were.
  let identityGrew = false;
  if (!identityComplete) {
    identityPrompts.push({ prompt: promptText, t: lastPromptTime, start });
    const identity = identityFromPrompts(identityPrompts);
    identityPrompts = identity.prompts;
    identityComplete = identity.complete;
    sessionNamed = identity.named;
    if (!isFirst && identity.text !== firstPrompt) identityGrew = true;
    firstPrompt = identity.text;
  }

  if (isFirst) {
    // The boot vocabulary closes here — from now on, arriving OSC titles
    // outside it are logged as the session's drifting title (see the
    // set-title handler).
    // The title on screen right now is the CLI's current name for what it
    // is running. On a fresh start that is the brand banner: its key is
    // empty and nothing is logged. When the user resumed a conversation in
    // the CLI's own dialog before typing here (attaching this window to a
    // conversation started outside agent-term), the CLI has already
    // re-emitted that conversation's topic. That is a real name, the one
    // its resume dialog lists, so it is logged after the prompt, where the
    // fold takes it as the identity title, and released from the boot
    // vocabulary so its re-emissions and returns keep logging as drift.
    const onScreenKey = aiTitleDedupeKey(lockedTitle || '', detectedCli);
    if (onScreenKey && isConversationTitle(lockedTitle, detectedCli) && sessionIndex !== null) {
      bootTitleKeys.delete(onScreenKey);
      lastTitleEventKey = onScreenKey;
      sessionsLog.appendEvent(app.getPath('userData'), {
        e: 'title', id: sessionIndex, title: lockedTitle,
      });
      scheduleCodexLookup(lockedTitle);
    }
    // Window title is the "rest" of the identity string — everything past
    // the first N letters that the icon ended up drawing (N is 3 by default,
    // 4 if there was room). Together: [icon: "Mig"] + "rate the database…" =
    // "Migrate the database…", or [icon: "Migr"] + "ate the database…".
    // We render the icon first so we know the chosen N; the title is set
    // from the same N, keeping the icon and title text in sync. Identity
    // is the verbatim first prompt.
    renderIdentityIconAndTitle();
    syncChromeState();
  } else if (identityGrew) {
    renderIdentityIconAndTitle();
    syncChromeState();
  }

  // Re-render thumbnail (timeline) with the latest prompts and push fresh
  // bitmaps to DWM. Done for both first and follow-up captures so the
  // taskbar thumbnail body always reflects the current conversation.
  renderAndPushIconicBitmaps();
  refreshTooltip();

  // Stream side: the first prompt registers the run with the hub, and a later
  // one tells it the name, if that changed.
  if (streamState) streamState.setTitle(sessionNamed ? firstPrompt : detectedCli);
}

function onShellCommandTyped(cmd) {
  // Most recent pre-cliStarted shell command wins. If it matches a known CLI
  // invocation pattern, remember it for the eventual "cli" log entry, and
  // show the CLI as starting: the chrome band's waiting state at once, and in
  // the title bar too, so the taskbar button doesn't briefly flash whatever
  // the CLI sets first (darwin: the band shows the waiting state, so the title
  // is the CLI name alone). A launch typed by hand and one typed by the picker
  // both arrive here, so both start the same way.
  const cli = detectCli(cmd);
  // A plain shell command is a turn; a CLI launch may reprint a conversation.
  setViewerAutoOpenArmed(!cli);
  if (!cli) { noteShellFolder(); return; }
  detectedCli = cli;
  launchLine = cmd;
  if (pageToFill && pageToFill.cli !== cli) pageToFill = null;
  applyAppIcon();
  startOptions = launchOptions(cmd);
  pickerOpen = false; // the page closes it at the state below
  clearTerminalForNextSession();
  watchCliStart();
  titleActivity.reset();
  syncChromeState();
  try {
    if (mainWindow) {
      mainWindow.setTitle(process.platform === 'darwin' ? cli : cliIcons.waitingTitle(cli));
    }
  } catch {}
}

// Take over the identity of an existing session (called when the user picks
// a past session from the picker). Reuses the same id / hue / prompt so the
// session continues in the log as the same record, and the active-file under
// the original id makes other windows show it as currently active.
function resumeFromSession(picked) {
  if (!mainWindow) return;
  pageToFill = null;
  appIcon = null;
  iconLocked = true;
  activeFileWritten = true;
  sessionIndex = picked.id;
  lockedHue = (typeof picked.hue === 'number') ? picked.hue : null;
  lockedTitle = picked.title || null;
  firstPrompt = picked.prompt || null;
  // The identity's prompts come along, with their times: one that is still
  // short and young keeps taking prompts here, as the fold will.
  identityPrompts = Array.isArray(picked.identityPrompts) && picked.identityPrompts.length
    ? picked.identityPrompts.map(p => ({ ...p }))
    : (firstPrompt ? [{ prompt: firstPrompt, t: picked.startedAt || 0 }] : []);
  ({ complete: identityComplete, named: sessionNamed } = identityFromPrompts(identityPrompts));
  sessionCwd = picked.cwd || shellStartCwd();
  sessionConversation = picked.conversation || null;
  detectedCli = picked.cli || null;
  startOptions = [];
  titleActivity.reset(); // a saved title describes the old process, not its new run
  setViewerAutoOpenArmed(false); // the CLI is about to reprint this conversation
  sessionStartTime = Date.now();
  // No boot vocabulary on resume (firstPrompt is inherited, so collection
  // never opens): banner junk in the title log is instead caught by the
  // brand-label cleaning at display and match time. The CLI re-emits its
  // canonical title shortly after resuming (Claude re-sends the topic
  // title on --resume), so the drifting title recovers on its own.

  const userDataDir = app.getPath('userData');
  // The token is part of the identity a resume inherits: agent-lock's owner
  // record and agent-jobs' events carry it, so the resumed window keeps
  // answering to it.
  if (picked.token) agentSessionId = picked.token;
  try {
    sessionsLog.writeActiveFile(userDataDir, picked.id, {
      pid: process.pid,
      bootTime: sessionsLog.currentBootTime(),
      guiSession: getOwnGuiSession(),
      processStartedAt: PROCESS_STARTED_AT,
      token: agentSessionId,
      lastWorkingAt: lastPtyOutputTime,
      touchedClock,
      touchedAt,
      hiddenAt: null,
    });
  } catch (err) {
    console.warn('[main] resumeFromSession: writeActiveFile failed:', err && err.message);
  }
  // Same cap machinery as a fresh session.
  startCapControlWatcher();
  startCapTimers();

  // Render + apply icon and thumbnail bitmap in the background. The icon
  // uses identityString() (the first prompt) so the resumed window's icon
  // matches what the original session showed. Doesn't block the resume
  // keystroke flow.
  renderIdentityIconAndTitle();
  renderAndPushIconicBitmaps();

  if (promptCapture) {
    promptCapture.notifyCliStarted();
    // Don't lock — keep capturing so follow-up prompts from the resumed
    // session feed the thumbnail timeline. onPromptCaptured branches on
    // whether firstPrompt is already set (it is, from the picked session)
    // and treats new captures as timeline-only entries.
  }
  // Stream side: in the union model, each resume registers a fresh
  // runId → a new tile in the viewer. Stale tiles age out (24h) or get
  // deleted from the viewer's per-card delete button. We don't inherit
  // anything across resumes — keeps the source-side state model trivial
  // and sidesteps every "two sessions overlapping on one runId" bug.
  if (streamState && firstPrompt) streamState.setTitle(sessionNamed ? firstPrompt : detectedCli);
  refreshTooltip();
  if (!tooltipInterval) tooltipInterval = setInterval(refreshTooltip, 60_000);
  syncChromeState();
}

function showProgressBar() {
  try { mainWindow.setProgressBar(2, { mode: 'indeterminate' }); } catch {}
}

function updateProgressBar() {
  if (!mainWindow) return;
  // Only show the bar once a CLI is running, the PTY is actively producing
  // output, AND the user isn't typing (echo would otherwise trigger it on
  // every keystroke). See computeIsWorking() for the full predicate.
  const isWorking = computeIsWorking();
  if (turnTracker.update(isWorking, titleActivity.working, Date.now())) onTurnEnded();
  if (isWorking !== progressBarOn && streamClient) streamClient.activityChanged();
  const atWorkFlipped = computeIsAtWork() !== agentAtWorkOn;
  if (isWorking && !progressBarOn) {
    showProgressBar();
    progressBarOn = true;
    // Re-render the thumbnail and chrome bar so both reflect the flip.
    renderAndPushIconicBitmaps();
    syncChromeState();
  } else if (!isWorking && progressBarOn) {
    try { mainWindow.setProgressBar(-1); } catch {}
    progressBarOn = false;
    renderAndPushIconicBitmaps();
    syncChromeState();
  } else if (atWorkFlipped) {
    syncChromeState();
  }
}

// Push the current session identity to the renderer's chrome bar (the
// custom titleBarOverlay content). hue / cli / prompt come from the locked
// session state; isWorking is derived from PTY-output recency.
function syncChromeState() {
  if (!mainWindow || !mainWindow.webContents) return;
  const isWorking = computeIsWorking();
  agentAtWorkOn = computeIsAtWork();
  const payload = {
    hue: lockedHue,
    cli: detectedCli || null,
    prompt: firstPrompt || null,
    named: sessionNamed,
    isWorking,
    isAtWork: agentAtWorkOn,
    lock: lockState,
    jobs: jobsState,
    heldReports: heldReportsState,
  };
  if (chromePanel) chromePanel.tellName();
  try {
    mainWindow.webContents.send('chrome-state', payload);
  } catch {}
}

const keptPages = (userDataDir) => pagesBySession(path.join(userDataDir, 'chrome-panel', 'pages'));
function pickerSessionPayload(userDataDir, s, pagesOf) {
  let isHidden = false;
  if (s.isActive) {
    const rec = sessionsLog.readActiveFile(userDataDir, s.id);
    isHidden = !!(rec && rec.hiddenAt);
  }
  return {
    id: s.id,
    hue: s.hue,
    cli: s.cli,
    title: s.title,
    lastTitle: s.lastTitle,
    prompt: s.prompt,
    named: s.named,
    // The prompts the identity is made of; the picker keeps its "last
    // prompt" line for a prompt the identity does not already show.
    identityParts: (s.identityPrompts || []).map(p => p.prompt),
    beforeName: s.beforeName,
    lastPrompt: s.lastPrompt,
    touchedAt: s.touchedAt,
    isActive: s.isActive,
    isHidden,
    capturedBranches: s.capturedBranches || [],
    pages: pagesOf(s.id),
    conversation: s.conversation || null,
  };
}

let pickerCwd = null; // where a new session starts, when it is not where the shell did
let pickerFirst = null; // the session the picker has first of those that no window has
// No CLI runs in the shell and it is not free either: a session is on its way to it, or the
// last one is not done leaving.
let shellReserved = resumeSessionAtStart !== null;
function pickerPayload() {
  const userDataDir = app.getPath('userData');
  const pagesOf = keptPages(userDataDir);
  const sessions = sessionsLog.menuList(userDataDir).map(s => pickerSessionPayload(userDataDir, s, pagesOf));
  // On startup the shell has just spawned, so its cwd is the start dir:
  // read synchronously rather than probing the live process. A reopen
  // passes the live cwd, which a cd in between has moved.
  return { sessions, activeIds: sessions.filter(s => s.isActive).map(s => s.id), cwd: pickerCwd || shellStartCwd() };
}
function showSessionsPicker(cwd = null) {
  if (!mainWindow || !mainWindow.webContents) return;
  // Reflect the picker state in the title bar / button text — until the user
  // chooses something, this is what identifies the window.
  if (!firstPrompt && !detectedCli) {
    try { mainWindow.setTitle('Sessions'); } catch {}
  }
  try {
    pickerCwd = cwd;
    const payload = pickerPayload();
    const first = payload.sessions.find(({ isActive }) => !isActive);
    pickerFirst = first ? { id: first.id, prompt: first.named ? first.prompt : first.cli, cli: first.cli } : null;
    sendFront('show-picker', payload);
    pickerOpen = true;
    applyAppIcon();
    shellReserved = false;
    if (chromePanel) chromePanel.tellName();
  } catch (err) {
    console.warn('[main] showSessionsPicker failed:', err && err.message);
  }
}

// The picker again, while no CLI has started here: the user went to the shell
// (Esc, or a command such as cd) and now wants a CLI launched the picker's way,
// with the line it types. Once a CLI has booted the window is that session's,
// and a fresh picker belongs in a fresh window (Cmd/Ctrl+Shift+N). Reached from
// the chrome bar's start line and Cmd/Ctrl+Shift+S.
async function reopenSessionsPicker() {
  if (iconLocked) return;
  clearPendingLaunchLine();
  let cwd = null;
  try { cwd = await getPrimaryCwd(); } catch {}
  if (iconLocked) return;   // a CLI booted while the cwd was read
  showSessionsPicker(cwd);
}

function chromeBarCopyText() {
  return typeof firstPrompt === 'string' ? firstPrompt : '';
}

function copyChromeBarPrompt() {
  const text = chromeBarCopyText();
  if (text) clipboard.writeText(text);
}

// ---- Window-cap helpers ----

// Refresh our active-file record so other windows judge us from current
// state: whether we are stale or hidden, and where we stand in the close
// order. Called periodically (ACTIVITY_REFRESH_MS) and on hide/show.
function refreshActivityTimestamps() {
  if (sessionIndex === null || !activeFileWritten) return;
  // No window means there is no live session to advertise to the cap or the
  // picker; keeping the record warm would only make it look reachable.
  if (!mainWindow || mainWindow.isDestroyed()) return;
  // A heartbeat is background work: a registry error is logged, never left to
  // surface as an uncaught-exception dialog.
  try {
    heartbeat();
  } catch (err) {
    log('[main] activity heartbeat failed: ' + (err && err.message));
  }
}

function heartbeat() {
  const userDataDir = app.getPath('userData');
  const beat = {
    // Restamp the boot time. It is a derived value that drifts against the wall
    // clock on Windows, so a stamp frozen at window creation ages out of every
    // other window's tolerance; refreshing keeps all live windows agreeing on
    // the current boot. A process cannot outlive a reboot, so restamping can
    // never certify a record from an earlier boot. Deliberately unlike
    // guiSession, which stays frozen so a ghost cannot re-certify itself.
    bootTime: sessionsLog.currentBootTime(),
    lastWorkingAt: lastPtyOutputTime,
    touchedClock,
    touchedAt,
    hiddenAt,
    cameInChromeAt,
  };
  const state = sessionsLog.updateActiveFile(userDataDir, sessionIndex, beat, process.pid);
  if (state === 'merged') return;
  if (state === 'taken') {
    // Another live window holds our id. The picker hands an id out only when
    // its holder reads as dead, so that verdict stands: this window is gone
    // even if its own compositor probe cannot tell.
    exitAsSuperseded('session ' + sessionIndex + ' is held by another window');
    return;
  }
  // The record is gone: reaped by a window that read us as dead, or lost with
  // the userData directory. A reaper may be right, so the compositor check runs
  // before the record is rewritten whole (updateActiveFile only merges).
  if (checkGuiSessionAlive()) return;
  sessionsLog.writeActiveFile(userDataDir, sessionIndex, {
    pid: process.pid,
    guiSession: getOwnGuiSession(),
    processStartedAt: PROCESS_STARTED_AT,
    token: agentSessionId,
    ...(lockedHue !== null ? { hue: lockedHue } : {}),
    ...beat,
  });
}

// ---- Auto-hide (docs/dev/auto-hide.md) ----

// A Chrome panel has the terminal: the user has this session in front of them,
// whatever this window is behind.
const inChrome = () => !!chromePanel && chromePanel.shown();
// Or one has it and shows another session's.
const keptInChrome = () => !!chromePanel && chromePanel.taken();

function getInputClock() {
  if (!inputClock) inputClock = createInputClock(app.getPath('userData'));
  return inputClock;
}

// Input the user gives a web contents of this window: its page, or the
// embedded viewer's. All of it says the user is here (notePresence); pointer
// motion says only that, and does not count as using the window.
function watchUserInput(contents) {
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    noteUserInput();
    notePresence();
  });
  // Where the pointer last was. A move event at the same spot is the page
  // changing under a pointer nobody holds, not the user.
  let pointerAt = '';
  contents.on('before-mouse-event', (event, mouse) => {
    if (mouse.type === 'mouseDown' || mouse.type === 'mouseWheel') {
      noteUserInput();
      notePresence();
    } else if (mouse.type === 'mouseMove') {
      const at = `${mouse.x},${mouse.y},${mouse.globalX},${mouse.globalY}`;
      const moved = pointerAt !== '' && pointerAt !== at;
      pointerAt = at;
      if (moved) notePresence();
    }
  });
}

// ---- Away (viewer-band.js setUserAway) ----
//
// The user is away once this window has had no input for AWAY_MS: no key,
// click or scroll, no pointer moving over it, no focus coming to it. Reading
// gives no input either, so the bound is longer than a page takes to read.
// Away with the terminal ahead of them, the agent having printed real content
// since their last input (lastAgentOutputTime, which spinner frames and idle
// repaints do not move), the renderer holds the viewer band to the split:
// they come back to the terminal's latest beside the viewer. A window where
// nothing printed keeps its band as they left it. Their first input ends it,
// and the renderer hears so ahead of what that input does: watchUserInput is
// registered before the handlers that forward a chord.
// Overridable so an end-to-end test can outwait it.
const AWAY_MS = Number(process.env.AGENT_TERM_AWAY_MS) || 3 * 60 * 1000;
let lastPresenceAt = Date.now();
let awayTimer = null;
let awayTold = false; // what the renderer last heard

function notePresence() {
  lastPresenceAt = Date.now();
  if (awayTold) tellAway(false);
  if (!awayTimer) awayTimer = setTimeout(onAwayTimer, AWAY_MS);
}
// One timer serves a stream of input: it runs out what is left of the bound
// from the latest input rather than restarting on each.
function onAwayTimer() {
  awayTimer = null;
  const left = AWAY_MS - (Date.now() - lastPresenceAt);
  if (left > 0) { awayTimer = setTimeout(onAwayTimer, left); return; }
  syncAway();
}
// As the bound runs out, and at each of the agent's prints after it.
function syncAway() {
  if (awayTold || Date.now() - lastPresenceAt < AWAY_MS) return;
  if (lastAgentOutputTime > lastPresenceAt) tellAway(true);
}
function tellAway(on) {
  awayTold = on;
  log(on ? '[away] user away with the terminal ahead: viewer bands hold to the split' : '[away] user back');
  try {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('viewer-away', on);
  } catch {}
}

// The user acted in this window: count the minute on the shared input clock
// and restart this window's timer at the new reading.
function noteUserInput() {
  try {
    touchedClock = getInputClock().note();
    touchedAt = Date.now();
  } catch (err) {
    log('[auto-hide] input clock update failed: ' + (err && err.message));
  }
}

// Something here wants the user's eye without their acting in this window (it
// opened, it was chosen in a picker, its agent finished a turn in view, the
// phone viewer sent it input, they are at one of its tabs in Chrome): restart
// the timer at the current reading and leave the clock alone.
function restartWindowTimer() {
  try {
    touchedClock = getInputClock().read();
    touchedAt = Date.now();
  } catch (err) {
    log('[auto-hide] input clock read failed: ' + (err && err.message));
  }
}

// Hidden is gone from every surface a click or keystroke could reach: the
// screen, the taskbar or Dock, and Cmd/Alt+Tab. Each session is its own
// process, so on macOS the Dock tile and the Cmd+Tab entry are the app's and
// go with app.dock.hide(). Only the user brings a window back, so it returns
// in front, or behind Chrome when they asked for it there. Out of sight it has its
// terminal, and its tabs in Chrome are with no session (panel/server.js, sightChanged).
function setHidden(hidden, over = null) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (windowHidden === hidden) return;
  windowHidden = hidden;
  hiddenAt = hidden ? Date.now() : null;
  hiddenClock = hidden ? getInputClock().read() : null;
  if (chromePanel) chromePanel.sightChanged();
  if (hidden) {
    // Windows would leave the keyboard with it. One that does not have it must not be
    // told so: that brings the window behind it to the front.
    try { if (process.platform === 'win32' && mainWindow.isFocused()) mainWindow.blur(); } catch {}
    try { mainWindow.hide(); } catch {}
    if (process.platform === 'darwin' && app.dock) {
      try { app.dock.hide(); } catch {}
    }
  } else if (process.platform === 'darwin' && app.dock) {
    try {
      if (restoreNamedBundleLink(process.execPath, { fs })) log('[auto-hide] made the AgentTerm.app link again');
    } catch (err) {
      log('[auto-hide] AgentTerm.app link failed, the Dock tile will not return: ' + (err && err.message));
    }
    dockTiles.expect();
    Promise.resolve()
      .then(() => app.dock.show())
      .then(claimDockTile)
      .catch((err) => log('[auto-hide] dock show failed: ' + (err && err.message)))
      .then(() => showWindow(over));
  } else {
    showWindow(over);
  }
  refreshActivityTimestamps();
}

// The checkout as the shell and the agents have it: on Windows it is in WSL.
let shellCheckout = null;
async function checkoutInShell() {
  if (process.platform !== 'win32') return checkoutRoot;
  if (!shellCheckout) shellCheckout = await wslExec(['wslpath', '-u', checkoutRoot.replace(/\\/g, '/')]);
  return shellCheckout;
}
ipcMain.handle('help-page', async (_event, name) => (isHelpPage(name) ? helpPage(name, await checkoutInShell()) : null));

// ---- New code (src/new-code.js) ----
//
// A window that has its session in front of the user says so once AgentTerm's
// code has changed, with a restart on it: when the window or its terminal comes
// to the front, and when the agent ends a turn. Not while the agent works, since
// a restart ends that. It stays until it is dismissed.
let newCode = null;
function watchNewCode() {
  if (app.isPackaged) return;
  newCode = createNewCode({
    startedAt: PROCESS_STARTED_AT,
    changedAt: latestCheckoutChange,
    read: async () => {
      const { code, stdout } = await posixSh(`cd ${shellEscape(await checkoutInShell())} && ${CHECK_COMMAND}`);
      return code === 0 ? readCheck(stdout) : null;
    },
  });
}
// Whether this window goes over to the code as it is now by itself.
async function outOfDate() {
  const news = newCode && await newCode.news();
  return !!news && !news.uncommitted;
}
const canTellNewCode = () => sessionIndex !== null && activeFileWritten && !agentBusy()
  && ((!!mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) || inChrome());
async function tellNewCode() {
  const news = newCode && await newCode.toTell(canTellNewCode);
  if (!news) return;
  log('[new-code] the code changed since this window started' + (news.uncommitted ? '; some of it is not committed' : ''));
  sendFront('new-code', { ...news, options: startOptions });
}

// over: another window (its getMediaSourceId) to come right in front of, and
// not in front of the user, who has that one's terminal in Chrome.
function showWindow(over = null) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (over) { showOver(over); return; }
  try { mainWindow.show(); } catch {}
  // Another process (the picker's window) is in front; take activation
  // from it, which a plain focus() does not do across apps on macOS.
  if (process.platform === 'darwin') {
    try { app.focus({ steal: true }); } catch {}
  }
  try { mainWindow.focus(); } catch {}
  // The taskbar button or Dock tile is a new one: draw on it again what this
  // window had drawn on the old.
  dockTile.redraw();
  if (progressBarOn) showProgressBar();
}

function showOver(over) {
  try {
    if (process.platform !== 'darwin') mainWindow.showInactive();
    mainWindow.moveAbove(over); // on macOS this shows it
  } catch (err) {
    log('[main] could not open right over the other window: ' + (err && err.message));
    try { mainWindow.showInactive(); } catch {}
  }
}

// Why this window stays when asked to hide, or null when it may hide. The
// asking window judged the registry, which is up to a heartbeat old; this
// re-judges from live state.
function hideRefusal() {
  if (!mainWindow || mainWindow.isDestroyed()) return 'no window';
  if (mainWindow.isFocused()) return 'focused';
  // A full-screen window has to leave full screen to hide, which may switch
  // the user to its Space; it stays until a prototype settles that.
  if (process.platform === 'darwin' && mainWindow.isFullScreen()) return 'full screen';
  if (computeIsWorking()) return 'working';
  const self = { touchedClock, lastWorkingAt: lastPtyOutputTime };
  const judged = { clock: getInputClock().read(), now: Date.now(), workingGraceMs: WORKING_GRACE_MS };
  if (!windowCap.isHideCandidate(self, judged)) {
    return 'not stale';
  }
  return null;
}

// Its tabs in Chrome close with it. The user is not asked, so one with text they have not
// sent keeps the window.
async function hideIfStale() {
  let refusal = hideRefusal();
  const tabs = !refusal && chromePanel ? await chromePanel.tabsToClose() : [];
  if (tabs.length) {
    refusal = tabs.some(({ unsent }) => unsent !== false) ? 'text not sent in a tab' : hideRefusal(); // the user may be at it since
    if (!refusal) await chromePanel.closeTabs();
  }
  if (refusal) {
    log('[auto-hide] asked to hide session ' + sessionIndex + '; staying: ' + refusal);
    return;
  }
  log('[auto-hide] hiding session ' + sessionIndex + ' (timer ' + touchedClock + ')');
  setHidden(true);
}

// An opening: this window just joined the taskbar or Dock by the user's hand,
// as a new window or one brought back from a picker. The number of windows
// only grows here and the taskbar is already changing, so this is when stale
// windows are asked to step aside. Each re-checks itself before it hides.
function tidyStaleWindows() {
  try {
    const userDataDir = app.getPath('userData');
    const records = windowCap.listLiveRecords(userDataDir);
    const ids = windowCap.pickStaleWindows(records, {
      clock: getInputClock().read(),
      now: Date.now(),
      ignoreId: sessionIndex,
      workingGraceMs: WORKING_GRACE_MS,
    });
    for (const id of ids) windowCap.sendControl(userDataDir, id, 'hide');
    if (ids.length) log('[auto-hide] asked stale sessions to hide: ' + ids.join(', '));
  } catch (err) {
    log('[auto-hide] tidy failed: ' + (err && err.message));
  }
}

// The user chose this session in a picker ('show' control message), which may
// be in Chrome: the terminal goes there next, and the window comes `over` the
// picker's.
function bringForward({ over = null } = {}) {
  restartWindowTimer();
  if (windowHidden) setHidden(false, over);
  else if (!over) showWindow();
  tidyStaleWindows();
}

// In Chrome, the session's panel comes to the front on its tab, and this window
// stays as it is. False where no panel has it, or could not.
let cameInChromeAt = null;
async function goToItsTab(why, tab = null) {
  if (!keptInChrome()) return false;
  if (!(await chromePanel.comeForward({ tab }))) {
    log('[panel] session ' + sessionIndex + ' ' + why + '; Chrome did not come forward');
    return false;
  }
  log('[panel] session ' + sessionIndex + ' ' + why + '; Chrome comes forward with it');
  cameInChromeAt = Date.now();
  restartWindowTimer();
  refreshActivityTimestamps();
  return true;
}
// A picker brings this session back ('show' control message). From one that is in
// Chrome too, the panel goes there by itself (leaveFor). Whatever the code has become
// meanwhile, it comes back as it is, and the notice offers the restart.
async function comeBack(message) {
  if (!message.over && await goToItsTab('was picked')) return;
  bringForward(message);
}

// Whether the agent works, also while the user types a word to it.
function agentBusy() {
  return computeIsAtWork() || titleActivity.working === true;
}

// What this session has under way that ends when its CLI does: 'work', 'command'
// (the agent is idle, and a command it started runs on in the background) or null.
// The live cap asks this before it closes a session, as nobody asked for that. The
// repair of a spinning wsl.exe judges by the same record (src/wsl-spin-watch.js). A
// Claude Code is looked for whatever was typed to start it, such as an alias.
const UNDERWAY_TIMEOUT_MS = 5000;
async function underway() {
  if (agentBusy()) return 'work';
  let stdout = null;
  try {
    stdout = await askUnderShell(conversationProbe('claude').script, UNDERWAY_TIMEOUT_MS);
  } catch (err) {
    log('[main] could not ask what the CLI has under way: ' + (err && err.message));
  }
  return agentBusy() ? 'work' : readClaudeUnderway(stdout);
}

// The new-code notice's restart: a window on the current code opens, and once it is
// up it asks this one for the session ('handover'). Until then this window stays as
// it is, so a launch that fails costs nothing. Nothing holds it back: the notice says
// what ends with this window, and the press is the user's word.
let restarting = false;

function restartOnCurrentCode() {
  if (sessionIndex === null || !activeFileWritten) {
    sendFront('restart-failed', 'This window has no session to resume.');
    return;
  }
  log('[restart] session ' + sessionIndex + ' restarts on the current code');
  restarting = true;
  recordPlace();
  launchNewInstance({ resumeSession: sessionIndex, onFail: () => { restarting = false; } });
}

function handOverSession() {
  log('[restart] session ' + sessionIndex + ' closes; its new window resumes it');
  app.quit();
}

// Whether the user is at this window, and whether a Chrome panel shows its terminal, for
// the one that takes its place: that takes up to half a minute to come up, and they may
// have gone elsewhere (opensBehind), or had the terminal back (takeOverSession).
function recordPlace() {
  if (!restarting || !mainWindow || mainWindow.isDestroyed()) return;
  try {
    sessionsLog.updateActiveFile(app.getPath('userData'), sessionIndex, {
      inFront: mainWindow.isFocused(), inPanel: !!chromePanel && chromePanel.shown(),
    }, process.pid);
  } catch (err) {
    log('[restart] could not record where the session is: ' + (err && err.message));
  }
}

// The agent finished a turn. In view, the window gets a full interval from now.
// Hidden, it stays as it is, timer included: the user started none of its
// turns, and output cannot tell a result waiting for them from the CLI's own
// upkeep, such as compacting an idle conversation.
function onTurnEnded() {
  if (windowHidden) {
    log('[auto-hide] turn ended while hidden; session ' + sessionIndex + ' stays hidden');
    return;
  }
  restartWindowTimer();
  tellNewCode();
}

// A hidden session closes once it has gone unused for long, whatever its agent is
// doing, and past MAX_LIVE live sessions the ones whose timers restarted longest ago
// close too. Those may have hidden minutes ago, so one with work under way stays
// until that is done, past the cap meanwhile. Each hidden window checks for itself
// once a minute, so no window closes another. The session is recorded as closed and
// resumes through its CLI, like any closed session.
async function checkHidden() {
  const canClose = () => windowHidden && sessionIndex !== null;
  if (!canClose()) return;
  if (windowCap.isForgotten({ hiddenClock, touchedClock }, getInputClock().read())) {
    closeHidden('unused', 'unused for ' + windowCap.CLOSE_AFTER_MINUTES + ' minutes of the input clock');
    return;
  }
  const isNext = () => canClose()
    && windowCap.capVictims(windowCap.listLiveRecords(app.getPath('userData'))).includes(sessionIndex);
  if (!isNext() || await underway() || !isNext()) return;
  closeHidden('cap', 'more than ' + windowCap.MAX_LIVE + ' sessions are live');
}

function closeHidden(by, why) {
  log('[auto-hide] closing hidden session ' + sessionIndex + ': ' + why);
  closedBy = by;
  app.quit();
}

// The window is gone while the process lives. Two ways in:
//
//   ghost       a compositor crash destroyed the window. Electron does not
//               reliably deliver 'closed' for that (a macOS WindowServer crash
//               takes the NSWindow down behind Chromium's back), so the process
//               keeps running headless: no window, no dock icon, no way for the
//               user to reach it, while its active file still advertises the
//               session and its heartbeat keeps rewriting that file.
//   superseded  another window was handed our session id because we read as
//               dead, and now holds the record. Its verdict stands even when
//               our own compositor probe cannot confirm it.
//
// Both exit. The registry is settled first, then the log line, then the quit:
// nothing on this path may depend on the window, which is the one component
// known to be broken. app.exit is the backstop should the Cocoa quit path
// stall without a compositor. A ghost records `lost`: the user did not close
// it, so `closed` would misstate how it ended.
// A superseded window records nothing: the session continues in its successor.
let headlessExitStarted = false;

function exitHeadless(reason) {
  headlessExitStarted = true;
  stopCapMachinery();
  log('[main] ' + reason + '; this window is gone, exiting');
  setTimeout(() => app.exit(0), 5000);
  app.quit();
}

function exitAsGhost(reason) {
  if (headlessExitStarted) return;
  writeLostSessionEvent();
  exitHeadless(reason);
}

function exitAsSuperseded(reason) {
  if (headlessExitStarted) return;
  activeFileWritten = false;   // the record is the successor's: no 'closed' for it on the way out
  exitHeadless(reason);
}

// Compositor probe: exit as a ghost once the stamp this window was created
// under no longer matches the live compositor. Returns whether an exit began.
// An unknown probe never exits, since a live window must not die on a failed
// probe; it is logged once per streak so a ghost probing blind still leaves a
// trace in the disk log.
// A blind probe never reaps: "unknown" is not "changed". Both blind states are
// re-logged on an interval rather than once, because a ghost's signature is a
// probe that stays blind for hours, and a single line at the start of that
// streak reads exactly like a one-off failure during a compositor restart.
const PROBE_BLIND_RELOG_MS = 10 * 60 * 1000;
let probeBlindLoggedAt = 0;
function logProbeBlind(what) {
  const now = Date.now();
  if (now - probeBlindLoggedAt < PROBE_BLIND_RELOG_MS) return;
  probeBlindLoggedAt = now;
  const why = guiSession.lastProbeError();
  log('[main] ' + what + (why ? ' (' + why + ')' : ''));
}

function checkGuiSessionAlive() {
  const own = getOwnGuiSession();
  if (!own) {
    // Off macOS nothing is stamped and there is nothing to compare. On macOS it
    // means the probe failed at window creation, so this window can never
    // certify itself. The stamp is deliberately not re-read later: adopting the
    // current compositor is exactly how a ghost would certify itself as live.
    if (process.platform === 'darwin') {
      logProbeBlind('no compositor stamp from startup; ghost detection is off for this window');
    }
    return false;
  }
  const current = guiSession.currentGuiSession();
  if (!current) {
    logProbeBlind('compositor probe returned nothing; own stamp ' + own);
    return false;
  }
  probeBlindLoggedAt = 0;
  if (current === own) return false;
  exitAsGhost('compositor session changed (' + own + ' -> ' + current + ')');
  return true;
}

// Overridable so a test can see a hidden session close within seconds.
const HEALTH_CHECK_MS = Number(process.env.AGENT_TERM_HEALTH_CHECK_MS) || 60_000;
function startCapTimers() {
  if (!activityRefreshInterval) {
    activityRefreshInterval = setInterval(refreshActivityTimestamps, windowCap.ACTIVITY_REFRESH_MS);
  }
  if (!healthCheckInterval) {
    // Once a minute: ghost check (exit immediately), hidden sessions to close.
    healthCheckInterval = setInterval(() => {
      checkGuiSessionAlive();
      checkHidden().catch((err) => log('[auto-hide] hidden session check failed: ' + (err && err.message)));
    }, HEALTH_CHECK_MS);
  }
}

function startCapControlWatcher() {
  if (capControlWatcherTeardown || sessionIndex === null) return;
  capControlWatcherTeardown = windowCap.startCapControlWatcher(
    app.getPath('userData'),
    sessionIndex,
    {
      hide: hideIfStale,
      show: comeBack,
      handover: handOverSession,
    },
  );
}

// Closing the last visible window never leaves the user with nothing: a
// fresh window opens on the picker. One rule whether the closed window hid (a
// session, which keeps running) or exited (a window with no session); hidden
// sessions do not count as visible. A typed exit is the way out without a
// fresh window and never comes here.
function noSessionVisible() {
  try {
    const userDataDir = app.getPath('userData');
    sessionsLog.gcActiveFiles(userDataDir);
    return windowCap.shouldRelaunchAfterUserClose(windowCap.listLiveRecords(userDataDir));
  } catch (err) {
    log('[main] visible-window check failed: ' + (err && err.message));
    return true;
  }
}
function openFreshWindowIfNoneVisible() {
  if (!noSessionVisible()) return;
  log('[main] no visible window left; opening a fresh one');
  launchNewInstance({ announce: false });
}

// Closing a session's window hides it, as auto-hide would, whatever its
// agent is doing: the session keeps running and the picker brings it back
// (docs/dev/auto-hide.md). A window with no session has nothing to come back
// as, so it closes.
function hidesOnClose() {
  return sessionIndex !== null && activeFileWritten && !headlessExitStarted;
}

function closeToHidden() {
  log('[auto-hide] window closed; hiding session ' + sessionIndex);
  setHidden(true);
  openFreshWindowIfNoneVisible();
}

// A session's window whose shell is back at its prompt holds no CLI: it
// exited (an update it installed needs a restart), or a resume never got it
// running. Hiding would keep a bare shell alive, so the close ends the
// session as typing `exit` would, and a resume starts the CLI afresh. Asking
// the shell takes a moment, so the close waits for the answer; an unknown
// answer hides, which loses nothing.
let closesForGood = false;
let closing = null;

// The window is the root of its tabs in Chrome, which may be out of sight as it is closed:
// the user says whether they close too, or stay, with no session, or has a look first, at
// one with text not sent if any has. False if the window is to stay. With no panel open
// nothing could close them, and there is nothing to ask.
async function closeItsTabs() {
  const tabs = chromePanel ? await chromePanel.tabsToClose() : [];
  if (!tabs.length || !mainWindow || mainWindow.isDestroyed()) return true;
  const note = ({ unsent }) => (unsent ? ' (has text you haven’t sent)' : unsent === null ? ' (may have text you haven’t sent)' : '');
  const [name, count] = tabs.length === 1 ? ['tab', ''] : ['tabs', `${tabs.length} `];
  const [CLOSE, KEEP, GO, CANCEL] = [0, 1, 2, 3];
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    message: `Close this window’s ${count}Chrome ${name} too?`,
    detail: tabs.map((tab) => tab.title + note(tab)).join('\n'),
    buttons: [`Close ${name}`, `Keep ${name}`, 'Go to tab', 'Cancel'],
    defaultId: CLOSE,
    cancelId: CANCEL,
    noLink: true,
  });
  if (response === CLOSE) await chromePanel.closeTabs();
  if (response === GO) {
    foreground.allowOthers();
    await chromePanel.open(null, { tab: (tabs.find(note) || tabs[0]).id });
  }
  return response === CLOSE || response === KEEP;
}

async function closeWindow() {
  if (!(await closeItsTabs())) return;
  if (!hidesOnClose()) {
    closesForGood = true;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
    return;
  }
  let atPrompt = null;
  try { atPrompt = await shellAtPrompt(); } catch (err) {
    log('[auto-hide] shell probe failed: ' + (err && err.message));
  }
  if (!mainWindow || mainWindow.isDestroyed() || quitting) return;
  if (atPrompt) {
    log('[auto-hide] window closed with its shell at the prompt; closing session ' + sessionIndex);
    closesForGood = true;
    mainWindow.close();
    return;
  }
  if (atPrompt === null) log('[auto-hide] could not tell whether session ' + sessionIndex + ' runs a CLI');
  closeToHidden();
}

// One policy for every new window (Cmd/Ctrl+Shift+N, and the fresh window
// that replaces the last one closed): an established session carries the
// directory its agent was launched from; a launcher/shell with no captured
// initial prompt carries the immutable AgentTerm launch directory.
function successorStartCwd() {
  return chooseSuccessorStartCwd({
    hasCapturedPrompt: firstPrompt !== null,
    sessionCwd,
    launchCwd: shellStartCwd(),
  });
}

// A new window: Cmd/Ctrl+Shift+N, or the fresh one that replaces the last
// window closed. Resolves the latest-code target; the current instance keeps
// running. The child is a whole separate Electron process, so nothing paints
// anywhere until it reaches ready-to-show (a couple of seconds, longer on
// WSL). The renderer bridges that gap with a launch pill; every failure path
// reports back so the pill is replaced by an error instead of dying silently.
// A window leaving the screen has nothing to announce to (`announce: false`):
// its failures go to the log.
//
// The child follows successorStartCwd(): an established agent session carries
// its recorded cwd; a pre-session launcher/shell carries the original launch
// directory even if someone manually cd'd in that shell.
function launchNewInstance({
  announce: announceToWindow = true, resumeSession = null, cwd: cwdOverride = null, readyFile = null, onFail = null,
  why = null, page = null,
} = {}) {
  const inPlace = resumeSession !== null || !!readyFile; // of this one, wherever its terminal is
  const behindChrome = page || (inPlace && (keptInChrome() || resumeSession !== null)); // a page is started from there
  const over = behindChrome && mainWindow && !mainWindow.isDestroyed()
    ? mainWindow.getMediaSourceId() : null;
  const announce = (name, payload) => {
    if (announceToWindow) (inPlace || page ? sendFront : sendWindowFront)(name, payload);
  };
  const fail = (message) => {
    log('[new-instance] ' + message);
    announce('window-failed', message);
    if (onFail) onFail(message);
  };
  let target = { mode: 'electron', execPath: null };
  if (app.isPackaged && process.platform === 'win32') {
    try {
      target = resolveLatestRelaunchTarget(process.execPath, {
        version: app.getVersion(),
      });
    } catch (err) {
      fail('refusing old-code launch: ' + (err && err.message));
      return;
    }
  }
  const cwd = cwdOverride || successorStartCwd();
  // `why` leads the launch pill when the user did not ask for this window.
  announce('window-coming', { cwd, why });
  let child = null;
  try {
    child = spawnNewInstance(process.argv, target.execPath || successorExecPath, {
      cwd: target.execPath ? path.dirname(target.execPath) : undefined,
      env: (cwd || inPlace || page) ? {
        ...process.env,
        ...(cwd ? { AGENT_TERM_START_CWD: cwd } : {}),
        ...(resumeSession !== null ? { AGENT_TERM_RESUME_SESSION: String(resumeSession) } : {}),
        ...(readyFile ? { AGENT_TERM_READY_FILE: readyFile } : {}),
        ...(over ? { AGENT_TERM_OVER: over } : {}),
        ...(page ? { AGENT_TERM_START_PAGE: JSON.stringify(page) } : {}),
        ...(inPlace && keptInChrome() ? { AGENT_TERM_REPLACES: String(process.pid) } : {}),
      } : undefined,
      consoleLog: newConsoleLogPath(),
    });
  } catch (err) {
    fail('launch failed: ' + (err && err.message));
    return;
  }
  log('[new-instance] spawned pid ' + child.pid);
  // Boot watch: a spawn can succeed and still die before its window shows (a
  // bad execPath arrives as an async 'error', a boot crash as an early exit).
  // Only an unclean exit inside the watch window is a failure — exit 0 is the
  // user closing the new window right away. Past the window the child is on
  // its own.
  let bootWatchSettled = false;
  let bootWatchTimer = null;
  const settle = (message) => {
    if (bootWatchSettled) return;
    bootWatchSettled = true;
    clearTimeout(bootWatchTimer);
    if (message) fail(message);
  };
  bootWatchTimer = setTimeout(() => settle(null), 15000);
  child.once('error', (err) => settle('launch failed: ' + (err && err.message)));
  child.once('exit', (code, signal) => {
    if (code === 0) { settle(null); return; }
    settle('exited during startup (' + (code === null ? 'signal ' + signal : 'code ' + code) + ')');
  });
}

// The tile a window carries while it has no session: the picker's list, a
// shell's prompt once the picker is put away, or the mark of a CLI from its
// start on. That one may ask something first (Claude Code, whether to trust the
// folder), and sets no title, which makes it a session, until it is answered.
// In the Dock, the list and the prompt have the folder's name under the pointer.
let appIcon = null;
async function applyAppIcon({ shell = false } = {}) {
  if (iconLocked) return;
  const cli = detectedCli;
  const folder = process.platform === 'darwin' && !cli ? folderName(pickerCwd || shellStartCwd(), homeFolder) : '';
  const icon = `${cli || (shell ? 'shell' : 'picker')} ${folder}`;
  if (icon === appIcon) return;
  appIcon = icon;
  const wanted = () => !iconLocked && appIcon === icon;
  try {
    if (process.platform === 'darwin') {
      const result = await makeDockIconImage({ shell: shell && !cli, cli, folder });
      if (result && wanted()) setDockIcon(result.img, result.words);
    } else if (process.platform === 'win32') {
      const result = cli ? await makeBrandIconImage(cli) : await makeAppIconImage(shell);
      if (result && wanted()) setWindowIcon(result.img);
    }
  } catch {}
}

// One per session: a window whose CLI exited starts over with fresh ones
// (endSessionInPlace).
function newPromptCapture() {
  return createPromptCapture({
    onPrompt: onPromptCaptured,
    onShellCommand: onShellCommandTyped,
    onResumeCommand: () => setViewerAutoOpenArmed(false),
    backslashEnds: () => detectedCli === 'codex',
    classifyPaste: (content) => {
      if (!pendingClipboardImagePaths.delete(content)) return null;
      return { kind: 'image', path: content };
    },
  });
}

function sendToStreamWatch(channel, payload) {
  try { if (mainWindow) mainWindow.webContents.send(channel, payload); } catch {}
}

function newStreamState() {
  return new StreamState({
    client: streamClient,
    getCli: () => detectedCli || null,
    getIsWorking: () => computeIsWorking(),
    getHue: () => (typeof lockedHue === 'number' ? lockedHue : null),
  });
}

// App-level session management must also work while an embedded review or
// remote page owns the keyboard. Attach the same handler to both WebContents.
function handleNewInstanceShortcut(event, input) {
  if (input.type !== 'keyDown') return false;
  const cmdShiftN = (input.control || input.meta) && input.shift
    && (input.key === 'N' || input.key === 'n');
  if (!cmdShiftN) return false;
  event.preventDefault();
  // Pressed again with this window's picker in front, it brings back the
  // hidden session used most recently in place of the picker.
  if (pickerOpen && sessionIndex === null && !iconLocked) bringBackLastHidden();
  else launchNewInstance();
  return true;
}

function writeClosedSessionEvent() {
  writeSessionEndEvent('closed');
}

function writeLostSessionEvent() {
  writeSessionEndEvent('lost');
}

// Leave the registry: release the active record while it is still ours and
// log how the session ended. Idempotent, and a no-op once another window has
// taken the id (releaseActiveFile leaves a record that names another pid).
// `closedBy`, when set, records what closed the session in the user's place.
// The window's timer goes along, since the picker orders ended sessions by it
// as auto-hide and the phone order live ones.
let closedBy = null;
function writeSessionEndEvent(e) {
  if (sessionIndex === null || !activeFileWritten) return;
  const userDataDir = app.getPath('userData');
  try {
    sessionsLog.releaseActiveFile(userDataDir, sessionIndex, process.pid);
    sessionsLog.appendEvent(userDataDir, { e, id: sessionIndex, touchedAt, ...(closedBy ? { by: closedBy } : {}) });
  } catch (err) {
    log('[main] failed to write ' + e + ' event: ' + (err && err.message));
  }
  activeFileWritten = false;
  stopCapMachinery();
}

// Cap-control teardown: the fs.watch handle and the timers must not survive
// the end of the session, whichever way it ended.
function stopCapMachinery() {
  if (capControlWatcherTeardown) { try { capControlWatcherTeardown(); } catch {} capControlWatcherTeardown = null; }
  if (activityRefreshInterval) { clearInterval(activityRefreshInterval); activityRefreshInterval = null; }
  if (healthCheckInterval) { clearInterval(healthCheckInterval); healthCheckInterval = null; }
}

function getShell() {
  if (process.platform === 'win32') {
    // WSL
    return wslExecutable();
  }
  return process.env.SHELL || '/bin/zsh';
}

// A macOS terminal window runs a login shell, as Terminal.app and iTerm2 do:
// /etc/zprofile's path_helper is where the system PATH is built and
// ~/.zprofile is where exports live on this platform. It is also what brings
// back a user's own PAGER or LC_ALL after inheritable-env.js drops a
// launcher's. Linux terminals run interactive shells (GNOME Terminal, Konsole);
// a login bash there reads .bash_profile in place of .bashrc.
function shellArgs() {
  if (process.platform === 'win32') return wslShellArgs();
  if (process.platform === 'darwin') return ['-l'];
  return [];
}

// Phone input reaches the pty in the order the hub drained it. A voice
// transcript waits for its guide lookup before it is written, so everything
// drained after it waits too: a typed line or a key must not overtake it.
let phoneInputTail = Promise.resolve();
function queuePhoneInput(step) {
  phoneInputTail = phoneInputTail.then(step).catch((err) => {
    log('[stream] phone input failed: ' + (err && err.message));
  });
}

// A queued submission ends when its CR has gone out, not when its body has:
// the CR waits for the CLI's echo, and a next input written in that gap
// would join this one in the composer and go out with it as one prompt.
// `write` is a submit writer handed the terminator to use. Resolves whether
// the body was written; a pty gone before the CR never sends it, so past
// the submit's own fallback there is nothing left to wait for.
function submitInTurn(write) {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(giveUp);
      resolve(ok);
    };
    const giveUp = setTimeout(() => settle(true), SUBMIT_FALLBACK_MS + 500);
    const ok = write(() => {
      try { ptyProcess.write('\r'); } finally { settle(true); }
    });
    if (!ok) settle(false);
  });
}

function createWindow() {
  // Custom title-bar: we draw our own session bar (cli + prompt + working
  // dot) into the titleBarOverlay region on Windows. height: 42px fits
  // the terminal's 16px Cascadia Mono with comfortable padding. macOS dev
  // fallback uses default chrome since titleBarOverlay is Windows/Linux only.
  const customTitleBar = process.platform === 'win32' || process.platform === 'linux';
  mainWindow = new BrowserWindow({
    show: false,
    backgroundColor: '#0c0c0c',
    titleBarStyle: customTitleBar ? 'hidden' : 'default',
    titleBarOverlay: customTitleBar ? {
      color: '#0c0c0c',
      symbolColor: '#cccccc',
      // 42px gives 16px Cascadia Mono comfortable breathing room and lets
      // the chip render at 32px — readable next to the terminal body
      // below (also 16px Cascadia Mono). Taller than the native ~32px
      // title bar, but the trade-off prioritizes in-window readability
      // over pixel-cloning the OS chrome.
      height: 42,
    } : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      // Lets the renderer host remote pages in a <webview> (the embedded web
      // page viewer for plain-clicked URLs). The guest keeps its own isolated
      // context (contextIsolation on, nodeIntegration off) by default.
      webviewTag: true,
      // Every window is a live terminal: an agent keeps streaming into it
      // whether or not it is the front window, and the user watches several
      // at once. Chromium's default throttles a backgrounded renderer's
      // timers to ~1/minute and stops its frames, which stalls output and
      // leaves the renderer's pages cold enough to be swapped out — on a
      // memory-tight machine, clicking back into such a window then blocks
      // on faulting tens of MB in from swap and reads as a freeze.
      backgroundThrottling: false,
    },
  });

  promptCapture = newPromptCapture();

  // Streaming pipeline: client handles HTTP to the hub asynchronously;
  // stream-state owns the per-session run lifecycle (runId, registration
  // meta). Both instantiated up-front but stay quiet until the first user
  // prompt fires (see onPromptCaptured → streamState.onPrompt).
  streamClient = new StreamClient({
    onStateChange: (status) => {
      try {
        if (mainWindow && mainWindow.webContents) {
          mainWindow.webContents.send('stream:status', status);
        }
      } catch {}
    },
    // Lets the client re-register transparently if the hub returns 404
    // (process restart, eviction). stream-state holds the last RunMeta.
    getRegistration: () => (streamState ? streamState.getRegistration() : null),
    // Same predicate that drives the Windows taskbar progress bar — surfaced
    // on each heartbeat so the viewer's working indicator stays accurate
    // even during quiet stretches when no block is being pushed.
    getIsWorking: () => computeIsWorking(),
    // The window's auto-hide timer, so the viewer ranks sessions the way
    // auto-hide keeps them in view (docs/dev/auto-hide.md).
    getTouchedAt: () => touchedAt,
    onBehind: () => sendToStreamWatch('stream:begin-anew'),
    onWant: (want) => sendToStreamWatch('stream:want', want),
    // Inputs drain from heartbeat response; write each to the PTY as
    // plain typed characters followed by a CR. NOT bracketed paste:
    // Claude's "paste-then-CR-outside-paste = submit" is Claude-specific,
    // and Copilot/Codex parse the paste but ignore the trailing CR — the
    // prompt ends up sitting in the input field with no submit. Plain
    // typing + Enter is universal across CLIs.
    //
    // Strip any embedded \r/\n in the prompt — a stray newline anywhere
    // in the body would submit early, breaking the rest. The viewer's
    // single-line input enforces this client-side, but a future or
    // malicious client could POST anything to /input; defense in depth.
    onInputs: (inputs) => {
      if (!ptyProcess) return;
      restartWindowTimer();
      queuePhoneInput(async () => {
        for (const raw of inputs) {
          if (!ptyProcess) return;
          if (typeof raw !== 'string' || raw.length === 0) continue;
          // Raw key event (viewer-side ↑/↓/Enter button) — input starts
          // with a control byte (ESC for arrow keys, CR for Enter, etc.).
          // Write verbatim, no auto-CR. Lets the viewer drive interactive
          // TUI navigation (pickers, dialogs) one keypress at a time so
          // the user can see each step and only commit when ready.
          if (raw.charCodeAt(0) < 0x20) {
            let wrote = false;
            try {
              ptyProcess.write(raw);
              wrote = true;
            } catch (err) {
              log('[stream] PTY write failed for raw key: ' + (err && err.message));
            }
            if (wrote && isPlainEnter(raw)) notifyResumeHintSubmit();
            continue;
          }
          // Typed prompt — type as keystrokes + auto-CR via writeAsSubmission.
          const prompt = raw.replace(/[\r\n]+/g, ' ').trim();
          if (!prompt) continue;
          const ok = await submitInTurn((terminator) => writeAsSubmission(prompt, terminator));
          if (ok) noteTyped(prompt + '\r');
          // Every phone prompt is a turn, /resume included: the phone joins a
          // session only after its first prompt, and stopping or resuming the
          // CLI from the phone ends the session it streams, so that path is
          // unsupported rather than checked.
          if (ok) { notifyResumeHintSubmit(); setViewerAutoOpenArmed(true); }
          if (!ok) log('[stream] PTY write failed for remote input');
        }
      });
    },
    // Voice-origin transcripts (hub /voice — voice.md in agent-stream-hub).
    // Prefixed with a reference to the vendored guide, looked up for each
    // transcript (voicePromptLead), so the agent knows the text is raw
    // speech-to-text and repairs it against session context before acting.
    // The transcript starts on its own line — agent-term's convention for
    // injected prompts — delivered via bracketed paste (like the
    // review-comment path) so the embedded newline doesn't submit early.
    // The prefix string is a published contract
    // (voice-to-agent/.maintainer/guide-design.md) — change it there first.
    onVoiceInputs: (transcripts) => {
      if (!ptyProcess) return;
      restartWindowTimer();
      for (const raw of transcripts) {
        if (typeof raw !== 'string') continue;
        const transcript = raw.replace(/[\r\n]+/g, ' ').trim();
        if (!transcript) continue;
        queuePhoneInput(async () => {
          const lead = await voicePromptLead();
          const ok = await submitInTurn((terminator) =>
            writeAsBracketedPasteSubmission(lead + '\n' + transcript, terminator));
          if (ok) noteTyped(transcript + '\r'); // the user's words, without the lead
          if (ok) { notifyResumeHintSubmit(); setViewerAutoOpenArmed(true); }
          if (!ok) log('[stream] PTY write failed for voice input');
        });
      }
    },
  });
  if (streamClient.disabled && streamClient.lastError) log('[stream] ' + streamClient.lastError);

  streamState = newStreamState();

  mainWindow.loadFile(path.join(__dirname, 'index.html'));
  // On Windows maximize() shows the window too, in front and with the keyboard.
  if (placeAtStart.over) mainWindow.setBounds(screen.getDisplayMatching(mainWindow.getBounds()).workArea);
  else mainWindow.maximize();

  // The renderer attaches its stream-status listener during page load,
  // after the constructor's initial _setState (e.g., 'disabled' when
  // hubUrl is missing) has already fired and been dropped. Re-push the
  // current snapshot here so the hollow-grey "disabled" dot is visible
  // for misconfigured machines instead of leaving them looking dead.
  mainWindow.webContents.once('did-finish-load', () => {
    // Leading and trailing newlines so the lines stand clear of whatever the
    // shell has already painted, the same way the exit notice does. The
    // `warn <CODE>` shape is npm's, because this is the console npm would have
    // written to had the window been started from one.
    for (const warning of startupWarnings) {
      try {
        sendTerminalOutput(
          `\r\n[agent-term warn ${warning.code}] ${warning.text}\r\n`);
      } catch {}
    }
    try {
      if (streamClient && mainWindow && mainWindow.webContents) {
        mainWindow.webContents.send('stream:status', streamClient.getStatus());
      }
    } catch {}
    // From the first frame the window carries the app tile, the picker's
    // list: the process's Dock tile on darwin (see makeDockIconImage), the
    // taskbar icon on Windows (see makeAppIconImage). The CLI's mark and
    // then the session hue replace it as the session takes shape.
    applyAppIcon();
  });

  // index.html IS the app: the shell never navigates and never opens a window of
  // its own. So anything that tries is a link — an md-viewer link, a stray anchor,
  // a dropped file — and left alone it would replace the terminal with that page,
  // session and all, with no back button to return. http(s) goes to the browser
  // (same destination as the md viewer's own link clicks); anything else is dropped
  // with a log. Neither hook fires for the app's own loadFile, which is programmatic.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openInRealBrowser(url, 'app window popup');
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (navEvent, targetUrl) => {
    navEvent.preventDefault();
    openInRealBrowser(targetUrl, 'app window navigation');
  });

  // Intercept caret shortcuts here and send IPC to the renderer to trigger the action directly.
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (shouldShowCaretDiagnosticsShortcut(input, process.platform)) {
      event.preventDefault();
      if (mainWindow && mainWindow.webContents) {
        mainWindow.webContents.send('show-caret-diagnostics');
      }
      return;
    }

    if (shouldInsertCaretPositionShortcut(input, process.platform)) {
      event.preventDefault();
      if (mainWindow && mainWindow.webContents) {
        mainWindow.webContents.send('insert-caret-position');
      }
      return;
    }
  });

  // A new window is touched, and its opening is when stale windows step
  // aside (docs/dev/auto-hide.md). Keys, clicks, scrolls, and focus count as
  // using the window; pointer motion alone does not.
  restartWindowTimer();
  watchUserInput(mainWindow.webContents);
  notePresence();
  mainWindow.on('focus', noteUserInput);
  mainWindow.on('focus', notePresence);
  mainWindow.on('focus', tellNewCode);
  mainWindow.on('focus', recordPlace);
  // Windows does not repaint a taskbar button while it asks for attention, as one does
  // whose window opened behind another app: it keeps the icon and the title it had.
  mainWindow.on('focus', () => restoreTaskbarIconAfter('focus'));
  mainWindow.on('blur', recordPlace);
  // The end of each full-screen animation, for a view that takes the screen
  // and has to give it back (src/full-view.js): asked to leave while
  // macOS is still animating in, Chromium loses track of where it is.
  for (const [event, fullscreen] of [['enter-full-screen', true], ['leave-full-screen', false]]) {
    mainWindow.on(event, () => {
      if (!mainWindow.isDestroyed()) mainWindow.webContents.send('window-full-screen', fullscreen);
    });
  }
  mainWindow.on('close', (event) => {
    if (quitting || closesForGood) return;
    event.preventDefault();
    if (!closing) closing = closeWindow().finally(() => { closing = null; });
  });
  // Windows ends the session by closing windows; those closes are real.
  mainWindow.on('session-end', () => { quitting = true; });
  mainWindow.once('ready-to-show', () => {
    if (opensBehind()) showOver(placeAtStart.over);
    else {
      if (placeAtStart.over) mainWindow.maximize();
      mainWindow.show();
    }
    announceWindowReady();
    if (resumeSessionAtStart !== null) takeOverSession(resumeSessionAtStart);
    else {
      if (pageAtStart) startOnPage(pageAtStart);
      else showSessionsPicker();
    }
    tidyStaleWindows();
  });

  // DevTools accelerators. Cmd/Ctrl+Shift+I shrinks the viewer band, so DevTools
  // stays on F12 everywhere and on the native Cmd+Opt+I chord on macOS.
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const k = input.key;
    const cmdOptI = input.meta && input.alt && (k === 'I' || k === 'i');
    if (k === 'F12' || cmdOptI) {
      event.preventDefault();
      try { mainWindow.webContents.toggleDevTools(); } catch {}
      return;
    }
    // Cmd/Ctrl+Shift+U opens the filterable selector over every viewer candidate
    // (the renderer merges scrollback and live extraction); ...+O toggles the
    // band shown/hidden, ...+I toggles its open size golden⇄full.
    const viewerAction = getViewerShortcutAction(input, process.platform);
    if (viewerAction) {
      event.preventDefault();
      try { mainWindow.webContents.send('viewer-shortcut', viewerAction); } catch {}
      return;
    }
    // Cmd/Ctrl+Shift+N: launch a fresh AgentTerm instance alongside this one.
    // It opens on the sessions picker + launcher, like any fresh start.
    if (handleNewInstanceShortcut(event, input)) return;
    // Cmd/Ctrl+Shift+S: the sessions picker again in this window, while no
    // CLI has started here (reopenSessionsPicker). With a CLI running the
    // chord is the terminal's.
    const cmdShiftS = (input.control || input.meta) && input.shift && (k === 'S' || k === 's');
    if (cmdShiftS && !iconLocked) {
      event.preventDefault();
      reopenSessionsPicker();
      return;
    }
    // Cmd/Ctrl+Shift+R was here, and is retired. It predated Shift+N and did
    // the same job worse: both spawn a fresh process that rebuilds every bundle
    // before it opens, so both pick up edited source, and either way you land
    // on the picker and resume. What R added was exiting first, which buys a
    // window you would have closed anyway and costs the one that was already
    // working — a successor that aborts on a bad build leaves nothing behind,
    // and a bad build is exactly what you have just after editing.
  });

  // Iconic-thumbnail focus suppression: while the window is focused we defer
  // renderAndPushIconicBitmaps (pendingRender = true). When the user alt-tabs
  // away the blur event fires this one push — bringing the iconic cache up
  // to date right before they're likely to glance at the taskbar.
  mainWindow.on('blur', () => {
    if (pendingRender) {
      renderAndPushIconicBitmaps();
    }
  });

  // Stamp the compositor session at creation. The ghost check compares
  // against this; a stamp first taken after a compositor crash would match
  // the new compositor and certify a dead window as live.
  getOwnGuiSession();
  // Pair renderer state transitions in the persistent main log. If these fire
  // while the main-loop monitor stays quiet, the renderer/webview is isolated
  // as the failed side of the bridge rather than the Electron main process.
  let rendererUnresponsiveAt = null;
  mainWindow.on('unresponsive', () => {
    rendererUnresponsiveAt = monotonicMs();
    log('[renderer] unresponsive');
    checkGuiSessionAlive();
  });
  mainWindow.on('responsive', () => {
    const elapsed = rendererUnresponsiveAt === null
      ? 'unknown'
      : Math.round(monotonicMs() - rendererUnresponsiveAt) + 'ms';
    rendererUnresponsiveAt = null;
    log('[renderer] responsive after=' + elapsed);
  });
  mainWindow.webContents.on('render-process-gone', (event, details) => {
    log('[renderer] process gone reason=' + (details && details.reason) +
        ' exitCode=' + (details && details.exitCode));
  });

  mainWindow.on('closed', () => {
    // Unhook our window-message subscriptions before the HWND is destroyed.
    if (iconicHooksInstalled && mainWindow && typeof mainWindow.unhookWindowMessage === 'function') {
      try { mainWindow.unhookWindowMessage(WM_DWMSENDICONICTHUMBNAIL); } catch {}
      try { mainWindow.unhookWindowMessage(WM_DWMSENDICONICLIVEPREVIEWBITMAP); } catch {}
    }
    iconicHooksInstalled = false;
    // Free the GDI HBITMAPs we own before the HWND is destroyed.
    if (cachedThumbHBitmap) {
      runDwmNativeCall('deleteHBitmap', 'surface=close-thumbnail',
        () => dwm.deleteHBitmap(cachedThumbHBitmap));
      cachedThumbHBitmap = null;
    }
    if (cachedLiveHBitmap) {
      runDwmNativeCall('deleteHBitmap', 'surface=close-live-preview',
        () => dwm.deleteHBitmap(cachedLiveHBitmap));
      cachedLiveHBitmap = null;
    }
    cachedThumbSize = null;
    cachedLiveSize  = null;
    cachedHwnd = null;
    mainWindow = null;
    if (tooltipInterval) {
      clearInterval(tooltipInterval);
      tooltipInterval = null;
    }
    if (progressInterval) {
      clearInterval(progressInterval);
      progressInterval = null;
    }
    // The window is gone for good: a window with no session closed, or the app
    // is quitting. Record the session's end before tearing down the PTY.
    writeClosedSessionEvent();
    if (ptyProcess) {
      // A headless exit is no user close. The last-window replacement must not
      // run from it: a window opened by a process whose GUI session died
      // inherits that dead session, and several ghosts exiting together would
      // each open one.
      if (!headlessExitStarted) userClosed = true;
      try { ptyProcess.kill(); }
      catch (err) { log('[main] PTY kill during close failed: ' + (err && err.message)); }
    }
  });

  let resizeTimer = null;
  mainWindow.on('resize', () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (mainWindow && ptyProcess) {
        const [width, height] = mainWindow.getContentSize();
        mainWindow.webContents.send('resize', { width, height });
      }
    }, 150);
  });

  // Re-render iconic bitmaps whenever the window size or position changes.
  // The live-preview bitmap is sized to match the window's physical pixels,
  // so a stale cache after resize results in DWM displaying our small old
  // bitmap 1:1 in the top-left corner of a larger Aero Peek area (the
  // "1/4 size top-left" symptom). 'move' is also wired because moving the
  // window to a different monitor can change the display scale factor.
  // Force-bypass the payload-hash cache (the payload didn't change, just
  // the window dimensions) by nulling lastPushedPayloadHash before firing.
  let iconicResizeTimer = null;
  function scheduleIconicReRender() {
    if (iconicResizeTimer) clearTimeout(iconicResizeTimer);
    iconicResizeTimer = setTimeout(() => {
      iconicResizeTimer = null;
      lastPushedPayloadHash = null;
      renderAndPushIconicBitmaps();
    }, 250);
  }
  mainWindow.on('resize',  scheduleIconicReRender);
  mainWindow.on('move',    scheduleIconicReRender);
  // 'resize' doesn't reliably fire on un-minimize when the window
  // restores to the same dimensions it had before. Without an explicit
  // 'restore' handler the live-preview cache would stay stale (or stay
  // skipped, if the last attempt happened while minimized).
  mainWindow.on('restore', scheduleIconicReRender);
}

let wslPidFile = null;

// Where a shell that replaces this window's first one starts: the directory
// the first was in when its session ended (swapShell).
let swappedShellCwd = null;

function ptyStartingCwd() {
  if (swappedShellCwd && process.platform !== 'win32') return swappedShellCwd;
  // A source launch explicitly carries npm's invocation directory. On Windows
  // this option belongs to the Win32 wsl.exe process while wslShellArgs passes
  // the POSIX workspace through --cd; native PTYs use the workspace directly.
  if (!app.isPackaged) {
    if (process.platform === 'win32') return process.cwd();
    return requireSourceStartCwd();
  }
  // Packaged GUI launches have no npm invocation directory; a successor still
  // arrives with its selected launch/session cwd in AGENT_TERM_START_CWD
  // (POSIX, so on Windows it goes through --cd rather than this Win32 option).
  if (process.platform !== 'win32' && process.env.AGENT_TERM_START_CWD) {
    return process.env.AGENT_TERM_START_CWD;
  }
  return process.env.HOME || os.homedir();
}

// The directory the shell started in, in the shell's own terms: the POSIX
// workspace wsl.exe is told to --cd into on Windows, the pty cwd elsewhere.
// This is where a CLI launches until someone cds, so the picker shows it on
// the start-new row. Null on Windows when no workspace was carried in (wsl.exe
// then picks its own start dir).
function shellStartCwd() {
  if (process.platform === 'win32') return process.env.AGENT_TERM_START_CWD || null;
  return ptyStartingCwd();
}

function createPty(cols, rows) {
  const shell = getShell();
  // Ask an AI CLI for its classic renderer, unless the user has said
  // otherwise — see cli-renderer-env.js for why, and for the off switch.
  const rendererEnv = aiCliRendererEnv(process.env);
  // The launcher's environment, less what its own tool shell set for itself:
  // colors off, pagers replaced, session markers (inheritable-env.js).
  const inherited = inheritableEnv(process.env);
  // What this pty adds on top of the inherited environment. Named as one
  // object because WSLENV below is derived from its keys.
  const ptyEnv = {
    // Own terminal identity. Without it the shell inherits the launching
    // terminal's TERM_PROGRAM (e.g. Apple_Terminal) and runs that
    // terminal's shell hooks — Apple's zshrc emits OSC 7 cwd reports meant
    // for Terminal.app on every prompt.
    TERM_PROGRAM: 'AgentTerm',
    TERM_PROGRAM_VERSION: app.getVersion(),
    // xterm.js draws 24-bit color, and this is how a CLI learns it may use
    // it. An inherited value is the launching terminal's answer (Apple's has
    // none, a Codex tool shell empties it), so ours is set over it.
    COLORTERM: 'truecolor',
    // Session identity for the background-job contract (docs/dev/job-events.md) and
    // for agent-lock's owner record: ordinary env inheritance scopes it to
    // this window's process tree.
    AGENT_SESSION_ID: agentSessionId,
    ...rendererEnv,
  };

  ptyProcess = pty.spawn(shell, shellArgs(), {
    name: 'xterm-256color',
    cols: cols || 80,
    rows: rows || 24,
    cwd: ptyStartingCwd(),
    env: {
      ...inherited,
      TERM: 'xterm-256color',
      ...ptyEnv,
      // Windows env does not cross into WSL by default; WSLENV lists the
      // variables that do. Its names come from ptyEnv itself, so a variable
      // added above crosses without a second list to remember.
      ...wslenvForPty(process.platform, inherited, Object.keys(ptyEnv)),
    },
  });

  const spawned = ptyProcess;
  if (process.platform === 'win32') {
    wslPidFile = `/tmp/.agent-term-pid-${process.pid}`;
    ptyProcess.write(`echo $$ > ${wslPidFile}\n`);
    startSpinWatch(); // restart the shell if its wsl.exe leaks a spinning thread
  }

  ptyStartedAt = Date.now();
  startLockWatch(); // poll the repo for agent-lock's lock/agent → padlock in the chrome bar
  startJobWatch(); // nudge the agent when a background job ends while it idles

  const watchTitle = createOscTitleWatcher((title) => {
    const previous = titleActivity.working;
    titleActivity.update(title, detectedCli);
    if (titleActivity.working !== previous) {
      const state = titleActivity.working === null ? 'unknown'
        : titleActivity.working ? 'working' : 'idle';
      log(`[activity] title=${state} cli=${detectedCli || 'unknown'} session=${sessionIndex}`);
      syncChromeState();
    }
    updateProgressBar();
  });

  // Runs on node-pty's threadsafe-function callback. An exception thrown here
  // cannot be delivered as a JS exception once the environment is unwinding, so
  // N-API rethrows it as C++ and the process aborts — a quit reported as
  // "Electron quit unexpectedly" rather than an exit. The window is torn down
  // before the shell is, and webContents.send on a destroyed target throws, so
  // this path is reachable on any quit while the CLI is still printing.
  ptyProcess.onData((data) => {
   try {
    // Preserve the raw clock for output recency, submit echoes and window-cap
    // scoring. Only the activity indicator goes by printed text and optional
    // title evidence; the job-watch clock still uses classified screen changes
    // below.
    lastPtyOutputTime = Date.now();
    scheduleCursorChatProbe();
    if (watchTitle(data)) lastPrintedTime = Date.now(); // remains live while the renderer is frozen for comments
    // A shell back at its prompt turns bracketed paste on again.
    if (cliSeenRunning && typeof data === 'string' && data.includes('\x1b[?2004h')) scheduleCliProbe(300);
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      sendTerminalOutput(data);
    }
   } catch (err) {
    try { log('[main] pty data handler failed: ' + (err && err.message)); } catch {}
   }
  });

  // "AI working" indicator — Windows taskbar progress bar in indeterminate
  // mode draws an animated bar under the icon while the CLI is producing
  // output, clears when it goes quiet. Only enabled after the icon has been
  // locked (= AI CLI booted), so the bar doesn't fire for shell-only windows.
  if (!progressInterval) {
    progressInterval = setInterval(updateProgressBar, PROGRESS_POLL_MS);
  }

  // Same threadsafe-function rule as onData above: nothing may escape.
  ptyProcess.onExit(({ exitCode }) => {
   try {
    // A shell ended to stop a spinning wsl.exe is replaced, not mourned.
    if (spinHeal && spinHeal.pty === spawned && !quitting) {
      restartHealedShell();
      return;
    }
    // A shell ended with its session gives way to a fresh one.
    if (shellSwap && shellSwap.pty === spawned && !quitting) {
      startSwappedShell();
      return;
    }
    ptyProcess = null;
    // Seal the open block + stop heartbeating. The run stays in the hub
    // so the viewer can still browse it; the heartbeat dot will mark it
    // as stale.
    try { if (streamClient) streamClient.stop(); } catch {}
    // Graceful close (`exit` typed in shell): record session end. App will
    // not auto-relaunch because userClosed is still false on this path.
    // Idempotent, so the window-close path having already written it is fine.
    writeClosedSessionEvent();
    app.quit();
   } catch (err) {
    try { log('[main] pty exit handler failed: ' + (err && err.message)); } catch {}
   }
  });
}

// The user's own, in the shell's terms, which the panel writes as ~.
let homeFolder = process.platform === 'win32' ? null : process.env.HOME || os.homedir();

// The terminal in a Chrome side panel, where the config asks for it.
function startChromePanel() {
  const registerIn = process.env.AGENT_TERM_CHROME_HOSTS_DIR || null; // a test's own Chrome
  if (!CHROME_PANEL) return;
  const dir = path.join(app.getPath('userData'), 'chrome-panel');
  const chrome = !!registerIn || hasChrome();
  panelOffer = createPanelOffer({ dir, chrome });
  if (!chrome) return;
  try {
    setUpPanel({
      dir, srcDir: __dirname, distDir: path.join(__dirname, '..', 'dist'),
      registerIn, log,
    });
  } catch (err) {
    // What an earlier start wrote may serve, so the window is there for it.
    log('[panel] could not write what Chrome loads: ' + (err && err.message));
    panelOffer = null; // there may be nothing to add to Chrome
  }
  if (!homeFolder) posixSh('printf %s "$HOME"').then(({ stdout }) => { homeFolder = stdout.trim() || null; }, () => {});
  try {
    const panel = createPanelServer({
      dir,
      log,
      browser: () => app.getApplicationNameForProtocol('https://'),
      describe: () => ({
        title: (sessionNamed && firstPrompt) || null, tile: (sessionNamed && truncatePathsForTaskbar(identityString())) || null, cli: detectedCli || null, cwd: sessionCwd || shellFolder() || shellStartCwd() || null,
        session: sessionIndex, shell: shellFolder(), home: homeFolder, hue: lockedHue, usedAt: lastInputTime, replaces: placeAtStart.replaces,
        inSight: !windowHidden, left: pickerOpen ? pickerFirst : null,
        place: mainWindow && !mainWindow.isDestroyed() ? mainWindow.getMediaSourceId() : null,
      }),
      onTake: (take) => { log('[panel] taken cols=' + take.cols); sendHint('panel-take', take); tellNewCode(); recordPlace(); },
      onPark: recordPlace,
      onUse: ({ page }) => {
        if (page) { restartWindowTimer(); return; }
        noteUserInput();
        notePresence();
      },
      sessionId: () => sessionIndex,
      onFront: (name, args) => frontAct(name, args),
      onStart: startFromPage,
      onResume: resumeFromPage,
      onReopen: (over) => { log('[panel] session ' + sessionIndex + ' is reopened from Chrome'); bringForward({ over }); },
      startsIn: pageStartFolder,
      onMissed: sendWindowFront, // told to a panel that was gone before it had the terminal
      onInput: (data) => sendHint('panel-input', data),
      onOver: (over) => sendHint('panel-over', over),
      onPress: (press) => sendHint(press ? 'panel-press' : 'panel-press-off', press),
      onHelp: (name) => {
        if (isHelpPage(name)) sendHint('help-page', name);
      },
      onImage: (data) => {
        const imagePath = saveImageToPaste(nativeImage.createFromBuffer(Buffer.from(data, 'base64')));
        if (imagePath) sendHint('panel-image', imagePath);
        return !!imagePath;
      },
      // Sent by the window's page, which has what else goes along.
      onComment: (text, { toPrompt }) => new Promise((resolve) => {
        panelSends += 1;
        panelSendsAsked.set(panelSends, resolve);
        sendHint('panel-comment', { n: panelSends, text, toPrompt });
      }),
      onWaiting: (comments) => sendHint('panel-waiting', comments),
      onElsewhere: (act) => {
        if (act === 'show') comeFromChrome();
        sendHint('panel-elsewhere', act);
      },
      onTabs: (tabs) => sendHint('panel-tabs', tabs),
      onSelector: () => {
        comeFromChrome();
        sendHint('panel-selector');
      },
      onReturn: (reason, comments, front) => {
        log('[panel] back: ' + reason + (comments && comments.length ? ' with ' + comments.length + ' unsent comment(s)' : ''));
        if (closeOnceLeft) {
          closeOnceLeft = false;
          if (reason === 'closed' && sessionIndex === null && !iconLocked) { app.quit(); return; }
        }
        recordPlace();
        sendHint('panel-returned', { comments, front, picker: pickerOpen ? pickerPayload() : null, quiet: reason === 'sent' });
        // Given back is to go on with here. A panel closed is not: the reader
        // is still with the page.
        if (reason === 'yield') comeFromChrome();
      },
    });
    chromePanel = panel;
    panel.listen().then(() => log('[panel] ready; extension in ' + path.join(dir, 'extension')));
  } catch (err) {
    log('[panel] unavailable: ' + (err && err.message));
    panelOffer = null;
  }
}
let panelSends = 0;
const panelSendsAsked = new Map(); // by number, what is called with how it went
ipcMain.on('panel-commented', (_event, n, result) => {
  const answer = panelSendsAsked.get(n);
  panelSendsAsked.delete(n);
  if (answer) answer({ ok: !!result && result.success === true, error: result && result.error });
});
ipcMain.on('panel-tell-elsewhere', (_event, what) => { if (chromePanel) chromePanel.tellElsewhere(what); });
ipcMain.on('panel-drop-comments', () => { if (chromePanel) chromePanel.dropComments(); });
// The user pressed something in the panel that is to be seen here.
function comeFromChrome() {
  foreground.claim();
  bringForward();
}
ipcMain.on('panel-show-window', comeFromChrome);
ipcMain.on('panel-say', (_event, message) => { if (chromePanel) chromePanel.say(message); });
ipcMain.on('panel-copy', (_event, copy) => {
  if (chromePanel) chromePanel.copy({ ...copy, picker: pickerOpen ? pickerPayload() : null });
});
ipcMain.on('panel-again', () => { if (chromePanel) chromePanel.refresh(); });
ipcMain.on('page-mentioned', (_event, url) => { if (chromePanel) chromePanel.mentioned(url); });
ipcMain.on('page-updated', (_event, url) => {
  log('[panel] page updated');
  if (chromePanel) chromePanel.pageUpdated(url);
});
ipcMain.on('panel-offer-closed', () => {
  try { if (panelOffer) panelOffer.decline(); }
  catch (err) { log('[panel] the closed offer is not remembered: ' + (err && err.message)); }
});
ipcMain.on('panel-to-tab', (_event, tab) => {
  foreground.allowOthers();
  goToItsTab('was asked for in its window', Number.isInteger(tab) ? tab : null);
});
ipcMain.on('panel-take-back', () => { if (chromePanel) chromePanel.giveBack('taken-back'); });

// A line from AgentTerm itself in the terminal, in the shape the startup
// warnings use.
function writeTerminalNotice(code, text) {
  try {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      sendTerminalOutput(`\r\n[agent-term warn ${code}] ${text}\r\n`);
    }
  } catch {}
}

// Windows: the window's wsl.exe can leak a thread that spins until that wsl.exe
// exits (src/wsl-spin-watch.js). A probe every few minutes reads its CPU from
// Windows, where the spin shows. PowerShell here is a Windows process, not a
// WSL interop call, so the probe cannot leak one itself. A Claude session found
// spinning is restarted once it is idle: its wsl.exe is ended, and the exit
// starts a new shell that resumes the session (restartHealedShell). Any other
// shell gets a notice instead.

// Overridable so a live test can see a leak healed in minutes.
const SPIN_PROBE_EVERY_MS = Number(process.env.AGENT_TERM_SPIN_PROBE_MS) || SPIN_PROBE_MS;
let spinWatchTimer = null;
let spinWatch = null;
let spinProbing = false;
let spinNoticedPid = null;
// The shell being ended to stop a spin, with what its replacement needs.
let spinHeal = null;

function startSpinWatch() {
  if (spinWatchTimer) return;
  spinWatch = createSpinWatch();
  spinWatchTimer = setInterval(() => {
    probeSpin().catch((err) => log('[wsl-spin] probe failed: ' + (err && err.message)));
  }, SPIN_PROBE_EVERY_MS);
  if (typeof spinWatchTimer.unref === 'function') spinWatchTimer.unref();
}

async function probeSpin() {
  // One probe at a time: on a machine slow enough to leak, a probe can
  // outlast the interval.
  if (spinProbing || spinHeal || !ptyProcess) return;
  spinProbing = true;
  try {
    const shellPty = ptyProcess;
    const r = await runProc('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', spinProbeScript(shellPty.pid)],
      { timeout: 60_000, windowsHide: true });
    if (shellPty !== ptyProcess) return;
    const seen = spinWatch.observe(sessionProcess(r.stdout, shellPty.pid), Date.now());
    if (!seen.spinning) return;
    const found = await posixSh(claudeSessionScript(wslPidFile, shellEscape), { timeout: 10_000 });
    const session = found.code === 0 ? parseClaudeSession(found.stdout) : null;
    const plan = healPlan({
      session,
      quietMs: Date.now() - Math.max(lastAgentOutputTime, lastInputTime),
      composing: userComposing(),
    });
    const cores = seen.cores.toFixed(1);
    log(`[wsl-spin] wsl.exe ${seen.pid} at ${cores} cores, ${seen.threads} threads: ${plan}` +
        (session ? ` (claude ${session.sessionId}, ${session.status || 'no status'})` : ''));
    if (shellPty !== ptyProcess) return;
    if (plan === 'heal') {
      healSpinningShell(shellPty, seen, session);
      return;
    }
    // A wait ends on its own, in the heal and its notice. With no Claude session
    // to resume only the user can end the shell; a CLI may be drawing the
    // terminal, so that says so over it, not into it.
    if (plan === 'wait' || spinNoticedPid === seen.pid) return;
    spinNoticedPid = seen.pid;
    sendHint('wsl-notice', `This window's wsl.exe is spinning at ${cores} cores, a WSL leak `
      + 'that stops only when its shell exits. Exit this shell to free the CPU.');
  } finally {
    spinProbing = false;
  }
}

function healSpinningShell(shellPty, seen, session) {
  spinHeal = {
    pty: shellPty,
    cols: shellPty.cols,
    rows: shellPty.rows,
    command: resumeCommand(session, shellEscape),
    notice: `This window's wsl.exe was spinning at ${seen.cores.toFixed(1)} cores, a WSL leak that `
      + `stops only when its shell exits, so AgentTerm started a new shell and resumed `
      + `Claude session ${session.sessionId}.` + leftOutNote(startOptions),
  };
  try {
    process.kill(seen.pid);
  } catch (err) {
    log(`[wsl-spin] could not end wsl.exe ${seen.pid}: ${err && err.message}`);
    spinHeal = null;
    return;
  }
  // The stub wsl.exe exits with its child, which ends the pty. Should it
  // linger, end the pty directly.
  const timer = setTimeout(() => {
    if (spinHeal && spinHeal.pty === shellPty) {
      try { shellPty.kill(); } catch {}
    }
  }, 10_000);
  if (typeof timer.unref === 'function') timer.unref();
}

function restartHealedShell() {
  const { cols, rows, command, notice } = spinHeal;
  spinHeal = null;
  ptyProcess = null;
  endPasteMode();
  createPty(cols, rows);
  const shellPty = ptyProcess;
  // The CLI is about to start again in the new shell: its prompt until then
  // is not the CLI's exit.
  watchCliStart();
  log('[wsl-spin] new shell, resuming: ' + command);
  // A new ConPTY's first paint clears the screen (ESC[2J), and a line written
  // before it goes with it; on a loaded machine that paint can come well after
  // the pty's first bytes. So the notice waits for the clear, then for the
  // shell's prompt to settle, and the resume follows it before the CLI takes
  // the screen.
  let cleared = false;
  let tail = '';
  let settle = null;
  let cap = null;
  let firstOutput = null;
  let resumed = false;
  const resume = () => {
    if (resumed) return;
    resumed = true;
    clearTimeout(settle);
    clearTimeout(cap);
    try { firstOutput.dispose(); } catch {}
    if (shellPty !== ptyProcess) return;
    writeTerminalNotice('EWSLSPIN', notice);
    try { shellPty.write(command + '\r'); } catch {}
  };
  firstOutput = shellPty.onData((data) => {
    if (!cleared) {
      cleared = (tail + data).includes('\x1b[2J');
      tail = data.slice(-3);
      if (!cleared) return;
    }
    clearTimeout(settle);
    settle = setTimeout(resume, 500);
  });
  cap = setTimeout(resume, 10_000);
}

// Plain Enter keystroke (single \r or \n) — used by the resume intercept.
// Anything else (chars, control sequences with content) is NOT a plain Enter.
function isPlainEnter(data) {
  if (typeof data !== 'string') return false;
  return data === '\r' || data === '\n' || data === '\r\n';
}

// Stream pipeline IPC — renderer pushes buffer state to main, which
// forwards to stream-state (see src/stream/renderer-watch.js). The same
// pushes feed the job-watch "agent active" clock: the watcher classifies
// each change (payload.substantial), so status-churn repaints don't count
// — see lastAgentOutputTime.
function noteAgentScreenActivity() {
  const now = Date.now();
  if (now - lastTypingTime <= USER_QUIET_MS) return;
  lastAgentOutputTime = now;
  syncAway();
}
ipcMain.on('stream:buffer-update', (event, payload) => {
  try {
    if (payload && payload.substantial) noteAgentScreenActivity();
    if (streamState) streamState.onBufferUpdate(payload);
  } catch {}
});
ipcMain.on('stream:rows', (event, payload) => {
  try { if (streamState) streamState.onRows(payload); } catch {}
});
ipcMain.on('stream:buffer-flip', (event, payload) => {
  try {
    // An alt-screen enter/exit is real activity by definition.
    noteAgentScreenActivity();
    if (streamState) streamState.onBufferFlip(payload);
  } catch {}
});

// Renderer-side timing/state evidence belongs in the persistent main-process
// log. Accept it only from this window's trusted preload and cap it so neither
// an accidental stack nor page content can turn diagnostics into log volume.
// The compositor can stop issuing frames to a window while the document still
// reports itself visible: timers keep running, input is still processed, and
// nothing is ever drawn, so the window reads as frozen and typing looks dead
// while the shell underneath is fine. Resizing the window rebuilds the surface
// and everything appears at once, which is the user-side workaround this
// replaces. The renderer's paint watchdog measures the missing frames; main
// forces the repaint, because invalidate() is not reachable from the renderer.
ipcMain.on('renderer-request-repaint', (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  try {
    mainWindow.webContents.invalidate();
    log('[paint] forced a repaint after the renderer measured stalled frames');
  } catch (err) {
    log('[paint] forced repaint failed: ' + (err && err.message));
  }
});

let droppedDiagnosticLogged = false;
ipcMain.on('renderer-diagnostic', (event, message) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    // A diagnostic from a <webview> guest or a window being torn down is not
    // this window's health, so it is still dropped. Dropping it silently made a
    // window that could not report indistinguishable from one with nothing to
    // report, and that is the state a window's whole log sits in when it goes
    // mute: the drop now leaves one line behind.
    if (!droppedDiagnosticLogged) {
      droppedDiagnosticLogged = true;
      diskLog('[renderer-diag] dropped a diagnostic from a non-main sender' +
        (mainWindow ? '' : ' (no main window)'));
    }
    return;
  }
  if (typeof message !== 'string') return;
  const clean = message.replace(/[\r\n\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 1000);
  if (!clean) return;
  diskLog('[renderer-diag] ' + clean);
});

// IPC handlers
ipcMain.on('pty-input', (event, data, promptSnapshot) => {
  // Some pty-input events are auto-generated by xterm.js / the renderer
  // (terminal protocol), not real user keystrokes. On macOS (real PTY,
  // not WSL/ConPTY), the AI CLI commonly probes the terminal at startup —
  // cursor-position (ESC[6n → ESC[r;cR), primary device attributes
  // (ESC[c → ESC[?1;2c), palette queries (ESC]4;n;?), etc. — and xterm.js
  // emits the replies through the same channel as user input.
  //
  // Treating these as user input has two bad consequences:
  //   1. The resume intercept disarms before the user gets a chance to
  //      press Enter.
  //   2. lastInputTime and lastTypingTime move, so a CLI probing the
  //      terminal reads as the user typing: host notices hold as if a
  //      prompt were being composed, and the progress bar stays off.
  // Both must be gated on this flag.
  const isAutoTerminalProtocol = isTerminalProtocol(data);

  // Resume intercept: if a past session was just picked, replace the user's
  // first plain Enter with the /resume submission so the CLI opens its
  // resume search dialog. Any non-Enter input cancels the intercept (user
  // is answering a startup dialog or typing their own command — we get out
  // of their way) and the resume-hint band is told, so it stops promising
  // the shortcut and shows the manual /resume guidance.
  if (pendingResumeIntercept && ptyProcess) {
    if (isPlainEnter(data)) {
      const wrote = writeAsSubmission('/resume');
      log('[resume] intercept fired wrote=' + wrote);
      if (wrote) notifyResumeHintSubmit();
      // The capture mirrors what the CLI is sent, so it sees this /resume
      // as if typed: the Enter that follows is the pick in the CLI's resume
      // dialog, not a prompt (see prompt-capture.js rule 3).
      if (wrote && promptCapture && !promptCapture.isLocked()) promptCapture.handleInput('/resume\r');
      pendingResumeIntercept = false;
      lastInputTime = Date.now();
      // /resume is a submit too — release the progress-bar typing
      // suppression so the indicator can fire as the resume search runs.
      lastTypingTime = 0;
      lastInputByte = '';
      return;  // swallow the original Enter; writeAsSubmission sends its own CR
    }
    if (!isAutoTerminalProtocol) {
      log('[resume] intercept cancelled by non-Enter input: ' +
          JSON.stringify(typeof data === 'string' ? data.slice(0, 16) : data));
      pendingResumeIntercept = false;
      notifyResumeHintInterceptOff();
    }
  }
  // A typed launch line ends with the user's Enter (the shell runs whatever
  // the line became; onShellCommandTyped reads it) or with the line cleared
  // (Ctrl+C, Ctrl+U). Anything else is options being added to it.
  if (pendingLaunch && !isAutoTerminalProtocol && typeof data === 'string') {
    if (isPlainEnter(data)) endPendingLaunch('Enter');
    else if (data === '\x03' || data === '\x15') endPendingLaunch('line cleared');
  }
  if (ptyProcess) {
    ptyProcess.write(data);
  }
  // The keys a CLI is left with: Ctrl+C, Ctrl+D, and the Enter after /exit.
  if (detectedCli && !isAutoTerminalProtocol) {
    if (data === '\x03' || data === '\x04') scheduleCliProbe(600, { again: true });
    else if (isPlainEnter(data)) scheduleCliProbe(600);
  }
  const now = Date.now();
  // Window-cap activity tracking: only REAL keystrokes count. Auto-
  // protocol responses don't — they're the CLI talking to the terminal,
  // not the user touching the keyboard.
  // Progress-bar typing tracker + compose-hold signal: bumps on composing
  // input, RESETS on a submit-Enter (plain `\r`/`\n` not preceded by `\`).
  // Backslash-Enter is treated as a newline (still composing) — many AI
  // CLIs use `\<Enter>` for in-buffer line breaks. Guarded like
  // lastInputTime: protocol traffic (focus in/out on every window switch,
  // DSR replies) is not typing — unguarded it kept userComposing() latched
  // whenever the user was merely around, holding host notices forever.
  if (!isAutoTerminalProtocol) {
    lastInputTime = now;
    const isEnterByte = (data === '\r' || data === '\n' || data === '\r\n');
    const isBackslashEnter = isEnterByte && lastInputByte === '\\';
    // Ctrl+C / Ctrl+U end a composition without submitting one: the line is
    // gone, so the compose hold must not outlive it. This is what lets the
    // hold be a state rather than a timer (see userComposing).
    const clearsLine = (data === '\x03' || data === '\x15');
    if (isEnterByte && !isBackslashEnter) {
      lastTypingTime = 0;
      if (ptyProcess) notifyResumeHintSubmit();
    } else if (clearsLine) {
      lastTypingTime = 0;
    } else {
      lastTypingTime = now;
    }
    // Remember the last byte of this event so the next event's Enter check
    // knows whether `\` immediately preceded it, and shellIsFree whether a line
    // is typed. Pastes / multi-char chunks leave their trailing byte here.
    if (typeof data === 'string' && data.length > 0) {
      lastInputByte = data[data.length - 1];
    }
  }
  // Feed user keystrokes/pastes through the prompt-capture state machine. The
  // renderer snapshot is used only to reconcile an @ completion in the
  // same input row. It never changes the bytes sent to the PTY.
  if (promptCapture && !promptCapture.isLocked()) {
    promptCapture.handleInput(typeof data === 'string' ? data : String(data), promptSnapshot);
  }
});

// A comment on a web page quotes the site's text, and a shell at its prompt would
// run what it is sent. So that goes to a program in front, or, where the probe
// cannot tell, to a CLI that was seen there. The error, or '' where it can go.
async function whyNotSent(text) {
  if (!quotesPage(text)) return '';
  const idle = await shellAtPrompt();
  return idle || (idle === null && !detectedCli) ? 'No agent is running here to read it' : '';
}

async function submitInlineComment(body, { toPrompt = false, inPanel = false, ofPanel = false } = {}) {
  const text = normalizeInlineCommentSubmission(body);
  if (!text) return { success: false, error: 'Empty comment' };
  const error = await whyNotSent(text);
  if (error) return { success: false, error };

  const ok = pasteAgentPing(text, { toPrompt, inPanel, ofPanel, words: terminalCommentWords(text) });
  if (!ok) return { success: false, error: 'No active terminal process' };
  return { success: true };
}
ipcMain.handle('submit-inline-comment', (_event, body, options) => submitInlineComment(body, options));

ipcMain.on('pty-resize', (event, { cols, rows }) => {
  if (ptyProcess) {
    ptyProcess.resize(cols, rows);
  }
});

// A window closed right after it opened is quitting by the time its page asks.
// The quit waits only for a shell it knew of (before-quit), and node-pty aborts
// the process when a shell ends while Node is being torn down.
ipcMain.on('pty-start', (event, { cols, rows }) => {
  if (!quitting) createPty(cols, rows);
});

let terminalTitle = null; // the last one set in the terminal, shown while no CLI runs
const titleOfShell = () => (process.platform === 'darwin' ? terminalTitle : shellTitle(terminalTitle));
ipcMain.on('set-title', (event, title, { takesPaste = false } = {}) => {
  if (!mainWindow) return;
  terminalTitle = title;
  // Title bar rule (in priority order):
  //   1) firstPrompt set: identity drives the visible title (icon + rest),
  //      not the live OSC title — but we still record it
  //   2) detectedCli set but no prompt: show "waiting for prompt"
  //   3) shell/no CLI: pass through whatever the shell pushed, but for its
  //      prompt's title, of which the taskbar button has the folder alone
  // darwin: rules 1-2 don't apply — the title is composed from CLI + live
  // task title by syncMacWindowTitle() at the end, after recording.
  if (firstPrompt) {
    // already on identity — record below but don't override
  } else if (detectedCli) {
    if (process.platform !== 'darwin') {
      mainWindow.setTitle(cliIcons.waitingTitle(detectedCli));
    }
  } else {
    mainWindow.setTitle(titleOfShell());
  }
  tryLockIcon(title, takesPaste);
  if (promptToCome) promptToCome.titled = takesPaste;
  if (takesPaste && isUsableTitle(title)) noteCliPrompt();
  // Collect the boot vocabulary: every title key seen before the first
  // prompt. Brand banners and their spinner-frame variants land here and
  // are filtered from the title event log below.
  const titleEventKey = aiTitleDedupeKey(title, detectedCli);
  if (firstPrompt === null && titleEventKey) bootTitleKeys.add(titleEventKey);
  // After the initial lock, AI CLIs push updated titles as the user works.
  // Record them as `lockedTitle` and as title events — the picker shows the
  // latest, which converges on the CLI's own canonical session title (the
  // string its resume selector shows: Claude's AI topic title, Cursor's
  // task title). Deliberately unfrozen and undeadlined: the verbatim first
  // prompt is the intentional frozen identity, while a CLI-distilled title
  // may only exist once the model generates it — Claude's lands well after
  // the first response starts, Cursor's within seconds. Both get captured.
  if (iconLocked && isUsableTitle(title) && title !== lockedTitle) {
    lockedTitle = title;
    syncChromeState();
    // Log gating: spinner-frame churn ("✳ Fix bug" → "✻ Fix bug") changes
    // the raw title every tick — append only when the semantic key moves,
    // and never for keys the CLI already used before it saw a prompt.
    const logworthy = isConversationTitle(title, detectedCli) && titleEventKey
      && titleEventKey !== lastTitleEventKey
      && !bootTitleKeys.has(titleEventKey);
    if (sessionIndex !== null && activeFileWritten && logworthy) {
      lastTitleEventKey = titleEventKey;
      try {
        sessionsLog.appendEvent(app.getPath('userData'), {
          e: 'title', id: sessionIndex, title: lockedTitle,
        });
      } catch {}
      scheduleCodexLookup(lockedTitle);
      // A semantic title change lands in the thumbnail card's timeline —
      // re-render so it shows without waiting for the next prompt event.
      renderAndPushIconicBitmaps();
    }
    refreshTooltip();
  }
  // darwin: recompose after the recording above so the title tracks the
  // latest usable OSC title; junk pushes leave the previous subject up.
  syncMacWindowTitle();
});

// ---- Sessions picker IPC ----

function cancelHiddenPromptSearch(requestId) {
  if (!requestId) return;
  const search = hiddenPromptSearches.get(requestId);
  if (search) search.cancelled = true;
}

function groupPromptEventsBySession(userDataDir, wantedIds) {
  const eventsById = new Map();
  for (const ev of sessionsLog.readLog(userDataDir)) {
    if (ev.e !== 'prompt') continue;
    if (typeof ev.id !== 'number') continue;
    if (!wantedIds.has(ev.id)) continue;
    if (!eventsById.has(ev.id)) eventsById.set(ev.id, []);
    eventsById.get(ev.id).push(ev);
  }
  return eventsById;
}

function nextTick() {
  return new Promise(resolve => setImmediate(resolve));
}

async function runHiddenPromptSearch(requestId, query, search) {
  const term = String(query || '').trim();
  let matchCount = 0;
  try {
    if (term.length < 3) {
      sendFront('hidden-search-progress', { requestId, query: term, done: true, matchCount: 0, sessions: [] });
      return;
    }
    const userDataDir = app.getPath('userData');
    const sessions = sessionsLog.menuList(userDataDir);
    const wantedIds = new Set(sessions.map(s => s.id));
    const eventsById = groupPromptEventsBySession(userDataDir, wantedIds);
    const pagesOf = keptPages(userDataDir);

    for (const s of sessions) {
      if (search.cancelled) return;
      const group = sessionsLog.searchHiddenPromptMatchesForSession(
        s,
        eventsById.get(s.id) || [],
        term,
        { minChars: 3 },
      );
      if (group) {
        matchCount += group.matchCount;
        sendFront('hidden-search-progress', {
          requestId,
          query: term,
          done: false,
          matchCount,
          sessions: [{
            ...pickerSessionPayload(userDataDir, s, pagesOf),
            hiddenMatchCount: group.matchCount,
            hiddenMatches: group.matches,
          }],
        });
      }
      await nextTick();
    }

    if (!search.cancelled) {
      sendFront('hidden-search-progress', {
        requestId,
        query: term,
        done: true,
        matchCount,
        sessions: [],
      });
    }
  } catch (err) {
    console.warn('[main] search-hidden-prompts failed:', err && err.message);
    if (!search.cancelled) {
      sendFront('hidden-search-progress', {
        requestId,
        query: term,
        done: true,
        matchCount,
        sessions: [],
      });
    }
  } finally {
    if (hiddenPromptSearches.get(requestId) === search) {
      hiddenPromptSearches.delete(requestId);
    }
  }
}

function startHiddenPromptSearch(payload) {
  const requestId = String((payload && payload.requestId) || '');
  if (!requestId) return;
  cancelHiddenPromptSearch(requestId);
  const search = { cancelled: false };
  hiddenPromptSearches.set(requestId, search);
  runHiddenPromptSearch(requestId, payload.query, search);
}

// Disk search behind the viewer selector: every file the band renders under
// the repo, its siblings, then home, walked once per selector open and handed
// over tier by tier (src/viewer-disk-search.js, band-viewable.js). Same start/cancel/progress shape as
// the hidden-prompt search above. Cancel stops the hand-over between tiers; a
// walk already running finishes on its own budget and is discarded.
function sendViewerDiskSearchProgress(sender, payload) {
  try {
    if (!sender || (typeof sender.isDestroyed === 'function' && sender.isDestroyed())) return false;
    sender.send('viewer-disk-search-progress', payload);
    return true;
  } catch {
    return false;
  }
}

function cancelViewerDiskSearch(requestId) {
  if (!requestId) return;
  const search = viewerDiskSearches.get(requestId);
  if (search) search.cancelled = true;
}

// One tier's walk through the POSIX seam. The deadline lives in the script,
// so the process timeout is only a backstop a few seconds past it. A walk the
// deadline or the cap stopped reports partial, and the selector says so. The
// repo tier also walks the repo's shared .git (gitCommonDirArg).
async function listDiskTier({ tier, top, skip, budget }) {
  const git = tier === 'cwd' ? ` ${gitCommonDirArg(top)}` : '';
  const r = await posixSh(
    `python3 -c ${shellEscape(DISK_LIST_PY)} ${shellEscape(top)} ${shellEscape(skip || '')} ${budget} ${DISK_TIER_CAP} ${shellEscape(DISK_SEARCH_EXTENSIONS.join(','))}${git}`,
    { timeout: (budget + 4) * 1000 });
  // One `mtime<TAB>path` line per hit, most recently modified first (the
  // script sorts), then the marker if the walk was cut short.
  const lines = r.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  const files = [];
  for (const line of lines) {
    if (line.startsWith('#')) continue;
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    files.push({ path: line.slice(tab + 1), modified: Number(line.slice(0, tab)) || 0 });
  }
  return { files, partial: lines.includes('#partial') };
}

async function runViewerDiskSearch(sender, requestId, search) {
  let cwd = null;
  let home = null;
  try {
    cwd = await getPrimaryCwd();
    if (cwd) {
      home = (await posixSh('printf %s "$HOME"')).stdout.trim() || null;
      const root = markdownSiblingRoot(cwd);
      for (const plan of diskTiers({ cwd, root, home })) {
        if (search.cancelled) return;
        const { files, partial } = await listDiskTier(plan);
        if (search.cancelled) return;
        const ok = sendViewerDiskSearchProgress(sender, {
          requestId, done: false, tier: plan.tier, cwd, home, files, partial,
        });
        if (!ok) {
          search.cancelled = true;
          return;
        }
      }
    }
  } catch (err) {
    console.warn('[main] viewer-disk-search failed:', err && err.message);
  } finally {
    if (!search.cancelled) {
      sendViewerDiskSearchProgress(sender, { requestId, done: true, tier: null, cwd, home, files: [] });
    }
    if (viewerDiskSearches.get(requestId) === search) {
      viewerDiskSearches.delete(requestId);
    }
  }
}

ipcMain.on('viewer-disk-search-start', (event, payload = {}) => {
  const requestId = String(payload.requestId || '');
  if (!requestId) return;
  cancelViewerDiskSearch(requestId);
  const search = { cancelled: false };
  viewerDiskSearches.set(requestId, search);
  runViewerDiskSearch(event.sender, requestId, search);
});

ipcMain.on('viewer-disk-search-cancel', (event, payload = {}) => {
  cancelViewerDiskSearch(String(payload.requestId || ''));
});

async function latestCheckoutChange() {
  return app.isPackaged ? 0 : latestSourceChange(checkoutRoot);
}

// This window was opened to find a session another window holds; once that
// window is back in front, it closes. The hand-over is confirmed first, so a
// window that failed to come back leaves this one open: the registry says it is
// no longer hidden, and it has taken the message, the only sign from a window
// that was never hidden.
const HANDOFF_CONFIRM_MS = 8000; // it asks git about the code, and may have a shell to end
const HANDOFF_POLL_MS = 100;
// Where a window that comes in this one's place goes, while the terminal here is
// in Chrome.
function placeOver() {
  return keptInChrome() && mainWindow && !mainWindow.isDestroyed() ? { over: mainWindow.getMediaSourceId() } : {};
}
// The session picked here is in the window of `pid`, and this one has nothing
// to show. A Chrome panel goes there first.
let closeOnceLeft = false;
function leaveFor(pid) {
  if (sessionIndex !== null || iconLocked) return;
  if (!keptInChrome()) { app.quit(); return; }
  closeOnceLeft = true;
  chromePanel.go(pid);
}
// Its window answers by coming back to the front, or by having Chrome come there. If
// it ends instead, the session resumes here.
function bringForwardFromPicker(id) {
  const userDataDir = app.getPath('userData');
  log('[resume] session ' + id + ' is live in another window; bringing it back');
  foreground.allowOthers();
  const askedAt = Date.now();
  try { windowCap.sendControl(userDataDir, id, 'show', placeOver()); } catch (err) {
    log('[resume] bring-forward failed: ' + (err && err.message));
    sendFront('resume-up');
    return;
  }
  const deadline = Date.now() + HANDOFF_CONFIRM_MS;
  const poll = setInterval(() => {
    const rec = sessionsLog.readActiveFile(userDataDir, id);
    if (!sessionsLog.isSessionActive(rec)) {
      clearInterval(poll);
      resumeHere(id);
    } else if (rec.cameInChromeAt >= askedAt) {
      clearInterval(poll);
      log('[resume] session ' + id + ' is in Chrome, which came forward with it');
      if (sessionIndex === null && !iconLocked) app.quit();
    } else if (!rec.hiddenAt && !windowCap.controlPending(userDataDir, id)) {
      clearInterval(poll);
      log('[resume] session ' + id + ' is back; closing the picker window');
      leaveFor(rec.pid);
    } else if (Date.now() > deadline) {
      clearInterval(poll);
      log('[resume] session ' + id + ' did not come back; keeping this window');
      sendFront('resume-up');
    }
  }, HANDOFF_POLL_MS);
}

// This window was opened to carry a session on (restartOnCurrentCode): ask the
// window that holds it to close, then resume it here. The old window answers by
// closing. If it does not answer, it has the session still, and this window has
// nothing to show and closes. A session nobody holds any more
// resumes at once; one that is not on record leaves the picker.
const HANDOVER_CONFIRM_MS = 8000;
function takeOverSession(id) {
  const userDataDir = app.getPath('userData');
  if (!sessionsLog.listSessions(userDataDir).some(s => s.id === id && s.cli)) {
    log('[restart] session ' + id + ' is not on record; showing the picker');
    showSessionsPicker();
    return;
  }
  if (!sessionsLog.isSessionActive(sessionsLog.readActiveFile(userDataDir, id))) {
    resumeHere(id, { restarted: true });
    return;
  }
  log('[restart] asking the window of session ' + id + ' to hand it over');
  const { inPanel } = sessionsLog.readActiveFile(userDataDir, id) || {}; // that panel comes here
  sendFront('resume-pending');
  try { windowCap.sendControl(userDataDir, id, 'handover'); } catch (err) {
    log('[restart] handover request failed: ' + (err && err.message));
  }
  const deadline = Date.now() + HANDOVER_CONFIRM_MS;
  const poll = setInterval(() => {
    const rec = sessionsLog.readActiveFile(userDataDir, id);
    if (!sessionsLog.isSessionActive(rec)) {
      clearInterval(poll);
      resumeHere(id, { restarted: true, inPanel });
    } else if (Date.now() > deadline) {
      clearInterval(poll);
      log('[restart] session ' + id + ' kept its window; closing this one');
      app.quit();
    }
  }, HANDOFF_POLL_MS);
}

// The second Cmd/Ctrl+Shift+N: the picker becomes the hidden session used most
// recently. It comes back in front and the picker's window closes, as if that
// session had been chosen from the list.
function bringBackLastHidden() {
  let id = null;
  try {
    id = windowCap.lastHiddenSession(windowCap.listLiveRecords(app.getPath('userData')));
  } catch (err) {
    log('[picker] hidden-session lookup failed: ' + (err && err.message));
  }
  if (id === null) {
    try { mainWindow.webContents.send('notice', 'No hidden sessions'); } catch {}
    return;
  }
  log('[picker] bringing back session ' + id + ', the hidden one used most recently');
  pickSession(id);
}

// A session chosen in the picker: a row, or the second Cmd/Ctrl+Shift+N. The
// list can be hours old by then, so liveness is judged now; taking an id
// another window holds would give two windows one identity. A held session is
// brought forward, and a session nobody holds resumes here.
function pickSession(id) {
  const rec = sessionsLog.readActiveFile(app.getPath('userData'), id);
  if (!sessionsLog.isSessionActive(rec)) {
    resumeHere(id);
    return;
  }
  // The session is some window's, and this one has just lost its picker:
  // until that window is back in front, this one shows a bare shell prompt and
  // nothing else, so the band says a resume is under way.
  sendFront('resume-pending');
  bringForwardFromPicker(id);
}

// Resume a session nobody holds in this window, through its CLI. When the
// user expected a window back instead, the renderer is told why, and shows
// the resume band with a banner: the log has in `closedBy` why AgentTerm closed
// it while it was hidden. `restarted` is the user's own restart on the current
// code, which shows the band and no banner.
//
// A session whose conversation is recorded (src/cli-conversation.js) opens it
// by id, from the directory the CLI keeps it under, with no dialog to go
// through and so no intercept and no band: its launch line on screen says
// what is happening. Every other resume relaunches the
// CLI and arms the intercept.
//
// A Codex session recorded before its thread could be found by name has a
// name in its titles and no conversation; its thread is looked up here, by
// the name it last showed. The renderer showed the resume band at the pick
// (its payload had no conversation), and drops it when the thread is found.
//
// inPanel: a Chrome panel is about to have this terminal. It comes for a window with a
// CLI, which this one is once it has the session's identity, and the CLI starts after:
// one that is starting while the width changes prints the conversation for the old one.
async function resumeHere(id, { restarted = false, inPanel = false } = {}) {
  const userDataDir = app.getPath('userData');
  const sessions = sessionsLog.listSessions(userDataDir);
  const picked = sessions.find(s => s.id === id);
  if (!picked || !picked.cli) { shellReserved = false; return; }
  pickerOpen = false;
  if (picked.cli === 'codex' && !picked.conversation) {
    const name = codexThreadName(picked.lastTitle || '') || codexThreadName(picked.title || '');
    let found = null;
    if (name) {
      try { found = await lookupCodexThread(picked.cwd, name); } catch (err) {
        log('[conversation] codex lookup at pick failed: ' + (err && err.message));
      }
    }
    if (found && found.id) {
      picked.conversation = { id: found.id, dir: found.dir };
      sessionsLog.appendEvent(userDataDir, { e: 'conversation', id, conversation: found.id, dir: found.dir });
      log('[conversation] session ' + id + ' runs ' + found.id + ' (found by name at the pick)');
    }
  }
  const direct = resumeLaunch(picked);
  if (direct) sendFront('resume-direct');
  const reason = restarted ? 'restarted'
    : picked.closedBy ? 'closed-' + picked.closedBy : leftOutNote(picked.options) ? 'picked' : null;
  if (reason) {
    sendFront('resume-with-reason', {
      cli: picked.cli, prompt: picked.prompt, title: picked.title, conversation: picked.conversation, reason,
      options: picked.options,
    });
  }
  // Inherit the picked session's identity (id, hue, prompt, active-file) so
  // this window IS that session, not a new one. Other windows then see it
  // as currently active. A conversation kept under another directory than
  // the one the session started in runs there, and the session with it.
  resumeFromSession(direct ? { ...picked, cwd: direct.cwd } : picked);
  if (inPanel) await panelSettled(Date.now() + PAGE_PANEL_MS);
  // Spawn the CLI command (e.g. `claude\r`) and arm the resume intercept.
  // The intercept replaces the user's first plain Enter with a timed
  // /resume submission — see the pty-input handler. User-as-timing-
  // signal is reliable in a way that no programmatic "CLI ready" signal is.
  if (ptyProcess) {
    // The shell was spawned with this process's fresh token; a stored one
    // reaches the resumed CLI (and every tool shell under it) through its
    // environment instead. `env` works in every shell the pty may run.
    const cliCommand = aiCliLaunchCommand(picked.cli)
      + (direct ? ' ' + direct.args.map(shellEscape).join(' ') : '');
    const launch = picked.token ? `env AGENT_SESSION_ID=${agentSessionId} ${cliCommand}` : cliCommand;
    // Relaunch from the directory the session was recorded in. The stored
    // path is in this shell's own terms (captured via getPrimaryCwd on the
    // same platform), so a plain cd replays it on macOS and WSL alike. &&
    // keeps the failure loud: if the directory is gone the CLI doesn't
    // launch somewhere wrong — the shell prints the cd error instead.
    const cwd = direct ? direct.cwd : picked.cwd;
    const command = cwd ? `cd ${shellEscape(cwd)} && ${launch}` : launch;
    clearPendingLaunchLine();
    clearTerminalForNextSession();
    try { ptyProcess.write(command + '\r'); } catch {}
    watchCliStart();
    if (direct) {
      pendingResumeIntercept = false;
      log('[resume] resumed by id after picker-pick id=' + id + ' cli=' + picked.cli +
          ' conversation=' + picked.conversation.id);
      return;
    }
    pendingResumeIntercept = true;
    log('[resume] armed intercept after picker-pick id=' + id +
        ' cli=' + picked.cli);
  }
}

// What the user does in front of the terminal, in this window's page or in the
// Chrome panel that has the terminal (session-front.js, which closes its picker
// itself).
const frontActs = {
  pickerPick(id) {
    if (typeof id !== 'number') return;
    pickerOpen = false;
    pickSession(id);
  },
  // A live session's row, hidden or not. Brought forward while it lives; one
  // that closed since the picker opened resumes here like any past session.
  pickerBringForward(id) { frontActs.pickerPick(id); },
  pickerStartNew: startFromPicker,
  reopenPicker() { reopenSessionsPicker(); },
  // Picker dismissed; the user gets a fresh shell.
  pickerClose() { pickerOpen = false; applyAppIcon({ shell: true }); },
  // User dismissed the resume-hint (clicked ✕) before pressing Enter. Drop
  // the intercept so their next Enter goes through to the CLI as a normal
  // keystroke instead of being swallowed into a /resume.
  cancelResumeIntercept() { pendingResumeIntercept = false; },
  startHiddenPromptSearch,
  cancelHiddenPromptSearch,
  restartOnCurrentCode,
};
function frontAct(name, args) {
  if (Object.hasOwn(frontActs, name)) frontActs[name](...args);
}
ipcMain.on('front-act', (event, name, ...args) => {
  if (mainWindow && event.sender === mainWindow.webContents) frontAct(name, args);
});

// Written as keystrokes: the pty gets the bytes, and prompt-capture sees
// them the way it sees the user's own, so the shell line and the capture
// buffer stay in step (its Enter then reports the whole line, and its
// Ctrl+U clears what we typed too).
function writeTyped(text) {
  try { ptyProcess.write(text); } catch {}
  noteTyped(text);
}

// What the user typed or said elsewhere, as on the phone, and the pty has.
function noteTyped(text) {
  if (promptCapture && !promptCapture.isLocked()) promptCapture.handleInput(text);
}

// Type a command into the shell and leave it at the prompt. A CLI launch
// gets the band that asks for Enter; a shell command is just typed.
function typeLaunchLine(line, cli) {
  clearPendingLaunchLine();
  writeTyped(line);
  pendingLaunch = { cli };
  if (cli) sendFront('launch-hint-show', { cli, command: line.trim() });
  log('[launch] typed the ' + (cli || 'shell') + ' line, unsubmitted');
}

// A launch line still at the prompt is cleared (Ctrl+U kills the line in
// bash, zsh and fish alike) before another pick writes to the shell.
function clearPendingLaunchLine() {
  if (!pendingLaunch || !ptyProcess) return;
  writeTyped('\x15');
  endPendingLaunch('replaced');
}

function endPendingLaunch(reason) {
  if (!pendingLaunch) return;
  log('[launch] ' + (pendingLaunch.cli || 'shell') + ' line: ' + reason);
  pendingLaunch = null;
  sendFront('launch-hint-off');
}

function startFromPicker(command, { typeOnly = false } = {}) {
  // command is a launch line the picker read as an AI CLI ("codex",
  // "claude --resume") or an arbitrary shell command literal.
  // No resume intercept on fresh starts — only on resumes from past sessions.
  pendingResumeIntercept = false;
  pickerOpen = false;
  if (!command || !ptyProcess) return;
  // An AI CLI launch carries the options we add (Codex's title setting); a
  // shell command is written as typed.
  const known = detectCli(command);
  const line = known ? aiCliLaunchCommand(command) : command;
  if (typeOnly || !known) applyAppIcon({ shell: true });
  if (typeOnly) {
    // Shift+Enter: the line sits at the prompt with those options in view,
    // the user adds or changes any, and their Enter runs it; the trailing
    // space leaves the cursor where an option goes.
    typeLaunchLine(line + ' ', known);
    return;
  }
  // Enter: run it. Written as keystrokes, so the Enter reaches
  // onShellCommandTyped with the whole line, which is where a CLI is
  // recorded and shown as starting; a shell command is not a session start.
  clearPendingLaunchLine();
  writeTyped(line + '\r');
}

// The folder of the shell, while no CLI runs in it: at the picker, or in the shell
// itself, where the user may go to another.
const shellFolder = () => (detectedCli || iconLocked || shellReserved ? null : pickerCwd || shellStartCwd());
// And whether a line can be typed there: something may run in it that is no CLI we know,
// or stand at its prompt.
async function shellIsFree() {
  if (pendingLaunch || !/^[\r\n\x03\x04\x15]?$/.test(lastInputByte)) return false;
  return (await shellAtPrompt()) !== false && !!shellFolder();
}
const CD_TAKES_MS = [300, 1500];
function noteShellFolder() {
  for (const ms of CD_TAKES_MS) {
    setTimeout(async () => {
      const cwd = await getPrimaryCwd().catch(() => null);
      if (!cwd || detectedCli || cwd === pickerCwd) return;
      pickerCwd = cwd;
      applyAppIcon({ shell: !pickerOpen });
      if (chromePanel) chromePanel.tellName();
    }, ms);
  }
}
// Where a session on a page starts: here if no CLI runs here, or else the folder a
// session was used in last, which is the first the picker lists.
const folderIsThere = (cwd) => cwd && (process.platform === 'win32' || fs.existsSync(cwd));
function pageStartFolder() {
  if (shellFolder()) return shellFolder();
  const last = sessionsLog.menuList(app.getPath('userData')).find(({ cwd }) => folderIsThere(cwd));
  return last ? last.cwd : sessionCwd || shellStartCwd();
}
// A session on the web page beside the Chrome panel: in this window's shell if that is
// free and in the folder asked for, or else in a window of its own, which opens behind
// Chrome.
async function startFromPage(asked) {
  const page = pageToStart(asked);
  if (!page) return;
  const cwd = folderIsThere(page.folder) ? page.folder : pageStartFolder();
  const here = !!cwd && cwd === shellFolder() && await shellIsFree();
  log('[launch] ' + page.cli + ' on a page' + (here ? '' : ', in a new window'));
  if (here) startOnPage(page);
  else launchNewInstance({ page, cwd });
}
// The panel comes to the page with this terminal first, as for a link clicked here,
// so that the CLI draws at the panel's width once. With no panel after all it starts
// in the window.
const PAGE_PANEL_MS = 8000;
async function goToPage({ url = null, title = '', tab }) {
  const end = Date.now() + PAGE_PANEL_MS;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  while (chromePanel && Date.now() < end && !(await chromePanel.open(url, { tab, title }))) await sleep(200);
  await panelSettled(end);
}
// Until the terminal has the panel's width, and the shell with it, or the time is up.
async function panelSettled(end) {
  while (chromePanel && Date.now() < end && !chromePanel.settled()) await new Promise((resolve) => setTimeout(resolve, 50));
}
async function startOnPage(page) {
  await goToPage(page);
  const line = pageLine(page);
  pageToFill = line && { cli: page.cli, line };
  startFromPicker(page.cli);
}
let pageToFill = null; // { cli, line }

// A CLI that was started has its prompt by the first title it sets while the terminal
// takes pastes. Claude Code and Codex set none while they ask whether to trust the folder
// or offer an update. A shell may set one too, with its prompt or as it runs the line. By
// the second it takes no pastes, so a title set then, soon after another, means that
// neither is a CLI's.
//
// What was typed before that and is not in the prompt answered such a question, and is no
// part of what the user writes next. And a session started on a web page gets its line
// now, which a question would have no use for. A CLI that left before, as after an
// update, has the line when it is started here again. One the user has typed in already
// goes without, as the line would come after their words.
let promptToCome = null; // { soon, titled } from a CLI's start until it has its prompt
function noteCliPrompt() {
  const start = promptToCome;
  const here = () => !!start && promptToCome === start && iconLocked && !!detectedCli
    && !!ptyProcess && !!mainWindow && !mainWindow.isDestroyed();
  if (!here() || start.soon) return;
  start.soon = true;
  const before = promptCapture.typedSoFar();
  const since = Date.now();
  onceStill(async () => {
    start.soon = false;
    const atPrompt = await shellAtPrompt();
    if (atPrompt === true || !start.titled || !here()) return;
    const typed = await mainWindow.webContents.executeJavaScript('window.promptHoldsInput()').catch(() => false);
    if (!here()) return;
    promptToCome = null;
    if (!typed) {
      promptCapture.dropTyped(before);
      if (lastTypingTime <= since) lastTypingTime = 0;
    }
    fillPageLine(typed);
  });
}
function fillPageLine(typed) {
  if (!pageToFill) return;
  const { line } = pageToFill;
  pageToFill = null;
  log('[launch] the page\'s line ' + (typed ? 'is left out: the user is typing' : 'is in the prompt'));
  if (typed) return;
  ptyProcess.write(asPastes(own(line + '\n'))); // in sight however long, as the user's words are
  promptCapture.handleSend(line, { submit: false, byUser: false });
  noteTyped('\n');
  lastTypingTime = Date.now(); // the compose hold, as for any text left in the prompt
}
// The first session of the picker here, from its tab in Chrome.
async function resumeFromPage({ id, tab }) {
  const isFirst = () => pickerOpen && !!pickerFirst && pickerFirst.id === id;
  if (!isFirst() || !Number.isInteger(tab)) return;
  await goToPage({ tab });
  if (isFirst()) sendFront('pick', id);
}

// Right-click on the chrome bar copies the full captured prompt.
ipcMain.on('chrome-bar-contextmenu', () => {
  copyChromeBarPrompt();
});

// An image pasted here, or in the Chrome panel: saved to a temp file, whose path
// (WSL-converted on Windows) is what the terminal gets.
ipcMain.handle('save-clipboard-image', () => saveImageToPaste(clipboard.readImage()));
function saveImageToPaste(image) {
  if (image.isEmpty()) return null;
  const png = image.toPNG();
  const filename = `clipboard-${Date.now()}.png`;
  const filePath = path.join(os.tmpdir(), filename);
  fs.writeFileSync(filePath, png);
  let terminalPath = filePath;
  if (process.platform === 'win32') {
    // Convert C:\Users\...\file.png → /mnt/c/Users/.../file.png
    terminalPath = filePath
      .replace(/^([A-Z]):\\/i, (_, drive) => `/mnt/${drive.toLowerCase()}/`)
      .replace(/\\/g, '/');
  }
  pendingClipboardImagePaths.add(terminalPath);
  // A failed renderer paste should not retain unbounded provenance entries.
  // Clipboard filenames are unique, so dropping the oldest only affects an
  // abandoned paste, never one already present in the composer.
  while (pendingClipboardImagePaths.size > 16) {
    pendingClipboardImagePaths.delete(pendingClipboardImagePaths.values().next().value);
  }
  return terminalPath;
}

// Generic helper to send navigation requests to the IDE navigator plugin via TCP.
// An IDE that is not listening (refused, or no connection by the timeout) is
// marked `unreachable` with the port, which the renderer turns into the setup
// notice. One that took the connection is listening, however long it then takes
// to answer (an IDE still indexing), so it is reported as a slow answer instead.
async function sendNavigationRequest(request, port = NAVIGATOR_PORT) {
  const pluginLabel = port === FRONTEND_PORT
    ? 'the IDE navigator frontend plugin (port 8766)'
    : 'the IDE navigator plugin (port 8765)';
  return new Promise((resolve) => {
    const client = new net.Socket();
    let responseData = '';
    let connected = false;

    client.setTimeout(5000);

    client.on('connect', () => {
      connected = true;
      log('[navigate] Connected to', pluginLabel);
      const requestStr = JSON.stringify(request);
      log('[navigate] Sending:', requestStr);
      client.write(requestStr + '\n');
    });

    client.on('data', (data) => {
      responseData += data.toString();
      log('[navigate] Received data:', responseData);
      if (responseData.includes('\n')) {
        try {
          const response = JSON.parse(responseData.trim());
          log('[navigate] Parsed response:', response);
          client.destroy();
          resolve({ success: true, ...response });
        } catch (e) {
          log('[navigate] Parse error:', e.message);
          client.destroy();
          resolve({ success: false, error: 'Invalid response from navigator' });
        }
      }
    });

    client.on('timeout', () => {
      log('[navigate] Connection timeout');
      client.destroy();
      resolve(connected
        ? { success: false, error: `No answer yet from ${pluginLabel}` }
        : { success: false, error: `Connection timeout - is ${pluginLabel} running?`, unreachable: true, port });
    });

    client.on('error', (err) => {
      log('[navigate] Connection error:', err.code, err.message);
      client.destroy();
      if (err.code === 'ECONNREFUSED') {
        resolve({ success: false, error: `Cannot connect to ${pluginLabel}`, unreachable: true, port });
      } else {
        resolve({ success: false, error: `Connection error: ${err.message}` });
      }
    });

    client.connect(port, NAVIGATOR_HOST);
  });
}

ipcMain.handle('get-double-click-interval', createDoubleClickIntervalReader());

// Navigate to file:line in the IDE via the navigator plugin
ipcMain.handle('navigate-to-file', async (event, { filePath, line, column, matchText }) => {
  log('[navigate] Received file request:', filePath, line, column);
  return navigateToFile({
    filePath,
    line,
    column,
    matchText,
    sendNavigationRequest,
    frontendPort: FRONTEND_PORT,
  });
});

// Navigate to symbol in the IDE via the navigator plugin
ipcMain.handle('navigate-to-symbol', async (event, { symbolName, fileHint }) => {
  log('[navigate] Received symbol request:', symbolName, fileHint ? `(hint: ${fileHint})` : '');
  return navigateToSymbol({
    symbolName,
    fileHint,
    sendNavigationRequest,
    frontendPort: FRONTEND_PORT,
  });
});

// Get current caret position (file + line) from the frontend plugin on the IDE client
ipcMain.handle('get-caret-position', async () => {
  log('[navigate] Received caret request');
  return getCaretPosition({
    sendNavigationRequest,
    frontendPort: FRONTEND_PORT,
    backendPort: NAVIGATOR_PORT,
  });
});

ipcMain.handle('is-window-full-screen', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  return !!(win && !win.isDestroyed() && win.isFullScreen());
});

ipcMain.handle('get-caret-diagnostics', async () => {
  log('[navigate] Received caret diagnostics request');
  return getCaretDiagnostics({ sendNavigationRequest, frontendPort: FRONTEND_PORT });
});

// Every handoff to the OS goes through openExternal or openPath below, and the
// app it starts can take a while to come forward (a mail client from cold). Each
// one is announced as it starts, so the window can say so if it runs long (the
// renderer's handoff pill, which the other app taking focus dismisses); null
// ends it when no app is coming.
function announceHandoff(label) {
  try { if (mainWindow) mainWindow.webContents.send('os-handoff', label); } catch {}
}

// A web page that leaves the app, wherever its link was clicked. With a Chrome
// panel open that had the terminal last, the page opens there and the terminal
// goes beside it, if a CLI runs in it. Otherwise it is the default browser's.
async function openWebPage(url) {
  announceHandoff(handoffLabel(url));
  try {
    if (chromePanel) {
      foreground.allowOthers(); // Chrome, which the panel brings forward with the page
      if (await chromePanel.open(url, { folder: shellFolder() })) { announceHandoff(null); return; }
    }
    await shell.openExternal(url);
  } catch (e) {
    announceHandoff(null);
    throw e;
  }
  const offer = panelOffer && panelOffer.afterLink();
  if (offer) sendHint('panel-offer', offer);
}

async function openUrl(url) {
  if (/^https?:\/\//i.test(url)) {
    await openWebPage(url);
  } else if (opensExternally(url)) {
    announceHandoff(handoffLabel(url));
    try {
      await shell.openExternal(url);
    } catch (e) {
      announceHandoff(null);
      throw e;
    }
  }
}
ipcMain.handle('open-url', (_event, url) => openUrl(url));

// Hand a link to the real browser. The one exit the app offers a link it won't
// render itself — so it stays http(s) only: any other scheme would be asking the
// OS to launch a handler on a URL that came from a remote page, and is dropped
// with a log instead.
function openInRealBrowser(rawUrl, source) {
  if (!/^https?:\/\//i.test(rawUrl || '')) {
    log(`[links] ${source}: dropped non-http url ${rawUrl}`);
    return;
  }
  log(`[links] ${source} → browser: ${rawUrl}`);
  openWebPage(rawUrl).catch((e) => log(`[links] opening it failed: ${e && e.message}`));
}

// --- Resource file helpers (WSL path resolution) ---

let wslCommandRunner = null;
let wslRefusalNoticed = false;

// WSL in this state refuses every new session until it restarts, while the
// terminals already open keep working, so nothing else would say why this
// window's file and git lookups stopped. Once per window.
function noticeWslError(code) {
  if (wslRefusalNoticed || !/\/E_UNEXPECTED$/.test(code)) return;
  wslRefusalNoticed = true;
  log(`[wsl-helper] WSL refuses new sessions (${code}); told the user`);
  sendHint('wsl-notice', `WSL is refusing new sessions (${code}). Terminals already `
    + 'open keep working, but file and git lookups in this window have stopped. '
    + 'Restart WSL from PowerShell with: wsl --shutdown (it closes every WSL terminal).');
}

function getWslCommandRunner() {
  if (!wslCommandRunner) {
    wslCommandRunner = new WslCommandRunner({
      spawn,
      command: 'wsl',
      args: wslCommandArgs(['bash', '-lc', helperBootstrap()]),
      spawnOptions: { windowsHide: true, env: process.env },
      onDiagnostic: (message) => log(`[wsl-helper] ${message}`),
      onWslError: noticeWslError,
      startHoldMs: wslStartHoldMs,
    });
  }
  return wslCommandRunner;
}

async function wslExecRaw(args, options = {}) {
  if (process.platform === 'win32') {
    const result = await getWslCommandRunner().run(
      args.map((arg) => shellEscape(String(arg))).join(' '),
      {
        timeout: options.timeout || 3000,
        maxBuffer: options.maxBuffer || 20 * 1024 * 1024,
      },
    );
    if (result.code === 0) return result.stdout;

    const error = new Error(result.stderr || `WSL command exited with code ${result.code}`);
    error.code = result.code;
    error.stdout = result.stdout;
    error.stderr = result.stderr;
    throw error;
  }

  return new Promise((resolve, reject) => {
    execFile('wsl', wslCommandArgs(args), {
      timeout: options.timeout || 3000,
      maxBuffer: options.maxBuffer || 20 * 1024 * 1024,
    }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
}

async function wslExec(args) {
  const stdout = await wslExecRaw(args);
  return stdout.trim();
}

function shellEscape(s) {
  return "'" + s.replace(/'/g, "'\\''") + "'";
}

async function getWSLCwd() {
  if (!wslPidFile) return null;
  try {
    const result = await posixSh(
      `pid=$(cat -- ${shellEscape(wslPidFile)} 2>/dev/null) && ` +
      'test -n "$pid" && readlink -- "/proc/$pid/cwd"',
      { timeout: 3000 },
    );
    return result.code === 0 ? result.stdout.trim() : null;
  } catch {
    return null;
  }
}

// --- Clicked-path resolution (shared POSIX seam) ---
// One resolver for every clicked terminal path, on both platforms: the files
// live in WSL on Windows (where the UI process's own fs can't reach them) and
// locally on macOS, so all probing goes through posixSh. Returns
//   { path }              unique hit (absolute POSIX path)
//   { choices: [...] }    a relative-path search matched several files
//   null                  nothing found
// Resolution order: absolute / ~ verified as-is → exact under the live shell
// cwd → search under the cwd → search across $HOME. The home sweep makes paths
// printed by other repos/sessions clickable. A clicked path with slashes must
// match as a whole suffix (-path '*/src/foo.js'); a bare filename matches by
// -name. Bulky trees are pruned so the sweep returns within its timeout, and a
// timed-out find still yields the hits it printed before the kill.
// .git is pruned by content, not by name: conversation docs live at
// .git/conversation/<topic>.md by convention and review packages at
// .git/review/<slug>/<slug>.md, and both must stay clickable (a package opens
// as its review), while the rest of .git (objects, refs, a package's rendered
// .html and comment files) stays out of every search.
const CLICK_SEARCH_PRUNE = String.raw`\( -name node_modules -o -name .cache -o -name .npm -o -name Library -o \( -path '*/.git/*' ! -path '*/.git/conversation' ! -path '*/.git/conversation/*' ! -path '*/.git/review' ! -path '*/.git/review/*' \) -o \( -path '*/.git/review/*' ! -type d ! -name '*.md' \) \) -prune -o`;
const CLICK_SEARCH_MAX_CHOICES = 8;
// The markdown chooser filters as you type, so it can present a longer list of
// same-named files than the fixed Alt-click chooser (where 8 is all that fits).
const MARKDOWN_CHOICE_MAX = 200;
// Bare-name duplicate sweep (resolveMarkdownChoices): repo tree first and in
// full, then the repo's shared .git when the tree does not hold it (see
// gitCommonDirArg), then siblings until this many seconds elapse. Python because the walk
// must stop on a deadline, not on pipe backpressure; python3 is already a seam
// dependency (the stat probe).
const MARKDOWN_SIBLING_BUDGET_S = 3;
const MARKDOWN_SWEEP_PY = `
import os, sys, time
cwd, root, name = sys.argv[1], sys.argv[2], sys.argv[3]
budget, cap = float(sys.argv[4]), int(sys.argv[5])
git = os.path.normpath(os.path.join(cwd, sys.argv[6])) if len(sys.argv) > 6 and sys.argv[6] else None
prune = {"node_modules", ".cache", ".npm", "Library"}
hits = []
def sweep(top, skip, deadline):
    for dirpath, dirnames, filenames in os.walk(top):
        if deadline is not None and time.monotonic() > deadline:
            return
        if skip is not None and os.path.normpath(dirpath) == skip:
            dirnames[:] = []
            continue
        if os.path.basename(dirpath) == ".git":
            dirnames[:] = [d for d in dirnames if d in ("conversation", "review")]
            continue
        dirnames[:] = [d for d in dirnames if d not in prune]
        if name in filenames:
            hits.append(os.path.join(dirpath, name))
            if len(hits) >= cap:
                return
sweep(cwd, None, None)
if git and os.path.basename(git) == ".git" and not git.startswith(os.path.normpath(cwd) + os.sep) and len(hits) < cap:
    sweep(git, None, None)
if os.path.normpath(root) != os.path.normpath(cwd) and len(hits) < cap:
    sweep(root, os.path.normpath(cwd), time.monotonic() + budget)
sys.stdout.write("\\n".join(hits))
`;

// The repo's shared .git for a walk rooted at `folder`, as a shell argument
// that git fills in the walk's own command: no extra round trip, and empty
// outside a repo. Review packages and conversation docs live there, which a
// walk of the folder misses from a linked worktree (its .git is a file naming
// the shared one) or from a folder inside the repo.
function gitCommonDirArg(folder) {
  return `"$(git -C ${shellEscape(folder)} rev-parse --git-common-dir 2>/dev/null)"`;
}

async function searchClickedPath(root, rel, timeout) {
  const pattern = rel.includes('/')
    ? `-path ${shellEscape('*/' + rel)}`
    : `-name ${shellEscape(rel)}`;
  // `| head` instead of -quit: -quit is GNU-only, and head also caps the
  // multi-hit case (anything beyond the choice list is unpresentable anyway).
  const r = await posixSh(
    `find ${shellEscape(root)} ${CLICK_SEARCH_PRUNE} ${pattern} -print 2>/dev/null | head -${CLICK_SEARCH_MAX_CHOICES}`,
    { timeout });
  return r.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
}

// The clicked name tried directly inside folders the terminal has printed
// (src/mentioned-folders.js), nearest the click first: one shell round trip
// over every candidate path, hits in folder order. A scratch directory outside
// the repo and home is reachable no other way. `test -e` admits a folder too;
// markdown resolution passes -f.
async function mentionedFolderHits(folders, rel, { test = '-e' } = {}) {
  const list = sanitizeMentionedFolders(folders);
  if (list.length === 0) return [];
  const home = list.some((f) => f.startsWith('~'))
    ? (await posixSh('printf %s "$HOME"')).stdout.trim()
    : '';
  const candidates = mentionedFolderCandidates(list, rel, { home });
  if (candidates.length === 0) return [];
  const r = await posixSh(
    `for p in ${candidates.map(shellEscape).join(' ')}; do test ${test} "$p" && printf '%s\\n' "$p"; done; true`,
    { timeout: 5000 });
  return r.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
}

// The folders a click's IPC context carries, if any.
function clickContextFolders(context) {
  return sanitizeMentionedFolders(context && context.folders);
}

// search: 'fallback' (default) opens the nearest interpretation fast — an
// exact hit under the shell cwd wins outright, then the name inside a folder
// the terminal printed, and the wider searches only run when those miss.
// 'always' (Alt-click) runs the full sweep even when the cwd hit exists, so
// every candidate lands in the chooser (cwd hit first, printed folders' hits
// next). folders: see mentionedFolderHits.
async function resolveClickedPath(filePath, { search = 'fallback', folders = [] } = {}) {
  let p = String(filePath || '');
  if (p === '~' || p.startsWith('~/')) {
    const home = (await posixSh('printf %s "$HOME"')).stdout.trim();
    if (!home) return null;
    p = p === '~' ? home : `${home}/${p.slice(2)}`;
  }
  if (p.startsWith('/')) {
    // Absolute paths name one file — nothing to sweep for in either mode.
    return (await posixSh(`test -e ${shellEscape(p)}`)).code === 0 ? { path: p } : null;
  }
  // Strip ./ and any trailing slash so the suffix search sees the bare
  // relative path (find prints directories without a trailing /).
  const rel = p.replace(/^\.\/+/, '').replace(/\/+$/, '');
  if (!rel) return null;
  const cwd = await getPrimaryCwd();
  const exact = cwd && (await posixSh(`test -e ${shellEscape(cwd + '/' + rel)}`)).code === 0
    ? `${cwd}/${rel}` : null;
  if (exact && search === 'fallback') return { path: exact };
  // ../-relative paths only make sense against the cwd — no suffix to search by.
  if (rel.split('/').includes('..')) return exact ? { path: exact } : null;
  const mentioned = await mentionedFolderHits(folders, rel);
  if (mentioned.length && search === 'fallback') {
    return mentioned.length === 1 ? { path: mentioned[0] } : { choices: mentioned };
  }
  let hits = cwd ? await searchClickedPath(cwd, rel, 5000) : [];
  if (search === 'always' || hits.length === 0) {
    const home = (await posixSh('printf %s "$HOME"')).stdout.trim();
    if (home && home !== cwd) hits = hits.concat(await searchClickedPath(home, rel, 10000));
  }
  const unique = [...new Set([...(exact ? [exact] : []), ...mentioned, ...hits])]
    .slice(0, CLICK_SEARCH_MAX_CHOICES);
  if (unique.length === 0) return null;
  return unique.length === 1 ? { path: unique[0] } : { choices: unique };
}

function isMarkdownFilePath(filePath) {
  return /\.(?:md|markdown|mdown)$/i.test(String(filePath || ''));
}

// Markdown-viewer file IO — all through the shared POSIX seam. The docs live in
// the repo (WSL on Windows, where the UI process's own fs can't reach them), so
// the shell is both the only thing that works in production and what lets macOS
// exercise the same path. Commands are unix-standard and portable across
// WSL-Linux and macOS — no GNU-only flags: `test`, `find … | head`, `cat`, and
// python3 for stat (GNU `stat -c` vs BSD `stat -f` differ; python3 is already a
// hard dependency via the renderer, and gives mtime+size in one portable call).
// Silent-resolution face of resolveMarkdownChoices: the top choice, which is
// also the first row an ambiguity chooser would show. Every md resolution —
// viewer open, stat/refresh, history resolution — goes through the same discovery
// and ordering, so a gesture that can't show a chooser still lands on the same
// file an explicit click would default to.
async function resolveMarkdownPath(filePath) {
  const resolved = await resolveMarkdownChoices(filePath);
  if (!resolved) return null;
  return resolved.path || resolved.choices[0] || null;
}

// Markdown lookups cover the repo (the shell cwd) plus its sibling folders, so a
// doc in an adjacent repo — ../agent-stream-hub/stream.md, or a bare README.md
// that only lives next door — is clickable too. Rooting the sweep at the cwd's
// parent reaches the repo and every sibling in one find. We refuse to root at a
// top-level directory (/, /Users, /home, /mnt): that would be far too broad.
function markdownSiblingRoot(cwd) {
  const parent = String(cwd || '').replace(/\/+[^/]+\/*$/, '');
  if (!parent || parent === cwd || /^\/[^/]*$/.test(parent)) return cwd;
  return parent;
}

// When the repo and its siblings miss, sweep home. The OS route
// (resolveClickedPath) has always finished with a home sweep, and an .md click
// no longer falls through to it — so the md resolution must reach at least as
// far on its own, or a doc elsewhere under home reads as not found. Skipped
// when the sibling root already is home: that tree was just swept.
async function markdownHomeSweep(root, rel) {
  const home = (await posixSh('printf %s "$HOME"')).stdout.trim();
  if (!home || home === root) return [];
  return (await searchClickedPath(home, rel, 10000)).filter(isMarkdownFilePath);
}

// Resolve a clicked markdown path to either one file or a list of same-named
// candidates under the shell cwd. A bare filename (README.md) that occurs more
// than once in the tree returns { choices } so the renderer can show a picker —
// plain clicks used to silently take the first `find` hit. Absolute / ~ paths
// name one file; a path with separators is specific enough to resolve directly.
// Scope is the repo (cwd) tree plus its sibling folders, then home when those
// miss (node_modules etc. pruned; .git contributes only .git/conversation and
// the review packages, which the caller routes to the review flow); the
// show-every-candidate sweep stays reserved for the explicit Alt-click gesture.
// A folder the terminal printed (folders, see mentionedFolderHits) is tried
// ahead of the tree searches: for a path with separators it answers outright
// after the exact cwd hit; for a bare name its copies join the sweep's, right
// after the repo root's own copy, so a same-named file still surfaces a picker.
async function resolveMarkdownChoices(filePath, { folders = [] } = {}) {
  if (filePath.startsWith('/')) {
    return (await posixSh(`test -f ${shellEscape(filePath)}`)).code === 0 ? { path: filePath } : null;
  }
  if (filePath === '~' || filePath.startsWith('~/')) {
    const home = (await posixSh('printf %s "$HOME"')).stdout.trim();
    if (!home) return null;
    const abs = filePath === '~' ? home : `${home}/${filePath.slice(2)}`;
    return (await posixSh(`test -f ${shellEscape(abs)}`)).code === 0 ? { path: abs } : null;
  }
  const cwd = await getPrimaryCwd();
  if (!cwd) return null;
  const rel = filePath.replace(/^\.\/+/, '').replace(/\/+$/, '');
  if (!rel) return null;
  const root = markdownSiblingRoot(cwd);
  // A path with separators (docs/README.md) is specific — take the exact hit
  // under cwd, else the nearest suffix match; no chooser.
  if (rel.includes('/')) {
    const exact = `${cwd}/${rel}`;
    if ((await posixSh(`test -f ${shellEscape(exact)}`)).code === 0) return { path: exact };
    const mentioned = await mentionedFolderHits(folders, rel, { test: '-f' });
    if (mentioned.length) return { path: mentioned[0] };
    const hit = (await posixSh(
      `find ${shellEscape(root)} ${CLICK_SEARCH_PRUNE} -path ${shellEscape('*/' + rel)} -print 2>/dev/null | head -1`,
      { timeout: 10000 })).stdout.trim();
    if (hit) return { path: hit };
    const homeHit = (await markdownHomeSweep(root, rel))[0];
    return homeHit ? { path: homeHit } : null;
  }
  // A bare filename: list every same-named file so duplicates surface a picker.
  // The walk is two-phase with ordering built in: the repo (cwd) tree is swept
  // exhaustively — it is small and it is where duplicates matter — then the
  // sibling neighborhood gets a short wall-clock budget and contributes what it
  // found by the cutoff. A `find | head -N` pipeline can't do this: head waits
  // for N hits or EOF, so find walks the entire neighborhood even when every
  // copy was printed in the first second.
  const mentioned = await mentionedFolderHits(folders, rel, { test: '-f' });
  const swept = (await posixSh(
    `python3 -c ${shellEscape(MARKDOWN_SWEEP_PY)} ${shellEscape(cwd)} ${shellEscape(root)} ${shellEscape(rel)} ${MARKDOWN_SIBLING_BUDGET_S} ${MARKDOWN_CHOICE_MAX} ${gitCommonDirArg(cwd)}`,
    { timeout: 10000 }))
    .stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  const rootHit = `${cwd}/${rel}`;
  const hits = [...new Set([...(swept.includes(rootHit) ? [rootHit] : []), ...mentioned, ...swept])];
  if (hits.length === 0) {
    const homeHits = await markdownHomeSweep(root, rel);
    if (homeHits.length === 0) return null;
    return homeHits.length === 1 ? { path: homeHits[0] } : { choices: homeHits };
  }
  return hits.length === 1 ? { path: hits[0] } : { choices: hits };
}

async function statMarkdownFilePath(filePath, imagePaths) {
  if (!isMarkdownFilePath(filePath)) return { success: false, error: 'Not a markdown file' };
  const resolved = await resolveMarkdownPath(filePath);
  if (!resolved) return { success: false, error: 'File not found' };
  if (!isMarkdownFilePath(resolved)) return { success: false, error: 'Not a markdown file' };
  // A package renders through the review:// flow, never the md viewer. The
  // click path resolves the same shape first and routes there, so reaching this
  // is a caller that bypassed it.
  if (isReviewPackagePath(resolved)) {
    return { success: false, error: 'Review package: opens via the review:// flow' };
  }
  // Embedded-image paths ride the same spawn: one line of mtime per path after
  // the doc's own line, "-" for a file that does not exist (yet).
  const images = (Array.isArray(imagePaths) ? imagePaths : [])
    .filter((p) => typeof p === 'string' && p.startsWith('/'));
  const script = [
    'import os,sys',
    's=os.stat(sys.argv[1]); print(int(s.st_mtime*1000), s.st_size)',
    'for p in sys.argv[2:]:',
    '    try: print(int(os.stat(p).st_mtime*1000))',
    '    except OSError: print("-")',
  ].join('\n');
  const r = await posixSh(
    `python3 -c ${shellEscape(script)} ${[resolved, ...images].map(shellEscape).join(' ')}`);
  if (r.code !== 0) return { success: false, error: 'File not found' };
  const lines = r.stdout.trim().split('\n');
  const [mtimeMs, size] = lines[0].trim().split(/\s+/).map(Number);
  const imageMtimes = {};
  images.forEach((p, i) => {
    const raw = (lines[i + 1] || '').trim();
    imageMtimes[p] = /^\d+$/.test(raw) ? Number(raw) : null;
  });
  return {
    success: true,
    path: resolved,
    mtimeMs: Number.isFinite(mtimeMs) ? mtimeMs : null,
    size: Number.isFinite(size) ? size : null,
    imageMtimes,
  };
}

// file:// URL prefix that makes an absolute POSIX path loadable by the UI
// process — the viewer uses it to rewrite local image srcs. On Windows the
// docs live inside WSL, reachable only through the \\wsl.localhost UNC host.
let cachedFileUrlRoot = null;
async function getFileUrlRoot() {
  if (cachedFileUrlRoot !== null) return cachedFileUrlRoot;
  if (process.platform !== 'win32') {
    cachedFileUrlRoot = 'file://';
    return cachedFileUrlRoot;
  }
  let distro = process.env.WSL_DISTRO_NAME || '';
  if (!distro) { try { distro = String(await wslExec(['sh', '-lc', 'printf %s "$WSL_DISTRO_NAME"'])).trim(); } catch {} }
  cachedFileUrlRoot = distro ? `file://wsl.localhost/${distro}` : 'file://';
  return cachedFileUrlRoot;
}

ipcMain.handle('read-markdown-file', async (event, filePath) => {
  try {
    const statResult = await statMarkdownFilePath(filePath);
    if (!statResult.success) return statResult;
    const read = await posixSh(`cat -- ${shellEscape(statResult.path)}`);
    if (read.code !== 0) return { success: false, error: 'File not found' };
    return {
      success: true,
      path: statResult.path,
      content: read.stdout,
      mtimeMs: statResult.mtimeMs,
      size: statResult.size,
      imageRoot: await getFileUrlRoot(),
    };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('stat-markdown-file', async (event, filePath, imagePaths) => {
  try {
    return await statMarkdownFilePath(filePath, imagePaths);
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('resolve-markdown-choices', async (event, filePath, context) => {
  try {
    return await resolveMarkdownChoices(filePath, { folders: clickContextFolders(context) });
  } catch (e) {
    return null;
  }
});

// Resolve a clicked file path (e.g. a .html review page) to a file:// URL the
// embedded viewer's <webview> can load. WSL-aware on Windows.
// --- Review package rendering (the review:// launch) ---
// Invoke the bundled package renderer (src/tools/review.py) on the agent-authored
// package, in the reviewed repo, and report where the HTML landed + any structural
// issues (to route back to the agent). The renderer is Python; on Windows it runs
// inside WSL, where git + the repo live.
// Packaged, this file is unpacked from the asar (asarUnpack: src/tools/**) so an external
// process (WSL python) can actually read it — an in-asar path isn't a real file on
// disk. Point at the .unpacked copy; in dev there's no asar, so the replace no-ops.
const REVIEW_RENDERER = path
  .join(__dirname, 'tools', 'review.py')
  .replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);

function runProc(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      resolve({
        code: err && typeof err.code === 'number' ? err.code : (err ? 1 : 0),
        stdout: stdout || '',
        stderr: stderr || '',
      });
    });
  });
}

// The ONE platform seam for every git/file probe below. On Windows, keep one
// dedicated WSL helper alive and send it commands over stdin/stdout. Never send
// probes through the interactive PTY: that stream belongs to the user and agent.
// Reusing the helper also avoids creating a new WSL session for every lock poll.
function posixSh(command, opts = {}) {
  if (process.platform === 'win32') {
    return getWslCommandRunner().run(command, opts);
  }
  return runProc('bash', ['-lc', command], opts);
}

// Run a git subcommand in `folder` via the POSIX seam (each arg shell-escaped).
// (git is just another command through the seam — same as cat/test/find below.)
function gitIn(folder, args) {
  return posixSh(`cd ${shellEscape(folder)} && git ${args.map(shellEscape).join(' ')}`);
}

// Read a file's text through the seam (repo/.git files live in WSL on Windows,
// where the UI process's fs can't reach them). null if unreadable/missing.
async function catFile(p) {
  const r = await posixSh(`cat -- ${shellEscape(p)}`);
  return r.code === 0 ? r.stdout : null;
}

// The repo is everything before /.git/ (the package lives in the .git store); the
// renderer must run there so `git` resolves the right work tree.
function reviewRepoOf(pkg) {
  return pkg.includes('/.git/') ? pkg.split('/.git/')[0] : path.dirname(pkg);
}

// Run the package renderer in the reviewed repo. Shared POSIX command; the only
// platform bit is the renderer's own path — it lives on the host fs, so on Windows
// it needs translating to a WSL path (wslpath); elsewhere it's already POSIX.
async function runReviewRender(pkg, repo) {
  // wslpath -u turns the host (Windows) script path into a /mnt/c/… WSL path so the
  // WSL python can read it. Pass forward slashes — backslashes get eaten crossing
  // into wsl.exe (C:\…\x.py → C:…x.py); wslpath accepts `/` in a Windows path fine.
  const tool = process.platform === 'win32'
    ? (await wslExec(['wslpath', '-u', REVIEW_RENDERER.replace(/\\/g, '/')])).trim()
    : REVIEW_RENDERER;
  return posixSh(`cd ${shellEscape(repo)} && python3 ${shellEscape(tool)} ${shellEscape(pkg)}`);
}

// The Python a review renders with is the python3 a login shell finds in the
// reviewed repo (runReviewRender), which a version manager can pick by
// folder, so it is asked the same way, from the same place: through the seam,
// so on Windows it is WSL's. It prints its path, and exits 3 when
// markdown-it-py does not import, which is where review.py's parser stops.
const REVIEW_PYTHON_PROBE = [
  'import sys',
  'print(sys.executable)',
  'try:',
  `    import ${REVIEW_PYTHON_MODULE}`,
  'except ImportError:',
  '    sys.exit(3)',
].join('\n');

// { python, installed, missing }. Missing only when the interpreter ran and
// the import failed: a shell with no python3 is not a package to install. The
// cap is for a stuck shell, which on Windows would hold the WSL helper every
// other probe goes through; a probe it cuts off says neither, and the offer's
// wait asks again.
const REVIEW_PYTHON_PROBE_CAP_MS = 10_000;
async function reviewPythonState(repo) {
  const r = await posixSh(`cd ${shellEscape(repo)} && python3 -c ${shellEscape(REVIEW_PYTHON_PROBE)}`,
    { timeout: REVIEW_PYTHON_PROBE_CAP_MS });
  // A login shell's profile can print first; the interpreter's line is last.
  const python = r.stdout.trim().split('\n').pop().trim();
  const ran = python.startsWith('/');
  return { python: ran ? python : null, installed: ran && r.code === 0, missing: ran && r.code === 3 };
}

function reviewPackageArg(packagePath) {
  const pkg = String(packagePath || '');
  return /\.md$/i.test(pkg) && pkg.startsWith('/') ? pkg : null;
}

// The install offer's wait (review-dep-offer.js): does the import work now?
ipcMain.handle('review-dep-state', async (_event, packagePath) => {
  const pkg = reviewPackageArg(packagePath);
  if (!pkg) return { installed: false };
  try {
    return { installed: (await reviewPythonState(reviewRepoOf(pkg))).installed };
  } catch {
    return { installed: false };
  }
});

// The offer's ask: the prompt for the interpreter found now, pasted into the
// agent's composer and submitted, as the agent-threads clone's is
// (md-runbook-clone). Found installed already, there is nothing to ask.
ipcMain.handle('review-dep-install', async (_event, packagePath) => {
  const pkg = reviewPackageArg(packagePath);
  if (!pkg) return { ok: false, error: 'Not a review package path' };
  try {
    const state = await reviewPythonState(reviewRepoOf(pkg));
    if (state.installed) return { ok: true, installed: true };
    if (!state.missing) return { ok: false, error: 'python3 was not found' };
    return pasteAgentPing(reviewDepInstallPrompt(state.python))
      ? { ok: true }
      : { ok: false, error: 'No active terminal process' };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// review.py does not write the comments store: main is its sole writer. The
// renderer emits its re-anchor verdicts as a <stem>-reanchor.json mutations
// file and main applies them here, under the same per-path lock every other
// store write takes — closing the lost-update window the renderer's own
// read-modify-write used to leave open against a concurrent user action.
async function applyReanchorMutations(pkg) {
  const reanchorPosix = pkg.replace(/\.md$/i, '-reanchor.json');
  const raw = await catFile(reanchorPosix);
  if (raw == null) return;
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch {}
  const list = parsed && Array.isArray(parsed.threads) ? parsed.threads : [];
  if (list.length) {
    const fsStore = await fsPathFromPosix(pkg.replace(/\.md$/i, '-comments.json'));
    await withCommentsLock(fsStore, async () => {
      const store = await loadCommentStore(fsStore);
      const byId = new Map(store.threads.map((t) => [t.id, t]));
      let changed = false;
      for (const m of list) {
        const t = m && byId.get(m.id);
        if (!t) continue;
        if (m.anchor && typeof m.anchor === 'object'
            && JSON.stringify(t.anchor || {}) !== JSON.stringify(m.anchor)) {
          t.anchor = m.anchor;
          changed = true;
        }
        if ((m.anchor_status === 'ok' || m.anchor_status === 'moved' || m.anchor_status === 'lost')
            && t.anchor_status !== m.anchor_status) {
          t.anchor_status = m.anchor_status;
          changed = true;
        }
      }
      if (changed) await saveCommentStore(fsStore, store);
    }).catch(() => {});
  }
  await posixSh(`rm -f ${shellEscape(reanchorPosix)}`);
}

// Auto-refresh: while a review is open, keep it current as the change evolves —
// re-render (which re-anchors existing comments) and reload the viewer only if the
// rendered HTML actually changed (no flicker). Two signals feed it:
//   · the package .md (the agent's prose/ordering) — a directory watch; and
//   · the git diff itself (source edits / new commits) — a polled fingerprint,
//     because raw files can't capture both modes (a range diff ignores the work
//     tree; only a commit moves it) and the agent edits from inside this window,
//     so a focus trigger would never fire for its own changes.
// Comments that can't be re-anchored land as `lost` for the agent to repoint
// (see produce-review-pages.md round-trip).
let reviewSync = null;

function stopReviewSync() {
  if (!reviewSync) return;
  if (reviewSync.pollTimer) { try { clearTimeout(reviewSync.pollTimer); } catch {} }
  reviewSync = null;
}

// `git diff <scopeArg>` reproduces the embedded diff, so its hash is the
// source-change signal.
async function gitDiffHash(repo, scopeArg) {
  if (!scopeArg) return null;
  const res = await gitIn(repo, ['diff', scopeArg]);
  return crypto.createHash('sha1').update(res.stdout).digest('hex');
}

// The repo's current branch name (real, unsanitized) — for the branch-change
// monitor below. null when the repo isn't a git work tree / detached HEAD.
async function gitCurrentBranch(repo) {
  if (!repo) return null;
  const res = await gitIn(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const b = res.code === 0 ? res.stdout.trim() : '';
  return (b && b !== 'HEAD') ? b : null;
}

// True if the repo has uncommitted TRACKED changes (untracked excluded). Drives
// the review's dirty rejection — re-rendered on toggle so the reject is live.
async function gitDirty(repo) {
  if (!repo) return false;
  const res = await gitIn(repo, ['status', '--porcelain=v2', '--untracked-files=no']);
  if (res.code !== 0) return false;
  // Match real porcelain-v2 change entries (1/2/u), not "any output" — the login-shell
  // git probe can carry profile/tool stdout that would otherwise count as dirty.
  return res.stdout.split('\n').some((l) => /^[12u] /.test(l));
}

// The current HEAD commit — moves on a new commit, branch switch, or reset. The
// review poll watches it so behind/diverged banner changes show without a reopen:
// a fixed range's diff hash doesn't change when HEAD advances past the tip.
async function gitHead(repo) {
  if (!repo) return null;
  const res = await gitIn(repo, ['rev-parse', 'HEAD']);
  return res.code === 0 ? res.stdout.trim() : null;
}

async function fileHash(p) {
  const t = await catFile(p);
  return t == null ? null : crypto.createHash('sha1').update(t).digest('hex');
}

// What a render reads, read now (review-sync.js changedInputs). The package is
// read once for both its hash and the scope it names, so the diff is hashed for
// the range the package states at this moment, not the one it opened with.
async function readReviewInputs(pkg, repo) {
  const text = await catFile(pkg);
  // The agent's repoints: a render judges each thread's anchor with them
  // applied (review.py reanchor_comments), so a new one needs a render.
  const repoints = repointsKey(await catFile(pkg.replace(/\.md$/i, '-agent.jsonl')));
  return {
    md: text == null ? null : crypto.createHash('sha1').update(text).digest('hex'),
    diff: await gitDiffHash(repo, text == null ? null : parseScopeArg(text)),
    dirty: await gitDirty(repo),
    head: await gitHead(repo),
    anchors: repoints ? crypto.createHash('sha1').update(repoints).digest('hex') : null,
  };
}

// The refresh loop's render; review-sync.js decides when it runs and keeps the
// baseline. Reloads the viewer only when the rendered HTML changed (no flicker).
// Only a package change is the agent's new content, which brings the band up:
// source edits, commits and the dirty flag reload the page in place. It counts
// even when the page is unchanged, since a render already running when the
// package was written may have shown it, under the inputs that started it.
async function renderOpenReview(w, moved) {
  if ((await posixSh(`test -f ${shellEscape(w.pkg)}`)).code !== 0) return false; // package gone
  const on = moved.join('+');
  const started = Date.now();
  try {
    const res = await runReviewRender(w.pkg, w.repo);  // writes html + emits re-anchor verdicts
    await applyReanchorMutations(w.pkg);               // main applies them, under the store lock
    w.commentsHash = await fileHash(w.commentsPath);   // re-anchor may have moved it — don't re-fire
    const h = await fileHash(w.htmlPath);
    const changed = !!h && h !== w.htmlHash;
    log(`[review-sync] rendered on ${on}: exit ${res.code} in ${Date.now() - started}ms, `
      + `page ${changed ? 'changed' : 'unchanged'}`
      + (res.code !== 0 ? ` — ${res.stderr.trim().split('\n').pop()}` : ''));
    // A failed render leaves the last good page up, which would pass for current,
    // so the viewer says so; the next render that works takes that back down.
    const failed = res.code !== 0;
    if ((failed || w.renderFailed) && mainWindow && mainWindow.webContents) {
      mainWindow.webContents.send('review-render-status', {
        failed, error: failed ? (res.stderr.trim() || `renderer exited ${res.code}`) : undefined,
      });
    }
    w.renderFailed = failed;
    if (changed) w.htmlHash = h;
    const agent = !failed && moved.includes('md');
    if ((changed || agent) && mainWindow && mainWindow.webContents) {
      mainWindow.webContents.send('review-rerendered', {
        htmlPath: w.htmlPath, reload: changed, agent, waiting: agent && await reviewAwaitsAgent(w),
      });
    }
  } catch (e) {
    // Transient edit/render races: the baseline stays, so the next tick re-renders.
    log(`[review-sync] render on ${on} failed: ${e && e.message}`);
    return false;
  }
}

// Whether a thread the user sent on the open review still waits on the agent,
// which holds the band's move for the agent's writes (viewer-band.js
// agentWrote). An unreadable store holds nothing.
async function reviewAwaitsAgent(w) {
  try {
    const { merged } = await mergedCommentStore(await fsPathFromPosix(w.commentsPath));
    return merged.threads.some(threadAwaitsAgent);
  } catch {
    return false;
  }
}

// `inputs` is what the open render was made from, read before it ran.
async function startReviewSync(pkg, repo, htmlPath, inputs) {
  stopReviewSync();
  reviewDiffKeys.clear(); // a freshly-opened review starts with no baseline (no first-render flash)
  const commentsPath = pkg.replace(/\.md$/i, '-comments.json');
  const journalPath = pkg.replace(/\.md$/i, '-agent.jsonl');
  const w = {
    pollTimer: null, pkg, repo, htmlPath, commentsPath, journalPath,
    htmlHash: await fileHash(htmlPath),
    commentsHash: await fileHash(commentsPath),
    journalHash: await fileHash(journalPath),
  };
  w.sync = createReviewSync({
    readInputs: () => readReviewInputs(pkg, repo),
    render: (moved) => renderOpenReview(w, moved),
  }, inputs);
  reviewSync = w;
  log(`[review-sync] watching ${pkg}`);
  // One poll covers every signal — all through the seam, so it works where the
  // files live in WSL (fs.watch can't see a WSL dir from a Windows process):
  //   · the package .md (the agent's prose/ordering) — its content fingerprint;
  //   · the git diff (source edits within scope) — a hash of `git diff <scope>`;
  //   · the dirty flag (uncommitted tracked changes) — for the live banner;
  //   · HEAD (new commit / branch switch) — so the behind/diverged banner updates
  //     in place, since a fixed range's diff doesn't move when HEAD advances.
  // The next poll is set when this one ends, so two never overlap
  // (review-sync.js nextPollDelay). A hidden or minimized window has nobody
  // reading the review, so it skips the reads; the first poll after it is back
  // catches up.
  const poll = async () => {
    if (reviewSync !== w) return;
    const started = Date.now();
    try {
      const outOfSight = windowHidden || !mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized();
      if (!outOfSight) await pollOpenReview(w);
    } catch { /* transient read error: try again next poll */ }
    finally {
      if (reviewSync === w) w.pollTimer = setTimeout(poll, nextPollDelay(Date.now() - started));
    }
  };
  w.pollTimer = setTimeout(poll, REVIEW_POLL_MS);
}

async function pollOpenReview(w) {
  if ((await w.sync.tick()).length) return;
  // Comments-only change (an agent reply, no source/diff change): surface it IN PLACE with a
  // pulse — an rv-refresh, not a re-render/reload. A comment leaves the rendered HTML
  // identical, so nothing would reload otherwise, and a reload would wipe the pulse baseline.
  // The agent's replies arrive as journal appends now, so the journal is watched the same
  // way — either file changing means the merged view the overlay renders has moved.
  // The journal has one writer, the agent, so its change is the agent's new
  // content, which brings the band up full once the agent is through
  // (viewer-band.js agentWrote).
  const cj = await fileHash(w.commentsPath);
  const aj = await fileHash(w.journalPath);
  const agent = (aj || '') !== (w.journalHash || '');
  if ((cj && cj !== w.commentsHash) || agent) {
    w.commentsHash = cj || w.commentsHash;
    w.journalHash = aj;
    const waiting = agent && await reviewAwaitsAgent(w);
    if (mainWindow && mainWindow.webContents) mainWindow.webContents.send('review-comments-changed', { agent, waiting });
  }
}

// A review card's document (renderer.js, openReviewDoc): is the file on disk
// the version the review shows, at the tip of its range? When not, why: its
// uncommitted changes, later commits, or a branch the tip is not on. The
// tip is read as review.py reads it (the range's right end, HEAD when bare).
ipcMain.handle('review-doc-state', async (event, packagePath, relPath) => {
  try {
    const pkg = String(packagePath || '');
    const rel = String(relPath || '').replace(/^\/+/, '');
    if (!/\.md$/i.test(pkg) || !rel || rel.split('/').includes('..')) return { ok: false };
    const fmText = await catFile(pkg);
    const fm = ((fmText || '').match(/^---\n([\s\S]*?)\n---/) || [, ''])[1];
    const range = (fm.match(/^\s*range:\s*(\S+)/m) || [, ''])[1];
    if (!range) return { ok: false };
    const tip = range.replace('...', '..').split('..').pop().trim() || 'HEAD';
    const repo = reviewRepoOf(pkg);
    const t = shellEscape(tip);
    const r = shellEscape(rel);
    const res = await posixSh(`cd ${shellEscape(repo)} || exit 9
git cat-file -e ${shellEscape(`${tip}:${rel}`)} 2>/dev/null || { echo absent; exit 0; }
git diff --quiet ${t} -- ${r}; c=$?
git diff --quiet HEAD -- ${r}; u=$?
git diff --quiet ${t} HEAD -- ${r}; l=$?
git merge-base --is-ancestor ${t} HEAD; a=$?
echo "$c $u $l $a"`);
    const out = String(res.stdout || '').trim();
    if (res.code !== 0 || !/^\d+ \d+ \d+ \d+$/.test(out)) return { ok: false };
    const [c, u, l, a] = out.split(' ').map(Number);
    return { ok: true, tip, changed: c === 1, uncommitted: u === 1, later: l === 1, headHasTip: a === 0 };
  } catch (err) {
    return { ok: false, error: err && err.message };
  }
});

ipcMain.handle('render-review-package', async (event, packagePath) => {
  try {
    const pkg = String(packagePath || '');
    if (!/\.md$/i.test(pkg)) return { ok: false, error: 'not a .md review package path' };
    const repo = reviewRepoOf(pkg);
    const htmlPath = pkg.replace(/\.md$/i, '.html');
    // Reject (don't open) only an unusable scope — a base: or a missing range. A dirty
    // tree / commit mismatch still opens; review.py flags it with a red out-of-date
    // banner + a Notify-agent button (no auto-prompt — the user clicks it).
    let reject = false;
    const fmText = await catFile(pkg);
    if (fmText != null) {
      const fm = (fmText.match(/^---\n([\s\S]*?)\n---/) || [, ''])[1];
      reject = !/^\s*range:\s*\S/m.test(fm);
    }
    const inputs = await readReviewInputs(pkg, repo); // before the render reads them
    const res = await runReviewRender(pkg, repo);
    // A render that failed for want of markdown-it-py is one the agent can
    // fix: the renderer offers to ask it (review-dep-offer.js).
    const dep = res.code !== 0 ? await reviewPythonState(repo) : null;
    await applyReanchorMutations(pkg);
    await startReviewSync(pkg, repo, htmlPath, inputs); // auto-refresh as package/source evolve
    return {
      ok: res.code === 0,
      reject,
      htmlPath,
      error: res.code !== 0 ? (res.stderr.trim() || `renderer exited ${res.code}`) : undefined,
      ...(dep && dep.missing
        ? { missingDep: { python: dep.python, prompt: reviewDepInstallPrompt(dep.python) } }
        : {}),
    };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// Cheap existence check for auto-open: does this review package (.md) actually
// exist? Goes through the shared POSIX seam (so it's tested on macOS) and changes
// no state, so a stale or hypothetical review:// path is skipped silently rather
// than disturbing an open review.
ipcMain.handle('review-package-exists', async (_event, packagePath) => {
  const pkg = String(packagePath || '');
  if (!/\.md$/i.test(pkg) || !pkg.startsWith('/')) return false;
  const r = await posixSh(`test -f ${shellEscape(pkg)}`);
  return r.code === 0;
});

// Existence check for file:// viewer candidates. Terminal
// prose — an agent printing an example link — is lexically indistinguishable
// from a printed real link; whether the file is on disk is the check prose
// can't fake.
ipcMain.handle('viewer-file-exists', async (_event, filePath) => {
  const p = String(filePath || '');
  if (!p.startsWith('/')) return false;
  const r = await posixSh(`test -f ${shellEscape(p)}`);
  return r.code === 0;
});

// Scope-1 diff-line pulse: a review reloads wholesale on auto-refresh, wiping the guest, so
// the prior render's new-side line keys live here. Get-and-set — return the prior set (for the
// guest to diff+pulse against) and store the current. A null prior = first render = no flash.
const reviewDiffKeys = new Map();
ipcMain.handle('rv-diff-baseline', (_e, arg) => {
  const id = arg && arg.reviewId;
  if (!id) return null;
  const prior = reviewDiffKeys.get(id) || null;
  reviewDiffKeys.set(id, (arg && Array.isArray(arg.keys)) ? arg.keys : []);
  return prior;
});

// The viewer closed (GC) → stop the review auto-refresh poll/watch.
ipcMain.on('review-viewer-closed', () => {
  if (reviewSync) log(`[review-sync] stopped watching ${reviewSync.pkg}`);
  stopReviewSync();
  reviewDiffKeys.clear();
});

// --- Lock status (agent-lock) ---
// Poll the session's repo root with git only and show who holds agent-lock's
// lock/agent as a padlock in the chrome bar (src/chrome-bar.js). Status only:
// no notice, no interrupt. The decision is pure (src/lock-status.js); this is
// the git I/O, the holder-window lookup, and the poll. Design, and why there
// are no warnings: .git/conversation/lock-warnings.md.
const LOCK_POLL_HELD_MS = 4000;   // cadence while there is something to show
const LOCK_POLL_QUIET_MS = 12000; // cadence while there is not
// A holder whose window produced no output for this long shows hollow
// ("idle"). Windows refresh lastWorkingAt at most every ACTIVITY_REFRESH_MS
// (30 s), so the threshold sits above that to keep a working holder filled.
const LOCK_IDLE_MS = 60_000;
let lockWatch = null;               // { repoRoot, timer }
let lockState = { state: 'none' };  // the latest decision; rides the chrome-state payload

// The session's primary folder = the live shell cwd (WSL: /proc/<pid>/cwd; else
// the pty's cwd via lsof, falling back to the spawn cwd).
async function getPrimaryCwd() {
  if (process.platform === 'win32') return await getWSLCwd();
  try {
    if (ptyProcess && ptyProcess.pid) {
      const r = await runProc('lsof', ['-a', '-p', String(ptyProcess.pid), '-d', 'cwd', '-Fn']);
      const n = r.stdout.split('\n').find((l) => l.startsWith('n'));
      if (n) return n.slice(1).trim();
    }
  } catch {}
  return ptyStartingCwd();
}

// Linux and WSL: Cursor's per-process log changes when the interactive CLI
// switches chats. Schedule off PTY output as well as prompts so accepting
// /resume captures the selection before the next prompt. Bursts share a probe.
function canProbeCursorChat() {
  return detectedCli === 'agent' && activeFileWritten && ptyProcess
    && (process.platform === 'linux' || process.platform === 'win32');
}

function scheduleCursorChatProbe() {
  if (!canProbeCursorChat() || quitting || cursorChatTimer) return;
  cursorChatTimer = setTimeout(() => {
    cursorChatTimer = null;
    if (cursorChatInFlight) scheduleCursorChatProbe();
    else refreshCursorChat();
  }, 500);
  cursorChatTimer.unref();
}

function refreshCursorChat() {
  if (!canProbeCursorChat()) return Promise.resolve(null);
  if (cursorChatInFlight) return cursorChatInFlight;
  const pty = ptyProcess;
  const id = sessionIndex;
  cursorChatInFlight = (async () => {
    const pid = process.platform === 'win32'
      ? `$(cat -- ${shellEscape(wslPidFile)})` : String(pty.pid);
    const script = fs.readFileSync(path.join(__dirname, 'cursor-chat-probe.py'), 'utf8');
    const r = await posixSh(`python3 -c ${shellEscape(script)} "${pid}"`, { timeout: 2000 });
    if (r.code !== 0 || ptyProcess !== pty || sessionIndex !== id || !canProbeCursorChat()) return null;
    const line = r.stdout.split('\n').find((row) => row.startsWith('cursor-chat\t'));
    if (!line) return null;
    const found = JSON.parse(line.slice('cursor-chat\t'.length));
    cursorChatReports++;
    recordConversation(found);
    return found;
  })().catch((err) => {
    log('[conversation] Cursor log probe failed: ' + (err && err.message));
    return null;
  }).finally(() => { cursorChatInFlight = null; });
  return cursorChatInFlight;
}

// The conversation a Cursor Agent or Claude Code session runs, read a few
// seconds after each prompt the capture logs, by when the CLI has opened the
// conversation that prompt went to (src/cli-conversation.js). One not found
// yet is asked about once more, later; a later prompt starts over. Only a
// change is logged, so a resumed window that stays on its conversation
// writes nothing.
const CONVERSATION_PROBE_DELAYS_MS = [3000, 15000];
function scheduleConversationProbe() {
  if (!conversationProbe(detectedCli) || sessionIndex === null) return;
  clearTimeout(conversationProbeTimer);
  const id = sessionIndex;
  const shellPty = ptyProcess;
  const attempt = (n) => {
    conversationProbeTimer = setTimeout(async () => {
      conversationProbeTimer = null;
      let found;
      try {
        if (canProbeCursorChat() && await refreshCursorChat() !== null) return;
        const reports = cursorChatReports;
        found = await probeConversation();
        // A live Cursor log report can arrive while the legacy probe runs.
        if (cursorChatReports !== reports) return;
      } catch (err) {
        log('[conversation] probe failed: ' + (err && err.message));
        return;
      }
      if (sessionIndex !== id || ptyProcess !== shellPty) return;
      if (found === null) {
        if (n + 1 < CONVERSATION_PROBE_DELAYS_MS.length) attempt(n + 1);
        return;
      }
      recordConversation(found);
    }, CONVERSATION_PROBE_DELAYS_MS[n]);
    if (typeof conversationProbeTimer.unref === 'function') conversationProbeTimer.unref();
  };
  attempt(0);
}

// null when the probe cannot tell; else the CLI's reading of it.
async function probeConversation() {
  const probe = conversationProbe(detectedCli);
  if (!probe) return null;
  const stdout = await askUnderShell(probe.script, 10_000);
  return stdout === null ? null : probe.read(stdout, (text) => crypto.createHash('md5').update(text).digest('hex'));
}

// What a script about the processes under this window's shell prints, or null.
async function askUnderShell(script, timeout) {
  let pidExpr;
  if (process.platform === 'win32') {
    if (!wslPidFile) return null;
    pidExpr = `$(cat -- ${shellEscape(wslPidFile)})`;
  } else {
    if (!ptyProcess || !ptyProcess.pid) return null;
    pidExpr = String(ptyProcess.pid);
  }
  const r = await posixSh(script(pidExpr), { timeout });
  return r.code === 0 ? r.stdout : null;
}

// A Codex session's thread, found by the name its title carries (Codex keeps
// no per-window trace of the id: src/cli-conversation.js). Asked when a title
// with a name is logged; the store may record the name a moment after the
// title shows it, so a miss is asked again, a little later. A newer name
// starts over.
const CODEX_LOOKUP_DELAYS_MS = [500, 5000, 20000];
let codexLookupTimer = null;
function scheduleCodexLookup(title) {
  if (detectedCli !== 'codex' || sessionIndex === null) return;
  const name = codexThreadName(title);
  if (!name) return;
  clearTimeout(codexLookupTimer);
  const id = sessionIndex;
  const shellPty = ptyProcess;
  const dir = sessionCwd;
  const attempt = (n) => {
    codexLookupTimer = setTimeout(async () => {
      codexLookupTimer = null;
      let found;
      try { found = await lookupCodexThread(dir, name, { live: true }); } catch (err) {
        log('[conversation] codex lookup failed: ' + (err && err.message));
        return;
      }
      if (sessionIndex !== id || ptyProcess !== shellPty) return;
      if (found !== null) recordConversation(found);
      else if (n + 1 < CODEX_LOOKUP_DELAYS_MS.length) attempt(n + 1);
    }, CODEX_LOOKUP_DELAYS_MS[n]);
    if (typeof codexLookupTimer.unref === 'function') codexLookupTimer.unref();
  };
  attempt(0);
}

// null when no thread of that name is found; else readCodexThread's answer.
// Without a directory, only a name no other thread shares finds one. `live`
// when the name was just read off this session's title.
async function lookupCodexThread(dir, name, { live = false } = {}) {
  if (!name) return null;
  dir = dir || '';
  const r = await posixSh(codexThreadScript(dir, name, shellEscape), { timeout: 10_000 });
  if (r.code !== 0) return null;
  return readCodexThread(r.stdout, dir, { live });
}

function recordConversation(found) {
  const next = found && found.id ? { id: found.id, dir: found.dir } : null;
  if (sessionIndex === null || sameConversation(next, sessionConversation)) return;
  const event = { e: 'conversation', id: sessionIndex, conversation: next ? next.id : null };
  if (next) event.dir = next.dir;
  sessionsLog.appendEvent(app.getPath('userData'), event);
  sessionConversation = next;
  log('[conversation] session ' + sessionIndex + ' runs ' + (next ? next.id : 'a conversation it cannot resume by id'));
}

// Whether the shell is at its prompt, running nothing: the terminal's
// foreground process group is then the shell's own, since an interactive
// shell gives every command it runs a group of its own. That holds for any
// CLI, and background jobs leave the terminal to the shell. null when the
// probe cannot tell (no controlling terminal reads as 0 or -1).
async function shellAtPrompt() {
  let r;
  if (process.platform === 'win32') {
    if (!wslPidFile) return null;
    // /proc/<pid>/stat: pgrp and tpgid are the 3rd and 6th fields after the
    // parenthesised command name, which may itself hold spaces.
    r = await posixSh(
      `pid=$(cat -- ${shellEscape(wslPidFile)}) && read -r stat < "/proc/$pid/stat" && ` +
      'set -- ${stat##*) } && echo "$3 $6"',
      { timeout: 3000 },
    );
  } else {
    if (!ptyProcess || !ptyProcess.pid) return null;
    r = await runProc('/bin/ps', ['-o', 'pgid=,tpgid=', '-p', String(ptyProcess.pid)], { timeout: 3000 });
  }
  if (r.code !== 0) return null;
  const [pgid, tpgid] = lastLine(r.stdout).split(/\s+/).map(Number);
  if (!(pgid > 0) || !(tpgid > 0)) return null;
  return pgid === tpgid;
}

// The command line of the process holding the terminal: the leader of its
// foreground process group. '' when the shell holds it, or it cannot be read.
async function foregroundCommand() {
  let r;
  if (process.platform === 'win32') {
    if (!wslPidFile) return '';
    r = await posixSh(
      `pid=$(cat -- ${shellEscape(wslPidFile)}) && read -r stat < "/proc/$pid/stat" && ` +
      'set -- ${stat##*) } && [ "$3" != "$6" ] && tr "\\0" " " < "/proc/$6/cmdline"; true',
      { timeout: 3000 },
    );
    return r.code === 0 ? lastLine(r.stdout) : '';
  }
  if (!ptyProcess || !ptyProcess.pid) return '';
  r = await runProc('/bin/ps', ['-o', 'pgid=,tpgid=', '-p', String(ptyProcess.pid)], { timeout: 3000 });
  if (r.code !== 0) return '';
  const [pgid, tpgid] = lastLine(r.stdout).split(/\s+/).map(Number);
  if (!(tpgid > 0) || pgid === tpgid) return '';
  r = await runProc('/bin/ps', ['-o', 'args=', '-p', String(tpgid)], { timeout: 3000 });
  return r.code === 0 ? lastLine(r.stdout) : '';
}

// Whether the shell holds a stopped job: a CLI suspended with Ctrl+Z leaves the
// shell at its prompt and is still this window's. null when it cannot be read.
async function shellHasStoppedJob() {
  let r;
  let stats;
  if (process.platform === 'win32') {
    if (!wslPidFile) return null;
    r = await posixSh(`pid=$(cat -- ${shellEscape(wslPidFile)}) && ps -o stat= --ppid "$pid"; true`, { timeout: 3000 });
    if (r.code !== 0) return null;
    stats = r.stdout.split('\n').map((l) => l.trim());
  } else {
    if (!ptyProcess || !ptyProcess.pid) return null;
    r = await runProc('/bin/ps', ['-A', '-o', 'ppid=,stat='], { timeout: 3000 });
    if (r.code !== 0) return null;
    stats = r.stdout.split('\n').map((l) => l.trim().split(/\s+/))
      .filter(([ppid]) => Number(ppid) === ptyProcess.pid).map(([, stat]) => stat || '');
  }
  return stats.some((stat) => /^T/.test(stat));
}

// Whether the CLI launched here is running, read from the shell (shellAtPrompt)
// when something suggests a change: the launch, the keys that end a CLI, a
// shell prompt in the output. A CLI seen running and then gone has exited, by
// any route: its keys, its own command, a crash. Seen running means the
// process holding the terminal is that CLI by its command line
// (commandRunsCli): after a launch that failed, the next thing the shell runs
// there is not the CLI, and its end is not the session's.
//
//   launch     watchCliStart polls until the CLI holds the terminal.
//   exit       two readings at the prompt, and no stopped job, end the session
//              in place (endSessionInPlace).
const CLI_START_POLL_MS = 400;
const CLI_START_WATCH_MS = 20_000;
const CLI_EXIT_CONFIRM_MS = 250;
let cliSeenRunning = false;
let cliStartPoll = null;
let cliProbeTimer = null;
let cliProbing = false;

function watchCliStart() {
  cliSeenRunning = false;
  promptToCome = { soon: false };
  clearInterval(cliStartPoll);
  const deadline = Date.now() + CLI_START_WATCH_MS;
  cliStartPoll = setInterval(() => {
    if (!cliSeenRunning && detectedCli && ptyProcess && Date.now() < deadline) {
      probeCli();
      return;
    }
    clearInterval(cliStartPoll);
    cliStartPoll = null;
    noteFailedLaunch();
  }, CLI_START_POLL_MS);
  if (typeof cliStartPoll.unref === 'function') cliStartPoll.unref();
}

function scheduleCliProbe(delayMs, { again = false } = {}) {
  clearTimeout(cliProbeTimer);
  cliProbeTimer = setTimeout(async () => {
    cliProbeTimer = null;
    const running = await probeCli();
    // A CLI can take a moment to leave after its key.
    if (again && running && !cliProbeTimer) scheduleCliProbe(1500);
  }, delayMs);
  if (typeof cliProbeTimer.unref === 'function') cliProbeTimer.unref();
}

// Returns whether the CLI is running, as far as this reading tells.
async function probeCli() {
  if (cliProbing || !detectedCli || !ptyProcess || spinHeal || shellSwap || quitting) return cliSeenRunning;
  cliProbing = true;
  const shellPty = ptyProcess;
  const cli = detectedCli;
  const same = () => ptyProcess === shellPty && detectedCli === cli && !spinHeal && !quitting;
  try {
    const atPrompt = await shellAtPrompt();
    if (!same() || atPrompt === null) return cliSeenRunning;
    if (!atPrompt) {
      if (!cliSeenRunning) {
        cliSeenRunning = commandRunsCli(await foregroundCommand(), cli) && same();
      }
      return true;
    }
    if (!cliSeenRunning) return false;
    await new Promise((resolve) => setTimeout(resolve, CLI_EXIT_CONFIRM_MS));
    if (!same() || (await shellAtPrompt()) !== true) return cliSeenRunning;
    if ((await shellHasStoppedJob()) !== false || !same()) return cliSeenRunning;
    cliSeenRunning = false;
    onCliExited();
    return false;
  } catch (err) {
    log('[cli] probe failed: ' + (err && err.message));
    return cliSeenRunning;
  } finally {
    cliProbing = false;
  }
}

// The CLI is gone and the shell is back. A window whose CLI had started (its
// title arrived, or it was a resume) was that session's: the session ends as
// it does when such a window is closed, and the window starts over on the
// picker, where the next session begins or this one resumes. A hidden window
// has no one to pick, and keeps its session until it is brought back and
// closed. A launch that never became a session (`claude --version`, or one left
// at its first question) leaves the shell it was typed in.
function onCliExited() {
  if (windowHidden || headlessExitStarted || !mainWindow || mainWindow.isDestroyed()) {
    log('[cli] ' + detectedCli + ' exited; session ' + sessionIndex + ' stays as it is');
    return;
  }
  if (!iconLocked) { backToShell(); return; }
  shellReserved = true;
  endSessionInPlace().catch((err) => log('[cli] ending the session failed: ' + (err && err.message)))
    .finally(() => { shellReserved = false; });
}

function backToShell() {
  log('[cli] ' + detectedCli + ' is gone before it was a session; the window is a shell again');
  detectedCli = null;
  startOptions = [];
  if (promptCapture) promptCapture.dropTyped();
  applyAppIcon({ shell: true });
  try { mainWindow.setTitle(titleOfShell() || mainWindow.webContents.getTitle()); } catch {}
  syncChromeState();
  if (chromePanel) chromePanel.giveBack('ended');
  noteShellFolder();
}

// A CLI that is not installed, or was done before a reading saw it.
async function noteFailedLaunch() {
  const over = () => detectedCli && !cliSeenRunning && !iconLocked && !windowHidden && !quitting && mainWindow && !mainWindow.isDestroyed();
  if (over() && (await shellAtPrompt()) === true && over() && !cliStartPoll) backToShell();
}

// Everything a session put on this window goes back to what a new window has,
// and the picker opens: over a fresh shell in the same directory (swapShell),
// or in a new window when the code changed since this one started
// (moveToNewWindow). What the CLI printed on its way out stays there to read until
// the next session starts: on screen, or on Windows in the scrollback just above.
async function endSessionInPlace() {
  log('[cli] ' + detectedCli + ' exited; session ' + sessionIndex + ' ends and the picker opens');
  writeClosedSessionEvent(); // releases the record; nothing to write for a CLI that never got a prompt
  stopCapMachinery();
  restarting = false;
  sessionIndex = null;
  iconLocked = false;
  lockedTitle = null;
  lockedHue = null;
  sessionStartTime = null;
  firstPrompt = null;
  identityPrompts = [];
  identityComplete = false;
  sessionNamed = false;
  sessionCwd = null;
  sessionConversation = null;
  detectedCli = null;
  startOptions = [];
  closedBy = null;
  pendingResumeIntercept = false;
  cursorChatReports = 0;
  bootTitleKeys.clear();
  lastTitleEventKey = null;
  clearTimeout(conversationProbeTimer); conversationProbeTimer = null;
  clearTimeout(cursorChatTimer); cursorChatTimer = null;
  clearTimeout(codexLookupTimer); codexLookupTimer = null;
  clearInterval(cliStartPoll); cliStartPoll = null;
  if (tooltipInterval) { clearInterval(tooltipInterval); tooltipInterval = null; }
  titleActivity.reset();
  setViewerAutoOpenArmed(false);
  promptCapture = newPromptCapture();
  // The phone's tile for the ended session stops here; the next session
  // registers a run of its own.
  if (streamClient) streamClient.endRun();
  streamState = newStreamState();
  // The ended session keeps its token for its resumes; the next one started
  // here gets its own, in the environment of the fresh shell below.
  agentSessionId = crypto.randomBytes(4).toString('hex');
  updateProgressBar();
  syncChromeState();
  sendHint('session-ended');
  sendFront('session-ended');
  try { mainWindow.setThumbnailToolTip(''); } catch {}
  // The taskbar preview stops showing the ended session's activity card; the
  // next session's first render turns the card on again.
  if (dwmIconicEnabled && cachedHwnd) {
    const off = runDwmNativeCall('disableIconicMode', '', () => dwm.disableIconicMode(cachedHwnd));
    log('[thumbnail] disableIconicMode ok=' + off);
    dwmIconicEnabled = false;
    everPushed = false;
    lastPushedPayloadHash = null;
  }
  applyAppIcon();
  let cwd = null;
  try { cwd = await getPrimaryCwd(); } catch {}
  const live = () => !quitting && mainWindow && !mainWindow.isDestroyed();
  if (!live()) return;
  // The next session runs the code as it is now, as one brought back does: out
  // of date, this window opens the picker in a new one instead, and closes once
  // that is up.
  if (await outOfDate() && live()) {
    log('[cli] the code changed since this window started; the picker opens in a new window');
    if (await moveToNewWindow(cwd)) {
      // A CLI typed here during the wait keeps this window.
      if (live() && !iconLocked && !detectedCli) app.quit();
      return;
    }
    log('[cli] no new window; the picker opens here, on the older code');
  }
  if (!live() || iconLocked || detectedCli) return; // a CLI started meanwhile
  await swapShell(cwd);
  if (!live() || iconLocked || detectedCli) return;
  if (chromePanel) chromePanel.giveBack('ended'); // not before: a new window would have opened in front of Chrome
  nextSessionClearsTerminal = true;
  showSessionsPicker(cwd);
}

// Open a window in this one's place, on the picker and in `cwd`. Resolves true
// once it is up, false when its launch failed or it never said so.
const NEW_WINDOW_READY_MS = 90_000;
function moveToNewWindow(cwd) {
  return new Promise((resolve) => {
    const readyFile = path.join(app.getPath('userData'), `window-ready-${process.pid}-${Date.now()}`);
    let poll = null;
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      try { fs.unlinkSync(readyFile); } catch {}
      resolve(ok);
    };
    const deadline = Date.now() + NEW_WINDOW_READY_MS;
    poll = setInterval(() => {
      if (fs.existsSync(readyFile)) finish(true);
      else if (Date.now() > deadline) finish(false);
    }, 200);
    launchNewInstance({ cwd, readyFile, onFail: () => finish(false), why: "AgentTerm's code changed." });
  });
}

// A fresh shell for the window's next session, in the directory the old one
// was in: nothing the ended session's shell had set carries over, and the new
// shell is born with the new session token. What the CLI left stays until the
// next session starts (clearTerminalForNextSession). Resolves
// once the new shell is spawned; a shell that will not go keeps the window,
// with the token exported into it instead.
const SHELL_SWAP_WAIT_MS = 5000;
let shellSwap = null;
let nextSessionClearsTerminal = false;

function swapShell(cwd) {
  return new Promise((resolve) => {
    const shellPty = ptyProcess;
    if (!shellPty) { resolve(); return; }
    if (cwd) {
      // wsl.exe is told where to start through this variable (wslShellArgs),
      // which is also what the picker reads as the shell's start directory.
      if (process.platform === 'win32') process.env.AGENT_TERM_START_CWD = cwd;
      else if (fs.existsSync(cwd)) swappedShellCwd = cwd;
    }
    lastInputByte = ''; // nothing is typed at the new one's prompt
    const giveUp = setTimeout(() => {
      if (!shellSwap || shellSwap.pty !== shellPty) return;
      shellSwap = null;
      log('[cli] the old shell did not exit; keeping it');
      try { shellPty.write(` export AGENT_SESSION_ID=${agentSessionId}\r`); } catch {}
      startJobWatch();
      resolve();
    }, SHELL_SWAP_WAIT_MS);
    shellSwap = { pty: shellPty, cols: shellPty.cols, rows: shellPty.rows, done: () => { clearTimeout(giveUp); resolve(); } };
    // The new shell's prompt starts on a line of its own; a new ConPTY clears
    // the screen at its first paint, so what is on it moves up into the
    // scrollback first.
    sendTerminalOutput(process.platform === 'win32' ? '\r\n'.repeat(shellPty.rows || 24) : '\r\n');
    try { shellPty.kill(); } catch (err) {
      log('[cli] could not end the old shell: ' + (err && err.message));
    }
  });
}

// A shell that is ended leaves the terminal taking pastes, and the next one sets a title
// before it has its prompt: ConPTY does so by itself. noteCliPrompt would take that for a
// CLI's.
const endPasteMode = () => sendTerminalOutput('\x1b[?2004l');

function startSwappedShell() {
  const { cols, rows, done } = shellSwap;
  shellSwap = null;
  ptyProcess = null;
  endPasteMode();
  createPty(cols, rows);
  log('[cli] fresh shell for the next session (token ' + agentSessionId + ')');
  done();
}

// The first CLI launched after a session ended here starts on a clear screen:
// the ended session's output, scrollback included, is not the next one's.
function clearTerminalForNextSession() {
  if (!nextSessionClearsTerminal) return;
  nextSessionClearsTerminal = false;
  sendHint('terminal-clear');
  if (chromePanel) chromePanel.refresh();
}

// Last non-empty stdout line: the probes run in a login shell, so profile /
// MOTD noise can precede the value.
function lastLine(stdout) {
  return String(stdout || '').split('\n').map((s) => s.trim()).filter(Boolean).pop() || '';
}

// agent-lock's owner record (.git/agent-lock-owner): key=value lines. `session`
// is the holder's AGENT_SESSION_ID when a host set one (lock-mechanics.md).
function parseOwnerFile(text) {
  const o = {};
  for (const line of String(text).split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) o[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return { branch: o.branch || '', session: o.session || '', acquired: o.acquired || '', pid: o.pid || '' };
}

async function readLockOwner(folder) {
  // Resolved the way agent-lock.sh resolves it, so a linked worktree reads its
  // own record.
  const gp = await gitIn(folder, ['rev-parse', '--git-path', 'agent-lock-owner']);
  if (gp.code !== 0) return null;
  let file = lastLine(gp.stdout);
  if (!file) return null;
  if (!file.startsWith('/')) file = `${folder}/${file}`;
  const cat = await posixSh(`cat ${shellEscape(file)} 2>/dev/null`);
  return cat.code === 0 ? parseOwnerFile(cat.stdout) : null;
}

// Resolve a folder to its git repo ROOT (toplevel); null if it isn't a repo /
// can't resolve.
async function gitTopLevel(folder) {
  if (!folder) return null;
  const r = await gitIn(folder, ['rev-parse', '--show-toplevel']);
  if (r.code !== 0) return null;
  const top = lastLine(r.stdout);
  return top && top.startsWith('/') ? top : null;
}

// The git facts the icon needs. Any git error leaves the whole read unknown
// (null), so a transient mid-operation read can't flip the icon.
async function gitLockFacts(folder) {
  if (!folder) return null;
  const head = await gitIn(folder, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (head.code !== 0) return null;
  const ref = lastLine(head.stdout);
  const headBranch = ref && ref !== 'HEAD' ? ref : null; // 'HEAD' = detached
  const lock = await gitIn(folder, ['show-ref', '--verify', '--quiet', 'refs/heads/lock/agent']);
  const lockHeld = lock.code === 0;
  const owner = lockHeld ? await readLockOwner(folder) : null;
  return { headBranch, lockHeld, owner };
}

// The live window whose session token is `token`, or null. Liveness is the
// same test the picker and the window cap apply to active records.
function findHolderWindow(token) {
  if (!token) return null;
  try {
    const userDataDir = app.getPath('userData');
    const rec = sessionsLog.findActiveByToken(userDataDir, token);
    if (!rec || !sessionsLog.isSessionActive(rec, { guiSession: getOwnGuiSession() })) return null;
    return rec;
  } catch { return null; }
}

function stopLockWatch() {
  if (lockWatch && lockWatch.timer) { try { clearTimeout(lockWatch.timer); } catch {} }
  lockWatch = null;
}

function startLockWatch() {
  stopLockWatch();
  lockWatch = { repoRoot: null, timer: null };
  lockWatch.timer = setTimeout(pollLockStatus, LOCK_POLL_HELD_MS);
}

async function pollLockStatus() {
  const w = lockWatch;
  if (!w) return;
  let next = lockState;
  try {
    // Anchor to the session's repo ROOT and always probe there, so the shell
    // wandering into a subdir / a different repo / a transient cwd can't make
    // us report the wrong repo. Resolved once + cached; re-resolved if the
    // anchor stops being a repo (it moved).
    const cwd = await getPrimaryCwd();
    if (!w.repoRoot) {
      const top = await gitTopLevel(cwd);
      if (top) w.repoRoot = top;
    }
    const facts = await gitLockFacts(w.repoRoot || cwd);
    if (lockWatch !== w) return; // stopped mid-flight
    if (!facts) {
      w.repoRoot = null; // anchor lost → re-resolve next tick
      next = { state: 'none' };
    } else {
      const session = facts.lockHeld && facts.owner ? facts.owner.session : '';
      const holder = session && session !== agentSessionId ? findHolderWindow(session) : null;
      next = lockStatus.decide(facts, { token: agentSessionId, now: Date.now() }, holder, { idleMs: LOCK_IDLE_MS });
    }
  } catch { /* transient read error: keep what is shown, try again next tick */ }
  finally {
    if (lockWatch === w) {
      if (JSON.stringify(next) !== JSON.stringify(lockState)) {
        lockState = next;
        syncChromeState();
      }
      w.timer = setTimeout(pollLockStatus, lockState.state === 'none' ? LOCK_POLL_QUIET_MS : LOCK_POLL_HELD_MS);
    }
  }
}

function fmtDuration(ms) {
  if (!(ms >= 0)) return '?';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60), rs = s % 60;
  if (m < 60) return rs ? `${m}m ${rs}s` : `${m}m`;
  const h = Math.floor(m / 60), rm = m % 60;
  return rm ? `${h}h ${rm}m` : `${h}h`;
}
function fmtClock(d = new Date()) {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function agentNoticeFor(m) {
  // One envelope for everything the host tells the agent: severity word +
  // provenance, then the fact stamped with its observation time ("as of HH:MM"),
  // then the instruction, ending with an idempotence clause (a self-waking CLI
  // may have beaten us). The stamp is inline in the fact (not tucked in the
  // bracket, where it reads as chrome the agent skips) and absolute, not a
  // duration: this is a bracketed paste that waits in the agent's input until
  // its current turn ends, so it may be read minutes later, and "agent quiet"
  // can't tell true idle from a poll-loop gap. An absolute "as of" survives
  // that queueing (a relative "2m ago" would freeze and mislead); the agent
  // gauges staleness against it and re-checks live state before acting. Run
  // durations stay relative — intrinsic, they don't drift.
  const prefix = `[${m.notice ? 'Notice' : 'Warning'} from terminal host]`;
  const at = fmtClock();
  if (m.kind === 'job-report') {
    // One job per line so a batch reads as a list. The LFs ride inside the
    // paste bracket, where they are inert text in any CLI (see
    // LF_INSERTS_NEWLINE_CLIS); each msg is already one line (oneLine).
    const parts = m.items.map((it) =>
      `- ${it.msg}${it.startedMs && it.tsMs ? ` (ran ${fmtDuration(it.tsMs - it.startedMs)})` : ''}`);
    return `${prefix} Background job report (as of ${at}):\n${parts.join('\n')}\nIgnore if already handled.`;
  }
  if (m.kind === 'job-vanished') {
    const parts = m.items.map((it) =>
      `"${it.command}"${!it.startedMs ? ''
        : it.goneMs ? ` (ran ~${fmtDuration(it.goneMs - it.startedMs)})` : ' (run length unknown)'}`);
    return `${prefix} As of ${at}, a background job you started is gone without a completion report — ${parts.join(', ')}. Its result may be lost; re-establish it if still needed.`;
  }
  return `${prefix} As of ${at} — ${m.text}`;
}

// --- Background-job monitor (the job-done nudge) ---
// Contract: docs/dev/job-events.md; pure logic + tests: job-watch.js. Each poll
// reads the spool: completion events plus start records, whose liveness the
// same shell read resolves with kill -0. Notices are bracketed-paste
// submissions. A completion event is delivered once the agent has been quiet
// JOB_IDLE_MS past both the finish and its own last activity; a busy agent's
// report waits for its turn to end. A start record whose process died with
// no event follows the same discipline with the death detected at the poll;
// one with a live process drives the chrome bar's background-jobs indicator.
// While either waits, the bar's held-reports indicator says so and why, and
// lets the user send it now (sendHeldJobReportsNow).
const JOB_IDLE_MS = Number(process.env.AGENT_TERM_JOB_IDLE_MS) || 120_000;
const JOB_POLL_MS = Number(process.env.AGENT_TERM_JOB_POLL_MS) || 60_000;
// The next notice after one the user asked for, when both were waiting. Outlasts
// the first one's submit, which takes at most SUBMIT_FALLBACK_MS.
const JOB_SEND_NOW_GAP_MS = 2000;
// This window's session token (docs/dev/job-events.md; agent-lock records it as
// session= in its owner file). Fresh per process, then replaced by the stored
// one when this window resumes a recorded session, so the token means the
// session, not the process (resumeFromSession).
let agentSessionId = crypto.randomBytes(4).toString('hex');
// Spool path resolves inside the shell (WSL on Windows) — same rule the
// writing scripts use, so both sides land on the same directory.
const JOB_SPOOL = '"${TMPDIR:-/tmp}/agent-events"';
let jobWatchTimer = null;
let jobWatchPending = new Map(); // spool file → finish time fixed at first sight
let jobWatchPrevPollAt = 0;      // last COMPLETED poll (a skipped cycle must not advance it)
// Background-jobs indicator: null (nothing running) or
// { count, jobs: [{ cmd, startedMs }] }. Presence is the signal; the
// chrome bar draws it amber past one job (0 or 1 running is the expected
// shape) and serves details on hover/click.
let jobsState = null;
// Held-reports indicator: null (nothing waiting) or
// { count, reason, quietMs, items: [{ text, finishedAt, gone }] }.
let heldReportsState = null;
let jobWatchSendNow = false;  // the user asked for what is waiting; the next poll takes it
let jobWatchPolling = false;

function updateHeldReports(held) {
  const next = held
    ? { count: held.items.length, reason: held.reason, quietMs: JOB_IDLE_MS, items: held.items }
    : null;
  if (JSON.stringify(next) !== JSON.stringify(heldReportsState)) {
    heldReportsState = next;
    log('[job-watch] held: ' + (next ? `${next.count} (${next.reason})` : 0));
    syncChromeState();
  }
}

// Presence drives the chrome bar's background-jobs indicator; the per-job
// command and start time feed its tooltip and click popover. Pushed only
// on change.
function updateJobsIndicator(running) {
  const next = running && running.length
    ? {
      count: running.length,
      jobs: running.map((j) => ({
        cmd: jobWatch.oneLine(j.cmd || 'background job', 80),
        startedMs: j.startedMs || null,
      })),
    }
    : null;
  if (JSON.stringify(next) !== JSON.stringify(jobsState)) {
    jobsState = next;
    log('[job-watch] running: ' + (next ? next.count : 0));
    syncChromeState();
  }
}

// The user's "send now" on a held report. An empty prompt takes it as a
// submission, the same as when the hold ends by itself. Text there is theirs: the
// report joins it unsubmitted and the compose hold stays on, since the line is
// still unsent and a later notice's CR would send it. Each signal sees text the
// other misses: the screen sees a recalled history line, the keys see a draft
// whose caret sits on a fresh line, which reads as empty. Either one means text.
// So a prompt emptied by Esc or a line typed and deleted takes the report
// unsubmitted too, which costs an Enter, where the other guess submits a
// half-written draft.
async function sendHeldNotice(text) {
  const { holdsInput } = await readPromptTarget();
  pasteAgentPing(text, { toPrompt: holdsInput || userComposing() });
}

function sendHeldJobReportsNow() {
  jobWatchSendNow = true;
  if (jobWatchPolling) return; // that poll's finally comes back for it
  clearTimeout(jobWatchTimer);
  pollJobWatch();
}

async function pollJobWatch() {
  const timerAtEntry = jobWatchTimer;
  const force = jobWatchSendNow;
  jobWatchSendNow = false;
  jobWatchPolling = true;
  try {
    if (!ptyProcess) return;
    const now = Date.now();
    const composing = userComposing();
    const inputAtEntry = lastInputTime;
    // One shell read per poll: every spool file's content, and for start
    // records a liveness bit (kill -0 by the filename pid) resolved in the
    // same pass, so liveness and listing describe the same moment. The
    // spool is read every poll — an event ripens by age even mid-turn, and
    // its delivery then rides the CLI's own input queue.
    const spoolR = await posixSh(
      `d=${JOB_SPOOL}; if [ -d "$d" ]; then for f in "$d"/*.event "$d"/*.started; do ` +
      `[ -f "$f" ] || continue; printf '===FILE %s\\n' "$f"; cat "$f"; ` +
      `case "$f" in *.started) b=\${f##*/}; b=\${b%.started}; p=\${b##*.}; ` +
      `if kill -0 "$p" 2>/dev/null; then printf '\\nalive=1\\n'; else printf '\\nalive=0\\n'; fi;; esac; ` +
      `done; fi`);
    const spool = jobWatch.parseSpool(spoolR.stdout);
    const events = spool.events.filter((e) => e.session === agentSessionId);
    const starts = spool.starts.filter((s) => s.session === agentSessionId);
    const res = jobWatch.evaluate(
      { now, agentActiveAt: lastAgentOutputTime, composing, events, starts,
        pending: jobWatchPending, prevPollAt: jobWatchPrevPollAt, windowStartAt: ptyStartedAt,
        quietMs: JOB_IDLE_MS, force });
    // The composing check ran before the shell read above; a first
    // keystroke could have landed since. Drop the cycle wholesale rather
    // than splice a paste into a steer being typed — the spool still holds
    // the events and the next poll re-resolves. A send the user asked for
    // goes on: sendHeldNotice reads the prompt right before it writes.
    if (!force && lastInputTime !== inputAtEntry) return;
    jobWatchPending = res.pending;
    jobWatchPrevPollAt = now;
    updateJobsIndicator(res.running);
    updateHeldReports(res.held);
    // One notice per poll: a vanish waiting behind a report goes out next.
    if (force && res.pending.size) jobWatchSendNow = true;
    if (res.remove.length) {
      await posixSh(`rm -f ${res.remove.map(shellEscape).join(' ')}`);
    }
    if (res.notice) {
      // The prompt carries the minimal signal (see agentNoticeFor); full
      // detail — absolute timestamps, per-item data — lives here in the
      // host log, and the sessions-log record feeds a future past-notices
      // viewer. The transcript records the injected line in-band.
      log('[job-watch] notice: ' + res.notice.kind + (force ? ' (sent now by the user) ' : ' ')
        + JSON.stringify(res.notice.items));
      const text = agentNoticeFor(res.notice);
      if (force) await sendHeldNotice(text);
      else writeAsBracketedPasteSubmission(text);
      if (sessionIndex !== null) {
        sessionsLog.appendEvent(app.getPath('userData'),
          { e: 'host-notice', id: sessionIndex, kind: res.notice.kind, text, items: res.notice.items });
      }
    }
  } catch { /* transient read error: try again next tick */ }
  finally {
    jobWatchPolling = false;
    if (jobWatchTimer === timerAtEntry) {
      jobWatchTimer = setTimeout(pollJobWatch, jobWatchSendNow ? JOB_SEND_NOW_GAP_MS : JOB_POLL_MS);
    }
  }
}

ipcMain.on('job-reports-send-now', (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  sendHeldJobReportsNow();
});

function startJobWatch() {
  if (jobWatchTimer) clearTimeout(jobWatchTimer);
  jobWatchPending = new Map();
  jobWatchPrevPollAt = 0;
  jobWatchSendNow = false;
  updateJobsIndicator(null);
  updateHeldReports(null);
  log(`[job-watch] armed (session ${agentSessionId}, poll ${JOB_POLL_MS}ms)`);
  // GC spool files no session ever claimed (their window is gone for good).
  posixSh(`find ${JOB_SPOOL} \\( -name '*.event' -o -name '*.started' \\) -mtime +7 -delete 2>/dev/null || true`);
  // First poll comes quickly so a resumed session's still-running jobs show
  // in the indicator without waiting a full interval; delivery timing is
  // unaffected (events ripen by age, not by poll cadence).
  jobWatchTimer = setTimeout(pollJobWatch, Math.min(JOB_POLL_MS, 5000));
}

// review:// capture → record the reviewed repo's branch for the picker's deep
// search (history only; the warnings come from the primary-folder poll above).
ipcMain.handle('capture-review-branch', async (event, reviewUrl) => {
  try {
    const pkg = decodeURIComponent(String(reviewUrl || '').replace(/^review:\/\//i, '')).trim();
    if (!pkg) return { ok: false };
    const repo = reviewRepoOf(pkg);
    const branch = await gitCurrentBranch(repo);
    if (!branch) return { ok: false };
    sessionsLog.appendEvent(app.getPath('userData'), { e: 'branches', id: sessionIndex, repo, branch });
    return { ok: true, repo, branch };
  } catch (e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('resolve-file-url', async (event, filePath, context) => {
  try {
    const resolved = await resolveClickedPath(filePath, { folders: clickContextFolders(context) });
    if (!resolved) return { success: false, error: 'File not found' };
    // The web viewer has no chooser; an ambiguous search takes the first hit,
    // which is what the old first-match find did.
    const abs = resolved.path || resolved.choices[0];
    if (process.platform === 'win32') {
      const enc = abs.split('/').map((s) => encodeURIComponent(s)).join('/');
      return { success: true, url: fileUrl(await getFileUrlRoot(), enc) };
    }
    return { success: true, url: require('url').pathToFileURL(abs).href };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// Read a review page's comment store (review/<slug>-comments.json). Takes a
// file:// URL (derived by the viewer from the page URL); a missing file means
// "no comments yet" (not an error). Only ever reads a *-comments.json path.
// Send waves per comments store — session memory only, like the diff-pulse
// baseline (reviewDiffKeys) and the md viewer's unsent queue: "this terminal's
// agent has been pinged" is a fact about the live session and dies with it, so
// a restart correctly re-offers Send to the new agent. Host UI state, not
// contract — the store file stays pure conversation (protocol.md is untouched).
//
// The boundary is ORDINAL, not temporal. Every question the overlay asks is
// "how many sends ago", and a wall clock answers a different question: the user
// goes for coffee mid-review and comes back, and elapsed time has moved while
// the work has not. A count of sends is the review's own clock — it ticks when
// work is handed over and stands still otherwise, which is exactly the axis the
// card ladder is drawn on. It also sidesteps clock hazards for free: NTP steps,
// and the agent process stamping its own messages from a different clock (a
// different OS instance under WSL).
//
// Two different facts live here, and only one of them is session-scoped:
//
//   "these words left the user's hands" — a fact about the CONVERSATION, and
//     durable. It goes in the store: a send stamps every user message it hands
//     over with `turn`, the md store's field and semantics (turn ticks once per
//     user send). An un-stamped user message has never been sent, and that
//     stays true across a restart. This is what Discard hangs off — deleting a
//     thread the agent already received would take back words it has.
//
//   "THIS session's agent has been pinged" — a fact about a PROCESS, and it
//     dies with it. A ping is a paste into a running CLI; relaunch and the new
//     agent has never seen any of it, so every unanswered thread should offer
//     Send again. That is sessionFirstTurn: the store turn of this session's
//     first send (0 = none yet). A message stamped below it went to an agent
//     that no longer exists.
//
// Collapsing the two into one session-only counter was wrong in the direction
// that loses work: after a relaunch the store could not tell "never sent" from
// "sent last session", so Discard reappeared on threads the agent already had.
// The md viewer never had that bug because sending is what puts a comment in
// its store at all — presence IS the durable record. This store commits on
// click-away, so it needs the stamp to say the same thing.
//
// answeredAtSend (ids already answered at the latest send) stays session memory:
// it tracks what the USER has read, not what the agent received. So does
// sessionStart, when this session first read the review: an answer written
// after it arrived while the user was there to read it.
const reviewSends = new Map();
const reviewFirstReads = new Map();
function reviewSendState(p) {
  const s = reviewSends.get(p);
  if (!reviewFirstReads.has(p)) reviewFirstReads.set(p, Date.now());
  return {
    sessionFirstTurn: (s && s.firstTurn) || 0,
    answeredAtSend: (s && s.answeredAtSend) || [],
    sessionStart: reviewFirstReads.get(p),
  };
}

ipcMain.handle('read-review-comments', async (event, fileUrl) => {
  try {
    const { fileURLToPath } = require('url');
    let p;
    try { p = fileURLToPath(fileUrl); } catch { p = String(fileUrl || ''); }
    if (!/-comments\.json$/i.test(p)) return { success: false, error: 'not a comments store' };
    const stamps = reviewSendState(p);
    // Merged view: store + agent journal. The overlay renders exactly this.
    const { merged } = await mergedCommentStore(p);
    // The numbers its threads are referred to by are recorded at this review.
    keepThreadRefs(mdThreadRefDir(), reviewRefDoc(agentPathFromCommentsUrl(fileUrl).replace(/-comments\.json$/i, '.md')),
      merged && merged.threads);
    return { success: true, path: p, data: merged, ...stamps };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// --- Self-review comment store: writes (Track B phase 3) ---
// Main is the SOLE writer of <slug>-comments.json. The in-page overlay (the
// webview preload) sends deltas — add-thread / add-message / set-status — and
// main does an id-keyed read-modify-write so the JSON snapshot stays the single
// source of truth. A per-path promise chain serializes concurrent writes so two
// rapid deltas can't clobber each other.
const commentsLocks = new Map();
function withCommentsLock(p, fn) {
  const prev = commentsLocks.get(p) || Promise.resolve();
  const run = prev.then(() => fn(), () => fn());
  commentsLocks.set(p, run.then(() => {}, () => {}));
  return run;
}

// file:// URL -> on-disk path for IO (Windows' own on Windows, UNC or a drive's, which
// Node fs reads/writes fine; POSIX path on mac/linux).
function commentsPathFromUrl(fileUrl) {
  const { fileURLToPath } = require('url');
  let p;
  try { p = fileURLToPath(fileUrl); } catch { p = String(fileUrl || ''); }
  return p;
}

// file:// URL -> the path the *agent* (running inside the WSL shell) should read:
// the WSL POSIX path, not the Windows UNC form.
function agentPathFromCommentsUrl(fileUrl) {
  return posixFromFileUrl(fileUrl) || commentsPathFromUrl(fileUrl);
}

async function loadCommentStore(p) {
  let raw;
  try { raw = await fs.promises.readFile(p, 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return { version: 1, threads: [] }; throw e; }
  const store = JSON.parse(raw);
  if (!store || typeof store !== 'object') return { version: 1, threads: [] };
  if (!Array.isArray(store.threads)) store.threads = [];
  return store;
}

async function saveCommentStore(p, store) {
  // The markdown store lives in a .agent-threads folder beside the document, so
  // the first comment on a document creates it. path.dirname is the host's, and
  // p is already a host path — the WSL UNC form on Windows, where creating the
  // folder crosses the same boundary the write itself does. Review stores land
  // in a folder produce-review already made, so this is a no-op there.
  await fs.promises.mkdir(path.dirname(p), { recursive: true });
  await writeFileAtomic(p, JSON.stringify(store, null, 2) + '\n', 'utf8');
}

// The agent's replies/dispositions live in the append-only journal beside the
// store (agent-journal.js; contract.md Message rules). Nothing folds them into
// the store — every read path merges at read time, so the store file stays
// wholly main's and the journal wholly the agent's.
async function readJournalEvents(p) {
  const jp = journalPathForStore(p);
  if (!jp) return [];
  try { return parseJournal(await fs.promises.readFile(jp, 'utf8')); }
  catch { return []; } // missing journal = agent has said nothing yet
}

// store file + journal → the merged view every renderer gets. `store` and
// `events` ride along for write paths that need the raw parts.
async function mergedCommentStore(p) {
  const store = await loadCommentStore(p);
  const events = await readJournalEvents(p);
  return { store, events, merged: mergeStoreWithJournal(store, events) };
}

// Guard: only ever touch a *-comments.json path (mirrors the read handler).
function validCommentsPath(p) { return /-comments\.json$/i.test(p); }

// A thread is still the user's to retract or rewrite only while it is wholly
// un-sent and the agent has never spoken (thread-drafts.js threadRetractError,
// shared with a document's drafts). This is the overlay's threadWhollyUnsent
// enforced server-side, so a stale guest render can't delete words the agent
// has.

ipcMain.handle('rv-add-thread', async (event, { commentsUrl, anchor, body, note, unseen } = {}) => {
  const p = commentsPathFromUrl(commentsUrl);
  if (!validCommentsPath(p)) return { success: false, error: 'not a comments store' };
  const text = String(body == null ? '' : body).trim();
  if (!text) return { success: false, error: 'Empty comment' };
  const a = anchor || {};
  return withCommentsLock(p, async () => {
    try {
      const store = await loadCommentStore(p);
      const thread = addDraftThread(store, {
        anchor: {
          path: a.path || '',
          side: a.side || '',
          line: a.line != null ? String(a.line) : '',
          snippet: a.snippet || '',
          // Enclosing unit for an ambiguous (short/repeated) quote — disambiguates
          // re-anchoring; empty when the snippet stands alone.
          context: a.context || '',
          // The selection covered a whole block (double-click) → the placed
          // highlight should cover the block, not just the capped snippet.
          wholeBlock: !!a.wholeBlock,
          // For prose/region anchors: the agent's nearest authored heading, so a
          // ping can locate the spot in the agent's own words (not the host's
          // render-internal "(note N)" label, which the agent never wrote).
          heading: a.heading || '',
        },
        // A commit-message edit thread's optional note rides as a second
        // user message, so the [Edit] envelope stays pure diff.
        body: text,
        note,
        unseen,
      });
      await saveCommentStore(p, store);
      return { success: true, data: mergeStoreWithJournal(store, await readJournalEvents(p)), threadId: thread.id };
    } catch (e) { return { success: false, error: e.message }; }
  });
});

// Revision of a pending comment or commit-message edit while the thread is
// still wholly the user's. Plain comments replace their accumulated draft with
// one message; edits use the envelope + optional note shape. The same guard as
// discard below keeps already-sent conversation immutable. A fresh ts keeps the
// revision ahead of the sent boundary (needs-send).
ipcMain.handle('rv-update-thread', async (event, { commentsUrl, threadId, body, note, unseen } = {}) => {
  const p = commentsPathFromUrl(commentsUrl);
  if (!validCommentsPath(p)) return { success: false, error: 'not a comments store' };
  const text = String(body == null ? '' : body).trim();
  if (!text) return { success: false, error: 'Empty comment' };
  return withCommentsLock(p, async () => {
    try {
      const store = await loadCommentStore(p);
      const events = await readJournalEvents(p);
      const t = store.threads.find((x) => x.id === threadId);
      if (!t) return { success: false, error: 'thread not found' };
      const sealed = threadRetractError(t, events);
      if (sealed) return { success: false, error: sealed };
      if (reviseDraftThread(store, t, { body: text, note, unseen })) await saveCommentStore(p, store);
      return { success: true, data: mergeStoreWithJournal(store, events) };
    } catch (e) { return { success: false, error: e.message }; }
  });
});

// Undo for a comment or an edit not sent yet: its thread goes while it is
// still wholly the user's. Of a thread the agent has, only the words no send
// has covered go; the rest is a conversation, and undo is a follow-up.
ipcMain.handle('rv-discard-thread', async (event, { commentsUrl, threadId } = {}) => {
  const p = commentsPathFromUrl(commentsUrl);
  if (!validCommentsPath(p)) return { success: false, error: 'not a comments store' };
  return withCommentsLock(p, async () => {
    try {
      const store = await loadCommentStore(p);
      const events = await readJournalEvents(p);
      const t = store.threads.find((x) => x.id === threadId);
      if (!t) return { success: false, error: 'thread not found' };
      const refused = discardUnsent(store, t, events);
      if (refused) return { success: false, error: refused };
      await saveCommentStore(p, store);
      return { success: true, data: mergeStoreWithJournal(store, events) };
    } catch (e) { return { success: false, error: e.message }; }
  });
});

// The same for every thread of the review at once (the bar's Discard).
ipcMain.handle('rv-discard-unsent', async (event, { commentsUrl } = {}) => {
  const p = commentsPathFromUrl(commentsUrl);
  if (!validCommentsPath(p)) return { success: false, error: 'not a comments store' };
  return withCommentsLock(p, async () => {
    try {
      const store = await loadCommentStore(p);
      const events = await readJournalEvents(p);
      const dropped = [...store.threads].filter((t) => discardUnsent(store, t, events) === null);
      if (dropped.length) await saveCommentStore(p, store);
      return { success: true, data: mergeStoreWithJournal(store, events) };
    } catch (e) { return { success: false, error: e.message }; }
  });
});

ipcMain.handle('rv-add-message', async (event, { commentsUrl, threadId, body, unseen } = {}) => {
  const p = commentsPathFromUrl(commentsUrl);
  if (!validCommentsPath(p)) return { success: false, error: 'not a comments store' };
  const text = String(body == null ? '' : body).trim();
  if (!text) return { success: false, error: 'Empty comment' };
  return withCommentsLock(p, async () => {
    try {
      const store = await loadCommentStore(p);
      const t = store.threads.find((x) => x.id === threadId);
      if (!t) return { success: false, error: 'thread not found' };
      if (!Array.isArray(t.messages)) t.messages = [];
      // The reopen is derived, never written: this follow-up postdates any
      // journal `resolved`, so the merge's recency rule reopens the thread.
      t.messages.push({ author: 'user', body: text, ts: Date.now(), ...unseenRepliesField(unseen, store) });
      await saveCommentStore(p, store);
      return { success: true, data: mergeStoreWithJournal(store, await readJournalEvents(p)) };
    } catch (e) { return { success: false, error: e.message }; }
  });
});

// Take back a decision confirm (decision-confirm.js) no send has covered.
// Only that message goes: a confirm that joined a conversation on the heading
// leaves the conversation as it was, and a thread that held nothing else goes
// with it. An unstamped user message is one the agent was never asked about.
ipcMain.handle('rv-retract-confirm', async (event, { commentsUrl, threadId } = {}) => {
  const p = commentsPathFromUrl(commentsUrl);
  if (!validCommentsPath(p)) return { success: false, error: 'not a comments store' };
  return withCommentsLock(p, async () => {
    try {
      const store = await loadCommentStore(p);
      const i = store.threads.findIndex((x) => x.id === threadId);
      if (i === -1) return { success: false, error: 'thread not found' };
      const msgs = store.threads[i].messages || [];
      const j = msgs.findLastIndex(isConfirmMessage);
      if (j === -1) return { success: false, error: 'no confirm to take back' };
      if (Number.isFinite(msgs[j].turn)) return { success: false, error: 'already sent to the agent — reply instead' };
      msgs.splice(j, 1);
      if (!msgs.length) store.threads.splice(i, 1);
      await saveCommentStore(p, store);
      return { success: true, data: mergeStoreWithJournal(store, await readJournalEvents(p)) };
    } catch (e) { return { success: false, error: e.message }; }
  });
});

// No rv-set-status: the agent owns `status` (contract.md) and writes it in the
// store directly. Leaving a host channel for it would let the viewer overrule
// the one judgement only the agent can make.

// Ping the running agent to read+address the comments. Reuses the inline-comment
// submission path (bracketed paste into the active CLI). The path handed to the
// agent is the WSL POSIX path it can actually open.
// Describe WHERE a comment is anchored, in the AGENT's own terms. Code diffs are
// a real file + new-side line. Prose/region anchors must never echo the host's
// render-internal "(note N)" label — the agent authors only markdown and never
// runs the renderer — so we locate by the heading it wrote. The quoted text is
// added separately by the caller so the message can be multi-line like md/terminal.
// The review's banners carry a "Notify agent" button. Clicking it forwards a
// fixed prompt to the agent — chosen by `kind` (the page sends only the kind,
// never free text, so a page can't inject an arbitrary prompt).
const REVIEW_REGEN_PROMPTS = {
  refresh: 'This review is out of date — commit any uncommitted changes, then update the review package to the latest commit.',
  diverged: "HEAD has diverged from this review's range (likely a different branch). Confirm the intended branch, then update the review package to the latest commit — or switch back.",
  scope: "This review's scope is unusable — a base: scope (base → working tree) or a missing range. Set a committed `range: A..B` (pinned refs, not HEAD) in the package; the review updates once it's valid.",
};
// The `errors` prompt is a pointer, like every other host → agent message: the
// renderer writes the directives that failed as written beside the page as
// <stem>-errors.json, and the package is the one this host is syncing. The list
// itself never rides in the prompt (it changes with every re-render, and the agent
// never runs the renderer, so the file is the only place it can read it). This is
// not the coverage nudge that was dropped — a changed line no directive shows is
// an error only as the rest of a statement a range cut.
function reviewRegenPrompt(kind) {
  if (kind !== 'errors') return REVIEW_REGEN_PROMPTS[kind] || REVIEW_REGEN_PROMPTS.refresh;
  const pkg = reviewSync && reviewSync.pkg;
  const subject = pkg ? `Review package ${pkg}` : "This review's package";
  const list = pkg ? pkg.replace(/\.md$/i, '-errors.json') : 'its -errors.json sibling';
  return `${subject} has directive errors (a :::diff/:::code line that fails to parse, a bad line range, a range that stops partway through a statement, or an embed with nothing to show). `
    + `Read the list in ${list}, fix each one in the package, and save; the open review re-renders on its own.`;
}
ipcMain.handle('rv-regenerate', async (event, { kind } = {}) => {
  const ok = pasteAgentPing(reviewRegenPrompt(kind));
  return ok ? { success: true } : { success: false, error: 'No active terminal process' };
});

// Clipboard text for the review guest's Cmd/Ctrl+V type-to-comment: the
// sandboxed <webview> preload has no clipboard module of its own.
ipcMain.handle('rv-clipboard-text', () => clipboard.readText());

// lead: what goes to the agent in the same message, before the pointer: the
// comments on the terminal, which every Send takes along, as a document's does
// (pasteMdPointer). inPanel, ofPanel: pasteAgentPing.
ipcMain.handle('rv-send-to-agent', async (event, { commentsUrl, toPrompt = false, lead = '', inPanel = false, ofPanel = false } = {}) => {
  const p = commentsPathFromUrl(commentsUrl);
  if (!validCommentsPath(p)) return { success: false, error: 'not a comments store' };
  const refused = await whyNotSent(lead);
  if (refused) return { success: false, error: refused };
  const agentPath = agentPathFromCommentsUrl(commentsUrl);
  // Lead with "My comment(s) on review://<package>" to match the md ("My comments
  // on markdown document:") and terminal ("My comment on terminal output:") leads.
  const pkg = agentPath.replace(/-comments\.json$/i, '.md');
  // Pointer only — the comments store is the single source of truth, and the
  // agent must open it anyway to reply, so the prompt never repeats its content
  // (the just-composed thread isn't special, merely last). No count either:
  // the store keeps changing between this paste and the agent's read (an
  // earlier send may get resolved first), so a number is stale on arrival and
  // sends the agent hunting for threads that no longer exist. "The sent
  // threads" stays true for whatever the store holds at read time. The header
  // still pluralizes by the count at paste time (its convention carries no
  // number, so it can't mislead the same way).
  let n = 0;
  let words = '';
  let passage = '';
  try {
    const { merged } = await mergedCommentStore(p);
    const sent = merged.threads.filter((t) => !t.status);
    n = sent.length;
    words = threadSendWords(merged.threads);
    passage = threadSendPassage(merged.threads);
  } catch { n = 0; }
  // Prompts point, they don't teach: the journal schema, the store's
  // read-only rule, and commit-before-resolve all live in the runbook the
  // pointer names (produce-review.md's Round-trip section), so the review
  // send is the same short sentence as the md send. Resolution failure asks
  // the user, exactly like the md preflight — nothing is written before a
  // Cancel.
  const runbook = await resolveReviewRunbook(agentPath);
  if (!runbook && inPanel) comeFromChrome();
  if (!runbook && !(await askSendWithoutRunbook(event.sender,
    `${runbookMissingError(REVIEW_THREADS_RUNBOOK, 'store')}\n\nSend anyway? The agent `
      + 'handles your comments from the store, without the shared contract.'))) {
    return { canceled: true };
  }
  const addressLine = threadsAddressLine(agentPath, runbook);
  const pointer = [commentHeader(`review://${pkg}`, n || 1), addressLine].join('\n');
  const before = normalizeInlineCommentSubmission(lead);
  const ok = pasteAgentPing(before ? `${before}\n\n${pointer}` : pointer, {
    toPrompt, inPanel, ofPanel, words: words || terminalCommentWords(before), passage,
  });
  if (!ok) return { success: false, error: 'No active terminal process' };
  // Record the send IN the store, after the ping actually went out: tick the
  // turn and stamp every user message this hands over. A failed stamp only
  // costs a re-send, where stamping first and failing to paste would leave
  // threads claiming they were sent.
  let turn = 0;
  let answeredAtSend = [];
  await withCommentsLock(p, async () => {
    try {
      const s = await loadCommentStore(p);
      const events = await readJournalEvents(p);
      const stamped = stampSend(s, null, events);
      turn = stamped.turn;
      const { handed } = stamped;
      // Each thread this send hands over has a number the agent refers to
      // it by in the terminal (thread-ref-index.js), as a document's has.
      numberThreads(mdThreadRefDir(), reviewRefDoc(pkg), handed);
      // "Already answered at this send" reads the MERGED state, the replies
      // being the journal's, with this send's words in: a thread it hands
      // a follow-up over is the agent's again.
      const merged = mergeStoreWithJournal(s, events);
      answeredAtSend = merged.threads.filter(threadIsAnswered).map((t) => t.id);
      await saveCommentStore(p, s);
    } catch { /* the ping is out; an unstamped send just offers Send again */ }
  });
  const was = reviewSends.get(p);
  reviewSends.set(p, { firstTurn: (was && was.firstTurn) || turn, answeredAtSend });
  return { success: true, ...reviewSendState(p) };
});

// --- Markdown document threads (md viewer → sidecar store; the agent-facing
// contract is ~/agent-threads/contract.md + md/user-intent.md) ---

// Absolute POSIX path → a path Node fs can open: unchanged on mac/linux, the
// Windows' own on Windows (wsl-unc.js).
async function fsPathFromPosix(posixPath) {
  const root = await getFileUrlRoot();
  if (!root.startsWith('file://wsl.localhost/')) return posixPath;
  return windowsFromPosix(posixPath, root.slice('file://wsl.localhost/'.length));
}

// The git work tree a folder sits in, or null. A folder inside .git (review
// stores, conversation docs) belongs to the repo that holds that .git, which
// git itself will not report from in there.
async function repoRootOf(dir) {
  const inGit = `${dir}/`.indexOf('/.git/');
  if (inGit >= 0) return dir.slice(0, inGit) || '/';
  return gitTopLevel(dir);
}

// Agent-related runbook repos can be vendored inside the session's repo, sit
// beside it, or live anywhere up the tree. Anchor on where the session actually
// is — the pty's current cwd AND its stable starting cwd (where AgentTerm
// launched) — resolving each to its git repo root, or to the directory itself
// when it isn't a repo. repoRunbookRoots then walks each anchor's full ancestor
// chain. This resolves the session's own repo, not AgentTerm's app location
// (they coincide only when using AgentTerm to develop itself).
//
// `repoRoots` are those anchors plus the repo the reference file sits in:
// where the reference's own ancestor chain reaches one, the ladder checks its
// ai/ folder before climbing past it. Failure only drops these; document/HOME
// resolution remains.
async function runbookAnchors(referenceFile) {
  try {
    // repoRunbookRoots needs absolute POSIX paths. getPrimaryCwd is POSIX on both
    // platforms (the WSL cwd on Windows); ptyStartingCwd is a Win32 path on
    // Windows, so the filter drops it there — the current cwd still anchors.
    const cwds = [await getPrimaryCwd(), ptyStartingCwd()]
      .filter((c) => typeof c === 'string' && c.startsWith('/'));
    const referenceDir = path.posix.dirname(referenceFile);
    // The voice surface's reference sits in the cwd, so one probe serves both.
    const dirs = [...new Set([...cwds, referenceDir])];
    const tops = new Map(await Promise.all(dirs.map(async (d) => [d, await repoRootOf(d)])));
    const bases = [...new Set(cwds.map((c) => tops.get(c) || c))];
    const fallbackRoots = [...new Set(bases.flatMap((base) => repoRunbookRoots(base)))];
    const repoRoots = [...new Set([...bases, tops.get(referenceDir)].filter(Boolean))];
    return { repoRoots, fallbackRoots };
  } catch {
    return { repoRoots: [], fallbackRoots: [] };
  }
}

// One resolver for every host-located runbook: the governed file's direct
// ancestor chain is closest-first, a repo's ai/ right after the repo root,
// followed by ordered fallbacks walking the session repo's own ancestor chain
// (vendored in, beside, up the tree) and then under HOME. One shell pass
// returns the first existing candidate.
async function resolveRunbook(referenceFile, relativeRunbookPath) {
  const [homeProbe, anchors] = await Promise.all([
    posixSh('printf %s "$HOME"'),
    runbookAnchors(referenceFile),
  ]);
  const home = homeProbe.stdout.trim();
  const candidates = orderedRunbookCandidates({
    referenceFile,
    relativeRunbookPath,
    repoRoots: anchors.repoRoots,
    fallbackRoots: [...anchors.fallbackRoots, home].filter(Boolean),
  });
  const probe = await posixSh(
    `for p in ${candidates.map(shellEscape).join(' ')}; do if [ -f "$p" ]; then printf %s "$p"; exit 0; fi; done; exit 1`,
  );
  if (probe.code !== 0) return null;
  return probe.stdout.trim();
}

const MD_THREADS_RUNBOOK = 'agent-threads/md/user-intent.md';
const REVIEW_THREADS_RUNBOOK = 'agent-threads/code/produce-review.md';

// Returns the resolved path, or null. The pointer names the winner so the
// agent reads the copy that governs this document.
function resolveMdRunbook(doc) {
  return resolveRunbook(doc, MD_THREADS_RUNBOOK);
}

// Same ladder for the review surface, anchored on the store (its ancestor
// chain climbs through .git/review/… to the repo and beyond).
function resolveReviewRunbook(storePath) {
  return resolveRunbook(storePath, REVIEW_THREADS_RUNBOOK);
}

// The third surface, and the only one with no document to anchor on: a
// transcript is not about a file. The session's cwd stands in, so the ladder
// still walks the repo and its parents before $HOME. The anchor is a name
// inside the cwd because the ladder walks a reference file's ancestors.
async function resolveVoiceRunbook() {
  const cwd = await getPrimaryCwd();
  if (typeof cwd !== 'string' || !cwd.startsWith('/')) return null;
  return resolveRunbook(path.posix.join(cwd, 'voice-input'), VOICE_RUNBOOK);
}

// The other two surfaces name the governing copy in the prompt they inject;
// this one did not, and it is the one that arrives while the user is away.
// The `@` form it sent imitates what a CLI's completion popup produces, but
// nothing is behind an injected `@`, so it resolved for nobody: the agent was
// left to search, unbounded, with no one watching, and a search that comes up
// empty is silent, after which it reads raw speech-to-text as if it were
// typed — the single failure the guide exists to prevent.
//
// Looked up for each transcript, like the other two surfaces at each send.
// The shell's directory is the CLI's only once a CLI runs: a picker pick or a
// cd moves it after the window opens, so a lookup made any earlier anchors on
// the wrong repo (and on Windows, before the shell exists, finds nothing). A
// clone made after reading the warning takes effect on the next utterance.
//
// The warned state lives only in this instance, so a resumed session warns
// again — the host cannot know what a previous agent was told.
let voiceGuideWarned = false;

// An upper bound for a stuck WSL helper, not an estimate of the lookup: past
// it the transcript goes out with the missing-guide notice rather than
// holding every phone input queued behind it.
const VOICE_GUIDE_LOOKUP_CAP_MS = 10_000;

async function voicePromptLead() {
  let resolved = null;
  try {
    resolved = await Promise.race([
      resolveVoiceRunbook(),
      new Promise((resolve) => setTimeout(resolve, VOICE_GUIDE_LOOKUP_CAP_MS, null)),
    ]);
  } catch (err) {
    log('[stream] voice guide resolution failed: ' + (err && err.message));
  }
  log(resolved
    ? '[stream] voice guide resolved: ' + resolved
    : '[stream] voice guide not found; warning with the bare reference');
  const { prefix, warned } = voicePromptPrefix({
    resolvedPath: resolved,
    warned: voiceGuideWarned,
    root: await checkoutInShell().catch(() => checkoutRoot),
  });
  voiceGuideWarned = warned;
  return prefix;
}

function runbookMissingError(relPath, governed) {
  return `agent-threads is not installed: no ${relPath} found from the `
    + `session repo root up the tree, above the ${governed}, or under HOME`;
}

// The runbook was not found anywhere on the ladder: ask whether to send
// anyway. The review send only — a review's package came from the verb doc
// in agent-threads, so a missing clone there is a moved one, and the
// question is send or not. The md surface makes its choice in the card
// (askRunbookDecision in markdown-viewer.js). Runs ahead of any write, so
// Cancel leaves nothing changed.
async function askSendWithoutRunbook(sender, detail) {
  const win = BrowserWindow.fromWebContents(sender) || BrowserWindow.getFocusedWindow();
  const opts = {
    type: 'warning',
    buttons: ['Send anyway', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: 'agent-threads runbook not found',
    detail,
  };
  const { response } = win
    ? await dialog.showMessageBox(win, opts)
    : await dialog.showMessageBox(opts);
  return response === 0;
}

// Called before the send writes anything, and again while a card waits for a
// clone. Resolves the runbook from the session repo up the tree, above the
// document, and under HOME; `runbook: null` means not found, and the card
// makes the choice from there (askRunbookDecision in markdown-viewer.js), so
// nothing is written before the user has decided.
// A miss carries the clone prompt the card's button shows and sends.
ipcMain.handle('md-runbook-preflight', async (_event, { docPath } = {}) => {
  const doc = String(docPath || '');
  if (!doc.startsWith('/') || !isMarkdownFilePath(doc)) return { canceled: true };
  const runbook = await resolveMdRunbook(doc);
  return runbook ? { runbook } : { runbook: null, clonePrompt: await clonePromptHere() };
});

// The clone asked for is at the stable pointer this checkout follows, since
// agent-threads changes in step with AgentTerm; on main it is the plain clone.
async function clonePromptHere() {
  return agentThreadsClonePrompt(await checkoutInShell(), checkoutPointer(checkoutRoot));
}

// The card's clone choice: the setup guide's own step, pasted into the agent's
// composer and submitted. The click was the user's acknowledgement, and a
// Send already pastes and submits, so a second Enter would confirm the same
// thing twice.
ipcMain.handle('md-runbook-clone', async () => (
  pasteAgentPing(await clonePromptHere())
    ? { ok: true }
    : { ok: false, error: 'No active terminal process' }
));

// The three-fact pointer: doc path, store path, resolved runbook. Content
// never rides along — the store is the single source of truth. No open count
// either: the store keeps changing between paste and the agent's read, so a
// number is stale on arrival; "the sent threads" stays true for whatever the
// store holds when the agent looks. The lead line is picked from a fixed enum
// (the renderer never injects free text into the prompt).
const MD_POINTER_LEADS = {
  comments: 'My comments on markdown document:',
  edits: 'My edits on markdown document:',
  mixed: 'My edits and comments on markdown document:',
};

// One sentence for both surfaces: the md pointer and the review send close
// with the same line, store path + governing runbook.
function threadsAddressLine(storePosix, runbook) {
  return runbook
    ? `Read the sent threads in ${storePosix} and address them per ${runbook}.`
    // Explicit-ack send without the runbook (not found): no contract reference,
    // the agent addresses the threads on its own reading.
    : `Read the sent threads in ${storePosix} and address them.`;
}

function buildMdPointerText(doc, storePosix, runbook, batchKind) {
  return [
    MD_POINTER_LEADS[batchKind] || MD_POINTER_LEADS.comments,
    doc,
    '',
    threadsAddressLine(storePosix, runbook),
  ].join('\n');
}

// lead: what goes to the agent in the same message, before the pointer: the
// comments on the terminal, which every Send takes along (renderer.js,
// submitMarkdownThreadsWithTerminal). inPanel, ofPanel: pasteAgentPing.
// threads: the ones the send hands over, whose words the prompt capture takes.
function pasteMdPointer(doc, storePosix, runbook, batchKind, { toPrompt = false, lead = '', inPanel = false, ofPanel = false, threads = [] } = {}) {
  const pointer = buildMdPointerText(doc, storePosix, runbook, batchKind);
  const before = normalizeInlineCommentSubmission(lead);
  return pasteAgentPing(before ? `${before}\n\n${pointer}` : pointer, {
    toPrompt, inPanel, ofPanel, words: threadSendWords(threads) || terminalCommentWords(before), passage: threadSendPassage(threads),
  });
}

// A document's anchor, as its viewer gives it (contract.md prose anchor):
// image comments anchor by the image's authored src (snippet holds its alt),
// a quote from inside one table cell names its column by the header, since a
// row can hold the same text twice, and a block that reads like others says
// which of them it is, counted from one at the top (markdown-viewer.js
// withOccurrence).
function mdThreadAnchor(a = {}) {
  return {
    snippet: a.snippet || '',
    context: a.context || '',
    wholeBlock: !!a.wholeBlock,
    heading: a.heading || '',
    ...(a.src ? { src: String(a.src) } : {}),
    ...(a.column ? { column: String(a.column) } : {}),
    ...(Number.isInteger(a.occurrence) && a.occurrence > 0 ? { occurrence: a.occurrence } : {}),
  };
}

function mdDocOrError(docPath) {
  const doc = String(docPath || '');
  return doc.startsWith('/') && isMarkdownFilePath(doc) ? doc : null;
}

// A document's drafts as its viewer holds them, written whenever they change
// (thread-drafts.js applyDrafts): what was typed and clicked away from, so it
// is there again however the document is left (another view, ✕, a closed
// window).
function applyMdDrafts(store, events, changes) {
  return applyDrafts(store, events, changes, { anchor: mdThreadAnchor, fields: { title: '' } });
}

ipcMain.handle('md-sync-drafts', async (event, { docPath, drafts, replies, drop, dropReplies } = {}) => {
  const doc = mdDocOrError(docPath);
  if (!doc) return { success: false, error: 'Not a markdown document path' };
  const p = await fsPathFromPosix(mdStorePosixPath(doc));
  return withCommentsLock(p, async () => {
    try {
      const store = await loadCommentStore(p);
      const events = await readJournalEvents(p);
      const { ids, changed } = applyMdDrafts(store, events, { drafts, replies, drop, dropReplies });
      if (changed) await saveCommentStore(p, store);
      return { success: true, ids, data: mergeStoreWithJournal(store, events) };
    } catch (e) { return { success: false, error: e.message }; }
  });
});

// One user send-batch of md comments, every Send being a Send all: the
// drafts it hands over take their final words (each comment, edit and reply
// as the page reads now), then the pointer goes to the agent, and only then
// is the send recorded, as a review's is: the turn ticks, every message the
// batch hands over is stamped with it, and each thread gets its number. A
// pointer that fails to go leaves the drafts unsent, never claiming a send.
ipcMain.handle('md-add-threads', async (event, { docPath, threads, followUps, batchKind, allowMissingRunbook, toPrompt = false, lead = '', inPanel = false, ofPanel = false } = {}) => {
  const doc = mdDocOrError(docPath);
  if (!doc) return { success: false, error: 'Not a markdown document path' };
  const items = (Array.isArray(threads) ? threads : [])
    .map((t, i) => ({
      key: `t${i}`,
      threadId: String((t && t.threadId) || ''),
      keep: !!(t && t.keep),
      body: String((t && t.body) || '').trim(),
      // Optional rider on an edit thread: the user's note about the edit,
      // appended as a second message so the envelope stays pure diff.
      note: String((t && t.note) || '').trim(),
      anchor: (t && t.anchor) || {},
      unseen: t && t.unseen,
    }))
    .filter((t) => t.body || t.keep);
  const replies = (Array.isArray(followUps) ? followUps : [])
    .map((f) => ({ threadId: String((f && f.threadId) || ''), body: String((f && f.body) || '').trim(), unseen: f && f.unseen }))
    .filter((f) => f.threadId && f.body);
  if (!items.length && !replies.length) return { success: false, error: 'Empty comment batch' };
  const refused = await whyNotSent(lead);
  if (refused) return { success: false, error: refused };
  const runbook = await resolveMdRunbook(doc);
  if (!runbook && !allowMissingRunbook) {
    return { success: false, error: runbookMissingError(MD_THREADS_RUNBOOK, 'document') };
  }
  const storePosix = mdStorePosixPath(doc);
  const p = await fsPathFromPosix(storePosix);
  return withCommentsLock(p, async () => {
    try {
      const store = await loadCommentStore(p);
      const events = await readJournalEvents(p);
      if (replies.some((f) => !threadWasSent(store.threads.find((x) => x.id === f.threadId) || null))) {
        return { success: false, error: 'Thread not found' };
      }
      const { ids } = applyMdDrafts(store, events, { drafts: items, replies });
      const sending = [...items.map((t) => ids[t.key]).filter(Boolean), ...replies.map((f) => f.threadId)];
      if (!sending.length) return { success: false, error: 'Empty comment batch' };
      await saveCommentStore(p, store);
      const handing = sending.map((id) => store.threads.find((x) => x.id === id)).filter(Boolean);
      if (!pasteMdPointer(doc, storePosix, runbook, batchKind, { toPrompt, lead, inPanel, ofPanel, threads: handing })) {
        // The drafts stay, unsent, under the ids they now have (`t<i>`, the
        // batch's order), so the viewer's next write does not add them again.
        return { success: false, error: 'No active terminal process', ids };
      }
      const { handed } = stampSend(store, sending, events);
      // Each thread this send hands over has a number the agent refers to
      // it by in the terminal (thread-ref-index.js).
      numberThreads(mdThreadRefDir(), doc, handed);
      await saveCommentStore(p, store);
      return { success: true, data: mergeStoreWithJournal(store, events) };
    } catch (e) { return { success: false, error: e.message }; }
  });
});

// Write the (edited) markdown document itself — the handoff's single write.
// Same atomic tmp+rename discipline as the store, same UNC translation.
ipcMain.handle('md-write-file', async (event, { docPath, content } = {}) => {
  const doc = String(docPath || '');
  if (!doc.startsWith('/') || !isMarkdownFilePath(doc)) {
    return { success: false, error: 'Not a markdown document path' };
  }
  try {
    const p = await fsPathFromPosix(doc);
    await writeFileAtomic(p, String(content == null ? '' : content), 'utf8');
    const st = await fs.promises.stat(p);
    return { success: true, path: doc, mtimeMs: st.mtimeMs, size: st.size };
  } catch (e) { return { success: false, error: e.message }; }
});

// Read the sidecar store for the viewer's thread layer. Missing store = no
// threads yet, not an error (mirrors read-review-comments).
ipcMain.handle('md-read-threads', async (event, { docPath } = {}) => {
  const doc = String(docPath || '');
  if (!doc.startsWith('/') || !isMarkdownFilePath(doc)) {
    return { success: false, error: 'Not a markdown document path' };
  }
  try {
    const p = await fsPathFromPosix(mdStorePosixPath(doc));
    // Merged view: store + agent journal — what every thread renderer reads.
    const { merged } = await mergedCommentStore(p);
    // The numbers its threads are referred to by are recorded at this path.
    keepThreadRefs(mdThreadRefDir(), doc, merged && merged.threads);
    return { success: true, data: merged };
  } catch (e) { return { success: false, error: e.message }; }
});

// What a thread's reference in the terminal (`anchor:14`, thread-ref.js)
// names: its document or its review, and its thread. A review's threads are
// recorded at its review:// link, which is what opens it.
function mdThreadRefDir() {
  return threadRefDir(app.getPath('userData'));
}
function reviewRefDoc(pkgPosix) {
  return `review://${pkgPosix}`;
}
ipcMain.handle('md-thread-ref', async (_event, { number } = {}) => {
  const hit = readThreadRef(mdThreadRefDir(), number);
  if (!hit) return { success: false };
  if (/^review:\/\/\//i.test(hit.doc)) return { success: true, data: { reviewUrl: hit.doc, threadId: hit.thread } };
  if (!hit.doc.startsWith('/') || !isMarkdownFilePath(hit.doc)) return { success: false };
  return { success: true, data: { docPath: hit.doc, threadId: hit.thread } };
});

// A follow-up on an existing thread. Same send semantics as a new batch —
// Enter always sends in the md grammar — so it reopens the thread, ticks the
// turn clock, and pastes the pointer.
ipcMain.handle('md-add-message', async (event, { docPath, threadId, body, unseen, allowMissingRunbook, toPrompt = false } = {}) => {
  const doc = String(docPath || '');
  if (!doc.startsWith('/') || !isMarkdownFilePath(doc)) {
    return { success: false, error: 'Not a markdown document path' };
  }
  const text = String(body == null ? '' : body).trim();
  if (!text) return { success: false, error: 'Empty comment' };
  const runbook = await resolveMdRunbook(doc);
  if (!runbook && !allowMissingRunbook) {
    return { success: false, error: runbookMissingError(MD_THREADS_RUNBOOK, 'document') };
  }
  const storePosix = mdStorePosixPath(doc);
  const p = await fsPathFromPosix(storePosix);
  return withCommentsLock(p, async () => {
    try {
      const store = await loadCommentStore(p);
      const t = store.threads.find((x) => x.id === threadId);
      if (!t || !threadWasSent(t)) return { success: false, error: 'Thread not found' };
      // The reply's words take the place of a reply draft resting there. The
      // reopen is derived, never written: this follow-up postdates any
      // journal `resolved`, so the merge's recency rule reopens the thread.
      setDraftReply(store, t, text, unseen);
      await saveCommentStore(p, store);
      if (!pasteMdPointer(doc, storePosix, runbook, undefined, { toPrompt, threads: [t] })) {
        return { success: false, error: 'No active terminal process' };
      }
      const events = await readJournalEvents(p);
      stampSend(store, [t.id], events);
      numberThreads(mdThreadRefDir(), doc, [t]);
      await saveCommentStore(p, store);
      return { success: true, data: mergeStoreWithJournal(store, events) };
    } catch (e) { return { success: false, error: e.message }; }
  });
});


// The generic web viewer gets a minimal preload; only an AgentTerm-generated
// review receives the full comment/editing preload. Both are bundled because a
// sandboxed guest cannot require our raw shared modules. The host selects one
// before navigation and recreates the <webview> when that trust/mode boundary
// changes.
ipcMain.handle('get-webview-preload-urls', () => {
  try {
    const { pathToFileURL } = require('url');
    const distDir = path.join(__dirname, '..', 'dist');
    return {
      remote: pathToFileURL(path.join(distDir, 'web-viewer-remote-preload.js')).href,
      review: pathToFileURL(path.join(distDir, 'web-viewer-preload.js')).href,
    };
  } catch {
    return { remote: null, review: null };
  }
});

// Alt-click support: resolve a clicked path with the full everywhere-sweep and
// hand every candidate back for the renderer's chooser. Resolve only, no open —
// the renderer routes the picked path to its normal destination (md viewer,
// web viewer, IDE for anchored clicks, OS open).
ipcMain.handle('resolve-path-choices', async (event, filePath, context) => {
  try {
    return await resolveClickedPath(filePath, { search: 'always', folders: clickContextFolders(context) });
  } catch (e) {
    return null;
  }
});

// OS-open a clicked path: a folder opens in the native file explorer (Explorer
// on Windows, Finder on macOS), a file in its default app — shell.openPath
// handles both kinds. The platform work is all in the path: Windows Explorer
// needs the WSL path in \\wsl.localhost UNC form (wslpath -w), Finder takes
// the POSIX path as-is. An ambiguous relative path comes back as { choices }
// for the renderer's chooser instead of guessing.
ipcMain.handle('open-resource', async (event, filePath, context) => {
  // Announced before the lookup, which goes through WSL and has no fixed cost.
  announceHandoff(handoffLabel(filePath));
  try {
    const resolved = await resolveClickedPath(filePath, { folders: clickContextFolders(context) });
    if (!resolved || resolved.choices) announceHandoff(null);
    if (!resolved) return { success: false, error: 'File not found' };
    if (resolved.choices) return { success: false, choices: resolved.choices };
    const target = process.platform === 'win32'
      ? await wslExec(['wslpath', '-w', resolved.path])
      : resolved.path;
    const err = await shell.openPath(target);
    if (err) announceHandoff(null);
    return err ? { success: false, error: err } : { success: true };
  } catch (e) {
    announceHandoff(null);
    return { success: false, error: e.message };
  }
});

// --- Embedded web viewer: corporate-auth diagnostics ---
// The renderer hosts remote pages in a <webview>. These app-level handlers
// surface whether corporate auth completes inside the embed, where the moving
// parts are SSO, TLS interception, and client certificates. They only log; they
// never weaken trust (a certificate-error is reported, never bypassed).
app.on('select-client-certificate', (event, webContents, url, list, callback) => {
  log(`[webview/client-cert] ${url} requested a client certificate; ${list.length} available`);
  list.forEach((c, i) => log(`[webview/client-cert]   [${i}] subject="${c.subjectName}" issuer="${c.issuerName}"`));
  if (list.length > 0) {
    event.preventDefault();
    log('[webview/client-cert] auto-selecting [0] to let the handshake proceed');
    callback(list[0]);
  }
});

app.on('certificate-error', (event, webContents, url, error, certificate, callback) => {
  log(`[webview/tls-error] ${url} :: ${error} (issuer="${certificate && certificate.issuerName}")`);
  callback(false); // never bypass — a TLS failure must stay visible
});

app.on('login', (event, webContents, request, authInfo) => {
  log(`[webview/login] auth challenge isProxy=${authInfo.isProxy} scheme=${authInfo.scheme} host=${authInfo.host}`);
});

// Some servers content-negotiate their index document to `application/xhtml+xml`
// for clients that advertise it in Accept. Chromium then parses HTML with its XML
// parser — but the markup is HTML, not well-formed XHTML (`<body unresolved>`,
// unclosed `<meta>`/`<link>`, unescaped `&`), so the parse bails at the first error
// and renders "the page up to the first error": the head's inline <style>/<script>
// dumped as raw source on a white page. It renders fine at first (a normal top-level
// navigation ranks text/html first) and breaks only when a later reload advertises
// xhtml first. Force document responses in the viewer partition back to text/html so
// they parse as HTML. Scoped to application/xhtml+xml on document loads, so real
// image/svg+xml / text/xml / RSS a user clicks through are left untouched. The
// partition string must match the one web-viewer.js sets on the <webview>.
// Runs from whenReady — session.fromPartition needs the app ready.
function normalizeViewerContentType() {
  const viewerSession = session.fromPartition('persist:webviewer');
  // Request side: stop advertising application/xhtml+xml on document loads, so the
  // server never negotiates it in the first place. The response-side rewrite below
  // only sees network responses — the HTTP cache stores the ORIGIN's headers, and a
  // later cache hit / 304 revalidation (whose response carries no Content-Type)
  // resurfaces the original application/xhtml+xml, XML-parsing the page into raw
  // source. Killing the advertisement keeps a poisoned entry from ever being written.
  viewerSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const isDoc = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame';
    const headers = details.requestHeaders || {};
    if (isDoc) {
      for (const name of Object.keys(headers)) {
        if (name.toLowerCase() !== 'accept') continue;
        const v = headers[name];
        if (typeof v === 'string' && /application\/xhtml\+xml/i.test(v)) {
          headers[name] = v.split(',')
            .filter((part) => !/^\s*application\/xhtml\+xml\b/i.test(part))
            .join(',');
        }
      }
    }
    callback({ requestHeaders: headers });
  });
  viewerSession.webRequest.onHeadersReceived((details, callback) => {
    const isDoc = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame';
    const headers = details.responseHeaders || {};
    if (isDoc) {
      for (const name of Object.keys(headers)) {
        if (name.toLowerCase() !== 'content-type') continue;
        const vals = headers[name];
        if (Array.isArray(vals) && vals.some((v) => /application\/xhtml\+xml/i.test(v))) {
          headers[name] = vals.map((v) => v.replace(/application\/xhtml\+xml/i, 'text/html'));
          log(`[webview/content-type] rewrote application/xhtml+xml → text/html for ${details.url}`);
        }
      }
    }
    callback({ responseHeaders: headers });
  });
}

app.on('web-contents-created', (event, contents) => {
  if (contents.getType() !== 'webview') return;
  // Using the embedded viewer is using this window.
  watchUserInput(contents);
  contents.on('before-input-event', handleNewInstanceShortcut);
  let guestUnresponsiveAt = null;
  contents.on('unresponsive', () => {
    guestUnresponsiveAt = monotonicMs();
    log('[webview] unresponsive id=' + contents.id);
  });
  contents.on('responsive', () => {
    const elapsed = guestUnresponsiveAt === null
      ? 'unknown'
      : Math.round(monotonicMs() - guestUnresponsiveAt) + 'ms';
    guestUnresponsiveAt = null;
    log('[webview] responsive id=' + contents.id + ' after=' + elapsed);
  });
  contents.on('render-process-gone', (goneEvent, details) => {
    log('[webview] process gone id=' + contents.id +
        ' reason=' + (details && details.reason) +
        ' exitCode=' + (details && details.exitCode));
  });
  // A link asking for a new window (target=_blank, window.open) used to get a bare
  // BrowserWindow: our icon and title, no address bar, no back button — a remote page
  // wearing the app's face. A login form there is one nobody can verify, which is
  // reason enough on its own. Popups go to the system browser instead, where the URL
  // is visible and the password manager works. A second band isn't the alternative:
  // the viewer shows one page at a time by design, and the popup's opener is usually
  // an auth flow that wants a real browser anyway.
  contents.setWindowOpenHandler(({ url }) => {
    openInRealBrowser(url, 'viewer popup');
    return { action: 'deny' };
  });
  // Forcing nativeTheme dark (for the terminal UI) also makes embedded pages
  // report prefers-color-scheme: dark. Emulate the real OS preference on the
  // guest so pages look like a normal browser — without lightening the terminal.
  try {
    contents.debugger.attach('1.3');
    const applyScheme = () => {
      contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: guestColorScheme }],
      }).catch(() => {});
    };
    applyScheme();
    contents.on('dom-ready', applyScheme);
  } catch (e) {
    log('[webview] color-scheme emulation unavailable: ' + (e && e.message));
  }
  contents.on('did-navigate', (e, url, code, status) => log(`[webview/nav] ${url} (${code} ${status})`));
  contents.on('did-fail-load', (e, code, desc, url, isMainFrame) => {
    if (isMainFrame && code !== -3) log(`[webview/nav] FAIL ${code} ${desc} ${url}`);
  });
});

app.whenReady().then(async () => {
  // Read the OS preference while themeSource is still 'system', then force dark.
  guestColorScheme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  nativeTheme.themeSource = 'dark';
  // Keep the embedded viewer parsing guest pages as HTML, never XHTML.
  try { normalizeViewerContentType(); } catch (e) { log('[webview] content-type normalization unavailable: ' + (e && e.message)); }
  // No application menu — the menu line is gone. Session management happens
  // from a fresh Agent Term's startup picker so an active PTY is not reused
  // accidentally.
  // Standard Edit accelerators (Copy/Paste/etc.) on the terminal are handled
  // by src/terminal-keyboard.js, so removing the menu doesn't break them.
  Menu.setApplicationMenu(null);
  // The Dock tile's menu: every session is its own window, so another session
  // is the one action the tile offers, the same as Cmd+Shift+N. The new window
  // opens on the picker, where a typed CLI name starts a session and a past
  // one resumes; the ellipsis says a chooser follows. The Dock drops key
  // equivalents from its menus, so the shortcut is spelled in the label.
  if (process.platform === 'darwin' && app.dock) {
    claimDockTile();
    app.dock.setMenu(Menu.buildFromTemplate([
      { label: 'Start or Resume Session…  ⇧⌘N', click: () => launchNewInstance() },
    ]));
  }

  if (!app.isPackaged) {
    try {
      requireSourceStartCwd();
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      log('[dev] invalid source launch: ' + message);
      dialog.showErrorBox('AgentTerm source launch failed', message);
      app.quit();
      return;
    }
  }

  // Windows taskbar: the button's Jump List offers another session, the same
  // as Ctrl+Shift+N. A task starts with no environment of ours, and the
  // from-source launch lives on the environment the WSL launcher set, so that
  // environment goes to a file the task hands to the bootstrap.
  if (process.platform === 'win32' && !app.isPackaged) {
    try {
      const appPath = app.getAppPath();
      const file = launchEnvFile(appPath);
      writeLaunchEnv({ fs, file, env: process.env });
      app.setUserTasks([taskbarTask({ execPath: process.execPath, appPath, file })]);
    } catch (err) {
      log('[taskbar] jump list task unavailable: ' + (err && err.message));
    }
  }

  // Sweep stale active-window registry entries (dead pids / past boots) and
  // compact the events log so the picker stays fast over months of history.
  try {
    const userDataDir = app.getPath('userData');
    sessionsLog.gcActiveFiles(userDataDir);
    sessionsLog.compactSessionsLog(userDataDir);
    pruneDiskLogs();
    watchOwnConsoleLog();
  } catch (err) {
    log('[main] sessions-log startup init failed: ' + (err && err.message));
  }

  // The source bootstrap can supply a completed build for this exact source
  // and dependency generation. Otherwise build before opening the window.
  if (!app.isPackaged) {
    try {
      const build = () => {
        rebuildRuntimeBundles({
          esbuild: require('esbuild'),
          fs,
          srcDir: __dirname,
          distDir: path.join(__dirname, '..', 'dist'),
        });
        log('[dev] rebuilt every runtime bundle on startup');
      };
      if (runtimeSource) runtimeSource.build(build);
      else build();
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      log('[dev] runtime bundle rebuild FAILED:\n' + message);
      log('[dev] aborting startup; stale runtime bundles are never used.');
      showStartupError({ app, BrowserWindow }, {
        heading: 'The build failed, so AgentTerm did not start',
        output: message,
        command: 'npm run start',
      });
      return;
    }
  }

  createWindow();
  startChromePanel();
  watchNewCode();
  startMainLoopDelayDiagnostics();

  // Dynamic per-window icons occasionally fall back to electron.exe after
  // Windows Modern Standby / hibernate. The renderer may still be waking, so
  // reapply the cached NativeImage rather than asking canvas to render again.
  // The restorer coalesces resume + unlock-screen when they arrive together.
  if (process.platform === 'win32') {
    powerMonitor.on('resume', onPowerResume);
    powerMonitor.on('unlock-screen', onPowerUnlockScreen);
  }

  // Debug shortcut for pixel-picking DWM's fallback/transition surface.
  // Toggles forceFallbackForScreenshot — when ON, both iconic hooks return
  // without pushing a bitmap, so DWM displays its generic preview surface
  // on the taskbar popup and Aero Peek. We also invalidate DWM's cached
  // thumbnail so the next hover triggers a fresh request (and gets the
  // skip). Toggle OFF restores normal card rendering; we explicitly
  // re-render so DWM gets a fresh bitmap rather than serving its
  // generic surface from cache.
  try {
    const accel = 'CommandOrControl+Shift+F11';
    const ok = globalShortcut.register(accel, () => {
      forceFallbackForScreenshot = !forceFallbackForScreenshot;
      log('[force-fallback] toggled ' + (forceFallbackForScreenshot ? 'ON' : 'OFF'));
      try {
        if (cachedHwnd && typeof dwm.invalidate === 'function') {
          runDwmNativeCall('invalidateIconicBitmaps', 'source=force-fallback',
            () => dwm.invalidate(cachedHwnd));
        }
      } catch (err) {
        log('[force-fallback] invalidate failed: ' + (err && err.message));
      }
      if (!forceFallbackForScreenshot) {
        // Force a re-render so the next hover gets a fresh card instead
        // of the generic surface.
        try { lastPushedPayloadHash = null; } catch {}
        try { renderAndPushIconicBitmaps(); } catch (err) {
          log('[force-fallback] re-render failed: ' + (err && err.message));
        }
      }
    });
    if (!ok) {
      log('[force-fallback] failed to register ' + accel);
    } else {
      log('[force-fallback] shortcut registered: ' + accel + ' (toggles DWM fallback surface for screenshot)');
    }
  } catch (err) {
    log('[force-fallback] shortcut registration error: ' + (err && err.message));
  }
});

// Quitting with a live shell is what turns an exit into a crash on macOS.
// node-pty reports child exit from a waiter thread through a threadsafe
// function; if that lands while Node is already freeing the environment, N-API
// cannot enter JS to deliver it and rethrows as C++, which terminates the
// process. The crash report is unambiguous — uv_run beneath
// node::FreeEnvironment, ThrowAsJavaScriptException above it — and no JS-side
// guard can help, because the call never reaches JS.
//
// So the shell has to be gone BEFORE the quit proceeds rather than killed
// alongside it: hold the quit, kill, let the exit callback land on a healthy
// loop, then quit for real. A shell exits on the signal in milliseconds; the
// timer is only there so one that ignores it cannot hang the app.
const PTY_QUIT_DRAIN_MS = 1000;
let ptyQuitDrain = null;
let cursorQuitProbePending = false;

function finishQuitAfterPty() {
  if (ptyQuitDrain) { clearTimeout(ptyQuitDrain); ptyQuitDrain = null; }
  ptyProcess = null; // lets the next before-quit through
  app.quit();
}

app.on('before-quit', (event) => {
  quitting = true;
  if (!ptyProcess || ptyQuitDrain) return; // nothing live, or already draining
  event.preventDefault();
  if (cursorQuitProbePending) return;
  const p = ptyProcess;
  const drain = () => {
    if (ptyProcess !== p) return;
    ptyQuitDrain = setTimeout(finishQuitAfterPty, PTY_QUIT_DRAIN_MS);
    try { p.onExit(finishQuitAfterPty); } catch {}
    try { p.kill(); }
    catch (err) {
      log('[main] PTY kill during quit failed: ' + (err && err.message));
      finishQuitAfterPty();
    }
  };
  if (canProbeCursorChat()) {
    cursorQuitProbePending = true;
    clearTimeout(cursorChatTimer);
    cursorChatTimer = null;
    const pending = cursorChatInFlight || Promise.resolve();
    pending.then(refreshCursorChat).finally(drain);
  } else drain();
});

app.on('will-quit', () => {
  if (chromePanel) chromePanel.close();
  try { globalShortcut.unregisterAll(); } catch {}
  if (process.platform === 'win32') {
    powerMonitor.removeListener('resume', onPowerResume);
    powerMonitor.removeListener('unlock-screen', onPowerUnlockScreen);
  }
  taskbarIconRestorer.dispose();
  if (wslCommandRunner) {
    wslCommandRunner.close();
    wslCommandRunner = null;
  }
  if (mainLoopDelayTimer) {
    clearInterval(mainLoopDelayTimer);
    mainLoopDelayTimer = null;
  }
});

// Chromium's GPU process dies with the compositor, so its loss is the earliest
// sign of a compositor crash this process gets. The probe decides: a GPU
// process that merely crashed and restarted passes it. The compositor may
// still be coming back at the first check, so a second one follows.
app.on('child-process-gone', (event, details) => {
  if (!details) return;
  log('[main] child process gone type=' + details.type +
      ' reason=' + details.reason + ' exitCode=' + details.exitCode +
      (details.name ? ' name=' + details.name : '') +
      (details.serviceName ? ' service=' + details.serviceName : ''));
  if (details.type !== 'GPU') return;
  log('[main] GPU process loss; probing the compositor');
  if (!checkGuiSessionAlive()) setTimeout(checkGuiSessionAlive, 15 * 1000);
});

app.on('window-all-closed', () => {
  if (userClosed) openFreshWindowIfNoneVisible();
  app.quit();
});

app.on('activate', () => {
  const clicked = dockTile.pointed();
  if (clicked) dockTiles.claimAt(clicked);
  if (mainWindow === null) {
    createWindow();
  }
});
