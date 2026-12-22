const { Terminal } = require('@xterm/xterm');
const { WebglAddon } = require('@xterm/addon-webgl');
const { FitAddon } = require('@xterm/addon-fit');
const uFuzzy = require('@leeoniya/ufuzzy');
const {
  getSearchNavigationState,
  getSearchCountText,
  shouldNavigateSearchResults,
} = require('./search-ui-state');
const { extractDroppedPaths, hasSupportedPathDropType } = require('./drag-drop-paths');
const { altArrowInput, handleTerminalKeydown } = require('./terminal-keyboard');
const { smartCopyText } = require('./smart-copy');
const { createDecorationPressController, decorationPressOptions, DEFAULT_DRAG_THRESHOLD_PX } = require('./terminal-decoration-press');
const { attachTerminalMouseShortcuts } = require('./terminal-mouse');
const { NOTICE_DWELL_MS, shouldNoticeAltScreen, altScreenNotice } = require('./alt-screen-notice');

// Which AI CLI this window is running, as main last reported it.
let currentCli = null;
const { navigationNeedsDelay, opensImmediately, matchForPress, CONTEXT_PATH_PATTERNS } = require('./terminal-nav-destination');
const { THREAD_REF_SOURCE, threadRefText, findThreadRefs } = require('./thread-ref');
const { getBorderedContentSpan, parseDiffLineText, diffLineContinuedAt, diffBodyTop, diffMinusTarget } = require('./diff-rows');
const { snapTerminalSelection } = require('./terminal-word-snap');
const {
  DEFAULT_SELECTION_CONTEXT_LINES,
  buildTerminalCommentBatchMessage,
  buildTerminalCommentMessage,
} = require('./terminal-annotations');
const { createPicker } = require('./sessions-picker');
const { createViewerSelector } = require('./viewer-selector');
const { isBandFilePath } = require('./band-viewable');
const { FILE_EXTENSION_NAMES } = require('./file-extensions');
const chromeBar = require('./chrome-bar');
const resumeHint = require('./resume-hint');
const { showNotice } = require('./notice-strip');
const { offerReviewDepInstall } = require('./review-dep-offer');
const launcherBand = require('./launcher-band');
const { parseLaunch } = require('./cli-detect');
const { resumeLaunch } = require('./cli-conversation');
const { readPromptSnapshot, promptHoldsInput } = require('./prompt-completion');
const { isTerminalProtocol } = require('./terminal-input');
const streamWatch = require('./stream/renderer-watch');
const streamIndicator = require('./stream/stream-indicator');
const { EMAIL_SOURCE, ideHandoffLabel, createHttpUrlOpener, urlClickWantsExternal } = require('./url-open');
const { ideUnreachableNotice } = require('./ide-notice');
const { createHandoffPillTiming } = require('./handoff-pill');
const { createWebViewer } = require('./web-viewer');
const { createMarkdownViewer } = require('./markdown-viewer');
const { createComposer, toPromptAction, isPasteCommentShortcut } = require('./comment-ui');
const {
  VIEWER_URL_SOURCE,
  ViewerHistory,
  ViewerStreamAccumulator,
  ViewerValidationMemory,
  analyzeRendererWrappedTarget,
  bufferLogicalLineStart,
  canonicalViewerUrl,
  collectBufferViewerCandidates,
  collectBufferViewerMatchRows,
  readBufferLogicalLine,
  rendererWrappedRunStart,
  rendererWrappedTargetsAt,
  sameViewer,
  viewerFileUrlToPath,
} = require('./viewer-history');
const {
  MENTIONED_SCAN_ROWS_ABOVE,
  MENTIONED_SCAN_ROWS_BELOW,
  extractMentionedFolders,
} = require('./mentioned-folders');
const { isReviewPackagePath } = require('./review-package-path');
const { isConversationDocPath } = require('./conversation-doc-path');
const { gitDiffSidePath } = require('./git-diff-header');
const { userIsTyping, setTypingProbe, setUserAway } = require('./viewer-band');
const { createTerminalDock } = require('./terminal-dock');
const { createRefLineLight } = require('./ref-line-light');
const { createRefLineWatch } = require('./ref-line-watch');
const { raise } = require('./top-layer');
const { TERMINAL_FONT, TERMINAL_THEME } = require('./terminal-theme');
const { createPanelHold } = require('./panel/page');
const { createPanelCover } = require('./panel/cover');

// Custom title-bar / chrome bar — replaces the old session-banner row and
// the Electron application menu. Mounts once on load and updates in place
// whenever main pushes a chrome-state payload (hue / cli / prompt / isWorking).
chromeBar.mount({
  onContextMenu: () => { try { window.pty.chromeBarContextMenu(); } catch {} },
  // Before a CLI: the start line brings the picker back (main gates it).
  onSessionsClick: () => { try { window.pty.reopenPicker(); } catch {} },
  onSendHeldReports: () => { try { window.pty.sendHeldJobReports(); } catch {} },
});

// Streaming indicator (status dot + toasts on transitions).
streamIndicator.init();
// Is the agent at work on a turn? A document's sent edit answered in the
// turn keeps its marks until the turn ends (markdown-viewer.js).
let agentWorking = false;
// The same with the user's typing left out of it (main.js, computeIsAtWork),
// and when the work under way began. A thread's reply that leads to the
// terminal waits by this one: what the agent has yet to print is still to
// come while the user types a word to it.
let agentAtWork = false;
let atWorkSince = 0;
window.pty.onChromeState((payload) => {
  chromeBar.update(payload);
  currentCli = (payload && payload.cli) || null;
  const working = !!(payload && payload.isWorking);
  if (working !== agentWorking) {
    agentWorking = working;
    if (markdownViewer) markdownViewer.agentWorkingChanged();
  }
  const atWork = !!(payload && payload.isAtWork);
  if (atWork !== agentAtWork) {
    agentAtWork = atWork;
    if (atWork) atWorkSince = Date.now();
    terminalPassagesChanged();
  }
  // A CLI is starting here: the launcher strip has done its job.
  if (currentCli) launcherBand.destroy();
  // Re-fit the terminal in case the chrome height was applied (mac fallback path).
  setTimeout(() => { fitTerminal(); }, 0);
});

// Sessions picker — main process pushes the snapshot once on startup.
let activePicker = null;
// launched: a session was picked or started, which plays out in the terminal.
function closeActivePicker({ launched = false } = {}) {
  if (activePicker) {
    try { activePicker.destroy(); } catch {}
    activePicker = null;
    try { clearTerminalSelection(); } catch {}
    try { hideTerminalSelectionCommentHint(); } catch {}
    // Hand keyboard focus back to the terminal so the user can interact with
    // whatever the CLI launches (prompts, "do you trust this dir?", etc.)
    // without having to click first. Under a view with no terminal beside
    // it, what was launched is out of sight: the view goes for the terminal.
    const over = viewOverWindow();
    if (launched && over && document.querySelector('.at-fullscreen-surface') && !terminalDock.isDocked()) {
      try { over.withdraw(); } catch {}
      try { terminal.focus(); } catch {}
    } else focusAfterModal(null);
  }
}
// The launcher strip: the picker's chooser kept in view once the picker
// hands the window to the shell (Esc, a click outside, or a shell command
// from its Run row). It mounts together with the picker, beneath it, so
// the terminal reserves its height from the start and nothing shifts when
// the picker goes; a pick that starts a CLI removes it. A chip starts that
// CLI the picker's way (its options included); Shift types the line for
// editing first. Sessions from the picker order the chips by the CLIs the
// user has run.
let lastPickerSessions = [];
function showLauncher() {
  if (launcherBand.isMounted()) return;
  launcherBand.show({
    clis: launcherBand.launcherClis(lastPickerSessions),
    platform: window.pty.platform,
    onStart: (cli, opts) => {
      launcherBand.destroy();
      try { window.pty.pickerStartNew(cli, opts); } catch {}
      try { terminal.focus(); } catch {}
    },
    onResize: () => { fitTerminal(); },
  });
}
window.pty.onShowPicker((payload) => {
  closeActivePicker();
  try { clearTerminalSelection(); } catch {}
  try { hideTerminalSelectionCommentHint(); } catch {}
  const { sessions = [], activeIds = [], cwd = null } = payload || {};
  lastPickerSessions = sessions;
  showLauncher();
  activePicker = createPicker({
    sessions,
    activeIds,
    cwd,
    startHiddenPromptSearch: (payload) => window.pty.startHiddenPromptSearch(payload),
    cancelHiddenPromptSearch: (requestId) => window.pty.cancelHiddenPromptSearch(requestId),
    onPick: (id) => {
      // Surface the resume hint immediately. `title` is the identity
      // title (the CLI's name for this conversation, first after the
      // first prompt), so it always agrees with the prompt shown in the
      // chrome line; the CLI's own resume dialog lists it. A session
      // that resumes by id has no dialog, and no hint.
      const picked = sessions.find(s => s.id === id);
      launcherBand.destroy();
      window.pty.pickerPick(id);
      if (picked && !resumeLaunch(picked)) {
        resumeHint.show({
          cli: picked.cli,
          prompt: picked.prompt,
          title: picked.title,
        });
      }
      closeActivePicker({ launched: true });
    },
    onStartNew: (command, opts) => {
      // A launch takes the strip with it; a shell command leaves it up.
      if (parseLaunch(command)) launcherBand.destroy();
      window.pty.pickerStartNew(command, opts);
      closeActivePicker({ launched: true });
    },
    onClose: () => { window.pty.pickerClose(); closeActivePicker(); },
  });
});
window.pty.onHiddenPromptSearchProgress((payload) => {
  if (activePicker && typeof activePicker.handleHiddenSearchProgress === 'function') {
    activePicker.handleHiddenSearchProgress(payload);
  }
});
window.pty.onViewerDiskSearchProgress((payload) => {
  if (activeViewerSelector && typeof activeViewerSelector.handleDiskSearchProgress === 'function') {
    activeViewerSelector.handleDiskSearchProgress(payload);
  }
});
window.pty.onResumeHintSubmit(() => {
  resumeHint.recordSubmit();
});
// A session resumes here through its CLI where the user expected its window
// back: it was hidden, and its window started before the code changed or was
// closed by the live-session cap. The resume band shows as for a picked row
// (again, when the row pick already showed it), with a note under it saying
// why. A session that resumes by id has no band, so the note stands alone
// under the chrome bar. A restart the user asked for needs no note.
const NOTICE_TOP = 'calc(env(titlebar-area-height, 42px) + 1px)';
const RESUME_REASONS = {
  'older-code': "AgentTerm's code changed. This session is re-established on the new code",
  'closed-while-hidden': 'AgentTerm closed this session while it was hidden, to keep at most 8 running',
  restarted: '',
};
window.pty.onResumeWithReason((picked) => {
  launcherBand.destroy();
  closeActivePicker();
  if (!picked || !(picked.reason in RESUME_REASONS)) return;
  const why = RESUME_REASONS[picked.reason];
  if (resumeLaunch(picked)) {
    if (why) showNotice(`${why}, so it resumed through the CLI.`, { top: NOTICE_TOP });
    return;
  }
  resumeHint.show({
    cli: picked.cli, prompt: picked.prompt, title: picked.title,
    note: why && `${why}, so it needs to resume through the CLI.`,
  });
});
// Main resumes the pick by id: its launch line is being typed, and no band
// has anything to add. That takes down the one that covered the wait for the
// session's old window, and the one a row pick showed for a Codex session
// whose thread main found by name only at the pick.
window.pty.onResumeDirect(() => resumeHint.destroy({ cancelIntercept: false }));
// A session another window holds was picked, or this window was opened to
// take one over: until that window is back in front, or has closed and the
// launch line is typed here, this window would look like an idle shell.
window.pty.onResumePending(() => {
  launcherBand.destroy();
  closeActivePicker();
  resumeHint.showResuming();
});
// Nothing is coming after all (the other window did not answer).
window.pty.onResumeUp(() => resumeHint.recordResumeUp());
// The CLI exited, and the session with it: what the session put on this
// window goes, before main opens the picker for the next one.
window.pty.onSessionEnded(() => {
  resumeHint.destroy({ cancelIntercept: false });
  altScreenNoticed = false;
});
// The next session starts here: the ended one's output, scrollback included,
// goes. The line the cursor is on stays, which is the shell's prompt.
window.pty.onTerminalClear(() => {
  try { terminal.clearSelection(); terminal.clear(); } catch {}
});
window.pty.onResumeHintInterceptOff(() => {
  resumeHint.recordInterceptOff();
});
window.pty.onWslNotice((text) => showToast(text, { variant: 'error' }));
// A picker launch typed into the shell: the band asks for the Enter that
// runs it, and goes when main says the line ran, was cleared, or replaced.
window.pty.onLaunchHintShow((payload) => {
  resumeHint.showLaunch(payload || {});
});
window.pty.onLaunchHintOff(() => {
  resumeHint.recordLaunchOff();
});

const openHttpUrl = createHttpUrlOpener({
  openURL: (url) => window.pty.openURL(url),
  log: (message) => console.info(message),
});
// A link of the terminal's, which the terminal can go beside (src/panel/).
const openTerminalLink = createHttpUrlOpener({
  openURL: (url) => window.pty.openLink(url),
  log: (message) => console.info(message),
});

// Embedded web page viewer (band hosting a <webview>). Ctrl/Cmd-clicked web URLs
// and plain-clicked local pages open here; a plain-clicked web URL goes to
// openHttpUrl (system browser) — see urlClickWantsExternal. Lazily built on
// first use so the DOM/webview cost is only paid once the band is asked for.
// Main resolves the bundled preload URLs. A generic page gets only shortcuts
// and diagnostics; AgentTerm reviews get the full comment/editing preload.
// Fetch both once at startup so selection stays synchronous when a URL opens.
let webviewPreloadUrls = { remote: null, review: null };
if (window.pty && typeof window.pty.getWebviewPreloadUrls === 'function') {
  window.pty.getWebviewPreloadUrls().then((urls) => {
    if (!urls || typeof urls !== 'object') return;
    webviewPreloadUrls = {
      remote: typeof urls.remote === 'string' ? urls.remote : null,
      review: typeof urls.review === 'string' ? urls.review : null,
    };
  }).catch(() => {});
}

let webViewer = null;
function dismissResumeHintOnViewerOpen() {
  resumeHint.destroy();
}

function getWebViewer() {
  if (!webViewer) {
    webViewer = createWebViewer({
      onOpen: dismissResumeHintOnViewerOpen,
      focusTerminal: () => { try { terminal.focus(); } catch {} },
      // Lets the collapsed handle snap its bottom edge to a terminal row
      // boundary so the row peeking below it isn't chopped mid-line.
      getTerminalGrid: () => {
        const rect = screenElement.getBoundingClientRect();
        const rows = Math.max(1, terminal.rows);
        return { top: rect.top, cellHeight: rect.height / rows };
      },
      // Select the minimal remote preload or the full AgentTerm-review preload
      // before the guest navigates.
      getPreloadUrl: (kind) => webviewPreloadUrls[kind] || null,
      // For the viewer's own Cmd/Ctrl+F (find-in-page) shortcut detection.
      platform: window.pty.platform,
      onShortcut: (action) => { handleViewerShortcut(action); },
      // A review in the three columns has the terminal either side of it
      // (web-column-view.js): the dock, what the view's bar says of the
      // terminal there, and the window's search bar, which is inside the view.
      terminalDock,
      // A thread's row on the review leads to its reference in the terminal,
      // as a document's does.
      terminalRefs: {
        reveal: (number, options) => revealThreadRefInTerminal(number, options),
        passages: () => terminalPassages(),
        pageInput: () => pageInputInView(),
      },
      terminalComments: {
        state: () => terminalStateForView(),
        next: () => revealNextQueuedTerminalComment(),
        send: (options) => submitTerminalCommentBatch(options),
        resume: () => cancelTerminalFreeze('view-bar'),
        // The comments waiting on the terminal beside the review, for a Send
        // from its bar that takes them along in the review's message (as
        // submitMarkdownThreadsWithTerminal does for a document): their
        // words, and what to do once the message has gone.
        take: () => {
          const comments = terminalDock.isDocked() ? getPendingTerminalCommentRecords() : [];
          if (!comments.length) return null;
          return {
            lead: buildTerminalCommentBatchMessage(comments),
            count: comments.length,
            done: () => finishTerminalCommentBatch(comments),
          };
        },
      },
      closeSearch: () => { if (searchState.isOpen) closeSearchBar({ restoreFocus: false }); },
      openDoc: (request) => openReviewDoc(request),
      // Closing the viewer (GC) → tell main to stop the review auto-refresh.
      onClose: () => {
        if (!suppressViewerEvict) dismissCurrentViewer(); // user ✕ → done with this viewer
        openReviewUrl = null;
        try { window.pty.reviewViewerClosed && window.pty.reviewViewerClosed(); } catch {}
      },
      // The viewer hit an Entra device-compliance block it can't pass (see web-viewer's
      // checkDeviceAuthBlock): route the original url to the system browser, tear the band
      // down, drop it from the cache, and remember the host so repeat clicks skip the webview.
      onDeviceAuthBlock: (blockedUrl) => {
        const host = urlHost(blockedUrl);
        if (host) deviceGatedHosts.add(host);
        dropViewer(blockedUrl);
        closeWebViewer();
        routeToSystemBrowser(blockedUrl);
        showToast('Requires a managed device — opened in browser');
      },
    });
  }
  return webViewer;
}

// One ordered history across every individual URL, review, and markdown doc —
// the list the selector (Cmd/Ctrl+Shift+U) offers, in two tiers: what you
// opened, most recent first, then what the terminal printed and you never
// opened. Every open records, so the viewed tier is your own path through the
// docs and its top row (the open viewer left out) is one hop back. Entries
// dedupe by exact viewer identity, not kind.
const viewerHistory = new ViewerHistory({ limit: 100 });
const viewerValidationMemory = new ViewerValidationMemory();
function recordViewer(kind, key) {
  viewerHistory.record({ kind, key });
}

// ✕ on a band = "done" with that viewer: close it and drop it from the viewed tier,
// so the selector's top row is the one before it. Guarded so the PROGRAMMATIC
// switch-closes below don't trip it — a switch must keep the path so you can still
// go back. onClose runs synchronously inside close(), so the flag is set only for
// the duration of the close.
let suppressViewerEvict = false;
function dismissCurrentViewer() { viewerHistory.dismissCurrent(); }
function dropViewer(key) {
  for (const entry of viewerHistory.entries()) {
    if (entry.key === key) viewerHistory.remove(entry);
  }
}

// Hosts that dead-ended on a Microsoft Entra device-compliance / Conditional Access block
// this session (AADSTS53000/53001): the webview has no Windows device-auth broker, so it
// can't pass. Remembering the host means the FIRST hit flashes-then-routes to the system
// browser (which brokers device auth) and every repeat click skips the webview entirely.
const deviceGatedHosts = new Set();
function urlHost(u) { try { return new URL(u).host.toLowerCase(); } catch { return ''; } }
function routeToSystemBrowser(url) {
  if (/^file:/i.test(url)) return window.pty.openURL(url);
  return openHttpUrl(url, 'device-auth');
}

// One band at a time: close the other before showing this one. This fires the other
// band's onClose — the same hook a user ✕ uses — so suppress eviction across it.
function closeMarkdownViewer() {
  suppressViewerEvict = true;
  try { if (markdownViewer && markdownViewer.isOpen && markdownViewer.isOpen()) markdownViewer.close(); }
  catch {} finally { suppressViewerEvict = false; }
}
function closeWebViewer() {
  suppressViewerEvict = true;
  try { if (webViewer && webViewer.isOpen && webViewer.isOpen()) webViewer.close(); }
  catch {} finally { suppressViewerEvict = false; }
}
// True if either band (web / markdown) is currently showing something.
function anyViewerOpen() {
  try { if (webViewer && webViewer.isOpen && webViewer.isOpen()) return true; } catch {}
  try { if (markdownViewer && markdownViewer.isOpen && markdownViewer.isOpen()) return true; } catch {}
  return false;
}

// `external` is the click site's verdict (urlClickWantsExternal: a web URL leaves
// for the system browser unless Ctrl/Cmd/Alt asks for the band; a local page is
// the reverse). Returns true when the embed handled it.
function openUrlFromTerminal(rawUrl, source, external, { recordHistory = true } = {}) {
  // One canonical form before anything keys off the URL — a `review://` printed
  // with a space ahead of its path is the same link as one printed without.
  const url = canonicalViewerUrl(rawUrl);
  // review:// → render the agent's package via the bundled renderer, then open
  // the rendered page in the viewer (and route any issues back to the agent).
  if (/^review:\/\//i.test(url)) {
    leaveColumnsForReview();
    closeMarkdownViewer();
    renderAndOpenReview(url);
    if (recordHistory) recordViewer('review', url);
    return true;
  }
  // A host already known to be device-gated (Entra CA) can't pass in the webview — skip the
  // band entirely and go straight to the system browser. No viewer, no cache.
  if (!external && deviceGatedHosts.has(urlHost(url))) {
    routeToSystemBrowser(url);
    showToast('Requires a managed device — opened in browser');
    return true;
  }
  if (!external) {
    try {
      if (getWebViewer().open(url)) {
        // The band now shows this page, not a review — stop the review auto-refresh
        // poll (it survives a same-band navigation, since only close fires onClose).
        // A leaked poll would keep firing review-rerendered, whose handler reloads
        // whatever the band currently shows — i.e. this page.
        openReviewUrl = null;
        try { window.pty.reviewViewerClosed && window.pty.reviewViewerClosed(); } catch {}
        closeMarkdownViewer();
        if (recordHistory) recordViewer('url', url);
        return true;
      }
    } catch (err) {
      console.warn('[web-viewer] open failed, falling back to external', err);
    }
  }
  // External (or the viewer declined): system browser / handler. openTerminalLink
  // only passes http(s); file: URLs go straight to the OS opener.
  if (/^file:/i.test(url)) return window.pty.openURL(url);
  return openTerminalLink(url, source);
}

// The review:// URL the web band currently shows (null when it hosts a plain
// page or nothing). Lets a re-printed link mean "reveal what's already up"
// instead of a cold re-open.
let openReviewUrl = null;

// A review asked for from a document's three columns. A review opens in the
// three columns too, as every page does (web-viewer.js, reviewLayout), but it
// is rendered before it is shown, and the document's view is left now: the
// terminal keeps the columns' width meanwhile (terminal-dock.js,
// expectView). From another review's columns the view stays up and nothing
// is given back.
const REVIEW_RENDER_WAIT_MS = 8000;
function leaveColumnsForReview() {
  let fromDocument = false;
  try { fromDocument = !!(markdownViewer && markdownViewer.isColumnView && markdownViewer.isColumnView()); } catch {}
  if (fromDocument) terminalDock.expectView(REVIEW_RENDER_WAIT_MS);
}

// review:// handler: render the package, open the rendered page, and feed any
// structural issues back to the agent (the auto-correction loop).
// A review card's document, its name and lines one link (web-viewer-
// preload.js, bindDocLinks): it opens in the combined view on those lines,
// as a click on a path and its line in the terminal does. The card names
// it from the repository's root, which is where the package lives under
// (reviewRepoOf in main.js).
async function openReviewDoc({ path: relPath, line, endLine } = {}) {
  let pkgPath = '';
  try { pkgPath = decodeURIComponent(String(openReviewUrl || '').replace(/^review:\/\//i, '')).trim(); } catch {}
  const rel = String(relPath || '').replace(/^\/+/, '');
  if (!pkgPath || !rel || !MARKDOWN_EXTENSIONS.test(rel)) return false;
  const repo = pkgPath.includes('/.git/') ? pkgPath.split('/.git/')[0] : pkgPath.replace(/\/[^/]*$/, '');
  const filePath = `${repo}/${rel}`;
  // Asked beside the open: is the file on disk the version the review shows?
  const asked = window.pty.reviewDocState
    ? Promise.resolve(window.pty.reviewDocState(pkgPath, rel)).catch(() => null)
    : Promise.resolve(null);
  const opened = await getMarkdownViewer().open({
    filePath,
    line: Number.isFinite(line) ? line : undefined,
    endLine: Number.isFinite(endLine) ? endLine : undefined,
    view: 'column',
  });
  if (opened) { closeWebViewer(); recordViewer('md', filePath); }
  const notice = reviewDocNotice(await asked);
  if (opened && notice) getMarkdownViewer().setNotice(notice, { filePath });
  return opened;
}

// What the document opened from a review's card says when the file is not
// the version the review shows (main.js, review-doc-state): why, and that
// the card's lines may not be the ones on the screen.
function reviewDocNotice(docState) {
  if (!docState || !docState.ok || !docState.changed) return '';
  const why = [];
  if (docState.uncommitted) why.push('it has uncommitted changes');
  if (docState.later) why.push(docState.headHasTip ? 'later commits changed it' : 'it differs on the branch you\'re on');
  return `Not the reviewed version: ${why.join(' and ') || 'it has changed'}, so the lines may differ`;
}

async function renderAndOpenReview(reviewUrl) {
  let pkgPath = '';
  try { pkgPath = decodeURIComponent(reviewUrl.replace(/^review:\/\//i, '')).trim(); } catch {}
  if (!pkgPath) { showToast('review:// link has no package path'); return false; }
  showToast('Rendering review…');
  let res;
  try {
    res = await window.pty.renderReviewPackage(pkgPath);
  } catch (err) {
    console.warn('[review] render failed', err);
    showToast('Render failed', { variant: 'error' });
    return false;
  }
  // Always open the viewer — even an unusable package (base: or missing scope)
  // opens to a red error page that says the agent's been notified, and that page
  // re-renders itself into the real review once they fix it. So a rejected link is
  // never a dead end the user has to re-click. The auto-refresh watch
  // (startReviewSync in main) is already running for this package; when the agent
  // repairs it the open view reloads in place and flashes. (Dirty / commit
  // mismatch never rejects — it opens a normal review carrying a live banner.)
  let opened = false;
  if (res && res.htmlPath) {
    try {
      const u = await window.pty.resolveFileUrl(res.htmlPath);
      if (u && u.success && u.url) opened = getWebViewer().open(u.url, { review: true });
    } catch (err) {
      console.warn('[review] open failed', err);
    }
  }
  if (opened) openReviewUrl = reviewUrl;
  // A review that rendered is the one asked for last, and its Python has the
  // package: an offer still up has nothing left to do.
  if (res && res.ok) takeDownReviewDepOffer();
  // Never auto-prompt the agent — any problem surfaces as an in-page banner with a
  // Notify button (the scope-error page, the out-of-date and directive-errors banners),
  // pinged only on click. A missing markdown-it-py has no page to carry it, so
  // its offer stands under the chrome bar instead of the error toast.
  if (res && res.missingDep) {
    offerReviewDep(reviewUrl, pkgPath, res.missingDep);
  } else if (res && res.reject) {
    showToast('Review needs a fix — see the banner');
  } else if (!res || !res.ok) {
    showToast((res && res.error) || 'Render failed', { variant: 'error' });
  } else {
    showToast('Review opened');
  }
  return opened;
}

// The review's render needs markdown-it-py for the Python main runs it with:
// when that is what failed, offer to have the agent install it, and open the
// review once it is in (review-dep-offer.js). One offer at a time, for the
// review asked for last.
let reviewDepOffer = null;
function takeDownReviewDepOffer() {
  if (!reviewDepOffer) return;
  reviewDepOffer.remove();
  reviewDepOffer = null;
}
function offerReviewDep(reviewUrl, pkgPath, { python, prompt } = {}) {
  takeDownReviewDepOffer();
  const offer = offerReviewDepInstall({
    python,
    prompt,
    top: NOTICE_TOP,
    requestInstall: () => window.pty.reviewDepInstall(pkgPath),
    depState: () => window.pty.reviewDepState(pkgPath),
    canOpen: () => !userIsTyping(),
    recede: () => {
      for (const viewer of [webViewer, markdownViewer]) {
        try { if (viewer && viewer.isOpen() && viewer.recede) viewer.recede(); } catch {}
      }
    },
    openLink: (url) => openHttpUrl(url, 'review-dep'),
    onError: (message) => showToast(message, { variant: 'error' }),
    onInstalled: () => {
      if (reviewDepOffer === offer) reviewDepOffer = null;
      openUrlFromTerminal(reviewUrl, 'review-dep', false);
    },
  });
  reviewDepOffer = offer;
}

// Raw PTY capture is the durable source for full-screen TUIs: alternate buffers
// have no scrollback and repaint old rows away. The accumulator carries chunk
// boundaries, removes terminal control styling, retains OSC 8 URL targets, and
// records every individual URL/markdown candidate rather than one per type.
const streamViewerCandidates = new ViewerStreamAccumulator({ limit: 100 });
// url → the copies of the link the terminal buffer is known to hold, one
// xterm marker per copy (a marker follows its line as output scrolls and is
// disposed when the line is trimmed); null: sighted, not yet surveyed. A first
// sighting auto-opens; a LATER sighting is either the agent deliberately
// printing the link again (the "look at this" ping) or a TUI repainting bytes
// already on screen — told apart by surveyReviewSightings.
const reviewSightings = new Map();
// Sightings waiting for a survey.
const pendingReviewSurveys = new Set();
// Conversation docs already sighted. Only a doc's first sighting is a handoff:
// agents name their docs again in passing, so a later mention moves nothing.
const conversationSightings = new Set();

// Main's word on whether output now answers a turn the user started here
// (setViewerAutoOpenArmed): a CLI reprinting a resumed conversation is not.
let viewerAutoOpenArmed = false;
if (typeof window.pty.onViewerAutoOpen === 'function') {
  window.pty.onViewerAutoOpen((armed) => { viewerAutoOpenArmed = !!armed; });
}

function captureViewerCandidates(data) {
  const captured = streamViewerCandidates.push(data);
  const handoffs = [];
  for (const entry of captured) {
    viewerValidationMemory.observe(entry);
    if (entry.rendererWrapped) {
      forgetRendererWrappedViewerValidation(entry);
      void ensureRendererWrappedViewerValidation(entry).promise;
    }
    if (entry.kind === 'md' && isConversationDocPath(entry.key)) {
      if (conversationSightings.has(entry.key)) continue;
      conversationSightings.add(entry.key);
      if (viewerAutoOpenArmed) handoffs.push(entry);
      continue;
    }
    if (entry.kind !== 'review' || !looksLikeRealViewerUrl(entry.key)) continue;
    pendingReviewSurveys.add(entry.key);
    if (Date.now() - gridResizedAt < RESIZE_REPAINT_MS) resizeRepaintSightings.add(entry.key);
    if (reviewSightings.has(entry.key)) continue;
    reviewSightings.set(entry.key, null);
    // First sighting captures the reviewed branch and auto-opens a real package.
    try { window.pty.captureReviewBranch(entry.key); } catch {}
    if (viewerAutoOpenArmed) handoffs.push(entry);
  }
  // The accumulator reports a chunk's candidates newest first; handoffs open
  // in the order they were printed, so the first of a burst is the one shown.
  for (const entry of handoffs.reverse()) queueHandoffOpen(entry);
}

// A sighting is bytes in the stream; whether they are a new copy of the link
// or a redraw of one shows in the terminal buffer, which exists only once
// xterm has parsed them. So the survey waits: a beat after the last sighting
// (a screen repainting every frame coalesces into one survey), then queued
// behind the parser through an empty write, so a repaint whose erase and
// rewrite landed in separate PTY chunks is surveyed whole. Frozen output is
// not yet written; unfreezing writes it and schedules the survey then.
const REVIEW_SURVEY_SETTLE_MS = 1000;
// How far up the buffer a survey reads. A repaint redraws the screen and a new
// print lands at the cursor, so everything that moves is within a few screens
// of the bottom; a copy above that only ever leaves, by trimming, which
// disposes its marker. Reading the whole scrollback would stall the renderer
// for hundreds of milliseconds at its 100k-line cap.
const REVIEW_SURVEY_ROWS = 2000;
let reviewSurveyTimer = null;
function scheduleReviewSurvey() {
  if (!pendingReviewSurveys.size || terminalOutputFrozen) return;
  if (reviewSurveyTimer) clearTimeout(reviewSurveyTimer);
  reviewSurveyTimer = setTimeout(() => {
    reviewSurveyTimer = null;
    try { terminal.write('', surveyReviewSightings); } catch {}
  }, REVIEW_SURVEY_SETTLE_MS);
}
// Match each link's copies in the window against its markers. A copy on its
// marker's row is the same copy; a marker whose row is gone or holds the link
// no more is a copy lost; a copy on a row without a marker is new. More new
// than lost means the agent printed the link again — a repaint only moves
// copies (one lost, one new) or redraws them in place (neither), except one
// that answers a change of the grid's size (RESIZE_REPAINT_MS, below).
function surveyReviewSightings() {
  const buffer = terminal.buffer.active;
  // Markers live on the normal buffer: a TUI on the alternate screen is
  // surveyed once the normal buffer is back (the next chunk reschedules).
  if (buffer.type === 'alternate') return;
  const keys = [...pendingReviewSurveys];
  pendingReviewSurveys.clear();
  const start = Math.max(0, buffer.length - REVIEW_SURVEY_ROWS);
  const foundRows = new Map(); // key → the row of each copy, one entry per copy
  for (const { entry, row } of collectBufferViewerMatchRows(buffer, start)) {
    if (entry.kind !== 'review' || !keys.includes(entry.key)) continue;
    if (!foundRows.has(entry.key)) foundRows.set(entry.key, []);
    foundRows.get(entry.key).push(row);
  }
  for (const key of keys) {
    const repaint = resizeRepaintSightings.delete(key);
    if (!reviewSightings.has(key)) continue;
    const known = reviewSightings.get(key);
    const rows = foundRows.get(key) || [];
    const kept = [];
    let lost = 0;
    for (const marker of known || []) {
      if (marker.isDisposed) { lost++; continue; }
      if (marker.line < start) { kept.push(marker); continue; }
      const at = rows.indexOf(marker.line);
      if (at !== -1) { rows.splice(at, 1); kept.push(marker); continue; }
      lost++;
      marker.dispose();
    }
    for (const row of rows) {
      const marker = terminal.registerMarker(row - buffer.baseY - buffer.cursorY);
      if (marker) kept.push(marker);
    }
    reviewSightings.set(key, kept);
    if (known !== null && !repaint && rows.length > lost) maybeRevealReprintedReview(key);
  }
}

// A repaint that answers a change of the grid's size can add a copy. The
// CLI repaints its screen while the terminal re-wraps the rows above, and
// where the two disagree a stale copy of part of the screen stays in the
// scrollback (terminal-dock.js; md-editing-design.md has the measurements):
// a link on the screen among long lines comes out of a resize with a copy
// more. The three columns change the width on the way in and out, so
// leaving them for the terminal would bring the review straight back up.
// A sighting in output that arrives within RESIZE_REPAINT_MS of a resize is
// taken as the CLI's answer to it: its survey records the copies it finds
// and reveals nothing. The CLI answers in about a tenth of that. The cost is
// a deliberate re-print that lands in the window (or in the same survey as
// such a sighting), which goes unrevealed, with its link still clickable.
const RESIZE_REPAINT_MS = 1500;
let gridResizedAt = -Infinity;
const resizeRepaintSightings = new Set();
function noteGridResized() { gridResizedAt = Date.now(); }

// An agent's handoff opens on its own, so the user needn't click it: a
// review:// link (produce-review's) or a conversation doc's path
// (continue-in-doc's), on its FIRST sighting, in output answering the user's
// turn (the capture site checks both and filters example links; a review
// link's later sightings are surveyed, and a new copy goes to
// maybeRevealReprintedReview). It never
// replaces a viewer already up, open or rolled up, and never lands while the
// user is typing (viewer-band.js): either way a toast says it arrived, and the
// printed link stays clickable. A path that does not exist is skipped
// silently, never popped or toasted (the "md path is not valid" corner case).
// One at a time, each waiting for the last to open, so a burst of conversation
// paths opens the first and toasts the rest.
let handoffQueue = Promise.resolve();
function queueHandoffOpen(entry) {
  handoffQueue = handoffQueue.then(() => openHandoff(entry)).catch(() => {});
}
async function openHandoff(entry) {
  const resolved = await resolveViewerEntry(entry);
  if (!resolved) return;
  if (anyViewerOpen() || userIsTyping()) {
    noteSkippedHandoff(entry.kind);
    return;
  }
  await openViewerFromHistory(entry, resolved.openKey);
}

// Handoffs that arrived without opening, counted over a beat so a burst of
// doc paths reads as one toast.
const skippedHandoffs = { review: 0, md: 0 };
let skippedHandoffTimer = null;
function noteSkippedHandoff(kind) {
  skippedHandoffs[kind === 'review' ? 'review' : 'md'] += 1;
  if (skippedHandoffTimer) return;
  skippedHandoffTimer = setTimeout(() => {
    skippedHandoffTimer = null;
    const { review, md } = skippedHandoffs;
    skippedHandoffs.review = 0;
    skippedHandoffs.md = 0;
    const parts = [];
    if (review) parts.push(review === 1 ? 'a review' : `${review} reviews`);
    if (md) parts.push(md === 1 ? 'a doc' : `${md} docs`);
    showToast(`Agent posted ${parts.join(' and ')} — click ${review + md === 1 ? 'the link' : 'a link'} to open`);
  }, 400);
}

// A review:// printed AGAIN is the agent's explicit "look at this" ping, which
// also overrides a manual roll-up. It reveals the current review from its rolled-up
// handle, or re-opens it after a ✕. Repaint noise is the hazard: a TUI re-emitting
// bytes already on screen is byte-identical to a deliberate re-print, and
// repaints come in every shape — a full-screen TUI redrawing each frame, an
// inline CLI resetting its viewport when its output shrinks or the window
// resizes, a keystroke redrawing the input line. What separates the two is the
// terminal buffer: a repaint rewrites rows the buffer already has, a re-print
// adds one, so only a sighting that adds a copy of the link
// (surveyReviewSightings) reaches here. The actions are idempotent — revealing
// an open band and re-opening the current review are no-ops — and another
// viewer on stage stays untouched (the link in the terminal remains clickable).
// Like the first sighting, it moves the band only in output answering the
// user's turn, and never while they type (a toast instead).
async function maybeRevealReprintedReview(url) {
  if (!viewerAutoOpenArmed) return;
  if (userIsTyping()) { noteSkippedHandoff('review'); return; }
  if (openReviewUrl === url && webViewer && webViewer.isOpen()) {
    webViewer.show();
    return;
  }
  if (anyViewerOpen()) return;
  if (!(await resolveViewerEntry({ kind: 'review', key: url }))) return;
  openUrlFromTerminal(url, 'auto', false);
}

// Skip only obvious *example* links — an agent or doc writing "review://abc" as
// an illustration, not a real package. No filesystem check: a real review
// package is just an absolute path ending in .md; http(s) opens as-is. A
// file:// URL must name a document (extension after the last slash): bare
// hosts and directories never render as a page, and prose *mentioning* such
// URLs (a terminal conversation about this very filter, say) would otherwise
// seed the viewer selector.
function looksLikeRealViewerUrl(url) {
  if (/^review:\/\//i.test(url)) {
    const p = url.replace(/^review:\/\//i, '');
    return /^\//.test(p) && /\.md$/i.test(p);
  }
  if (/^file:\/\//i.test(url)) {
    const path = url.replace(/^file:\/\/[^/]*/i, '').replace(/[?#].*$/, '');
    return /\/[^/]+\.[a-z0-9]{1,8}$/i.test(path);
  }
  return true;
}

// Merge every available source before each navigation. Raw stream history keeps
// alt-screen output after repaint; rendered normal scrollback recovers text that
// search/click can see but raw extraction missed; the live alternate buffer adds
// its current frame. Exact identity de-duplication keeps one stable cursor entry.
async function collectDiscoveredViewerCandidates() {
  const combined = [];
  const add = (entry) => {
    if (!entry || !looksLikeRealViewerUrl(entry.key) || viewerValidationMemory.isRejected(entry)) return;
    if (!combined.some((existing) => sameViewer(existing, entry))) combined.push(entry);
  };

  for (const entry of streamViewerCandidates.entries()) add(entry);
  const active = terminal && terminal.buffer && terminal.buffer.active;
  const normal = terminal && terminal.buffer && (terminal.buffer.normal || active);
  if (normal) for (const entry of collectBufferViewerCandidates(normal)) add(entry);
  if (active && active !== normal) {
    for (const entry of collectBufferViewerCandidates(active)) add(entry);
  }
  const accepted = await Promise.all(combined.map(async (entry) => {
    if (!entry.rendererWrapped) return entry;
    const validation = ensureRendererWrappedViewerValidation(entry);
    return await validation.promise ? entry : null;
  }));
  return accepted.filter(Boolean);
}

// Local candidates must exist. Return the concrete open key for relative md
// paths; remote http(s) URLs are syntactically openable without a cheap probe.
// An ambiguous md name resolves to the same top choice the click chooser lists
// first (repo copy before siblings); the selector and click paths surface the
// chooser instead.
async function resolveViewerEntry(entry) {
  if (!entry) return null;
  if (entry.kind === 'md') {
    try {
      const r = await window.pty.statMarkdownFile(entry.key);
      if (r && r.success && r.path) return { entry, openKey: r.path };
    } catch {}
    return null;
  }
  // Any other file resolves the way its click does.
  if (entry.kind === 'file') {
    try {
      const r = await window.pty.resolveFileUrl(entry.key);
      if (r && r.success) return { entry, openKey: entry.key };
    } catch {}
    return null;
  }
  if (entry.kind === 'review') {
    let packagePath = '';
    try { packagePath = decodeURIComponent(entry.key.replace(/^review:\/\//i, '')).trim(); } catch {}
    if (!packagePath) return null;
    try {
      return await window.pty.reviewPackageExists(packagePath) ? { entry, openKey: entry.key } : null;
    } catch {
      return null;
    }
  }
  if (entry.kind === 'url' && /^file:\/\//i.test(entry.key)) {
    const path = viewerFileUrlToPath(entry.key);
    if (!path) return null;
    try {
      return await window.pty.viewerFileExists(path) ? { entry, openKey: entry.key } : null;
    } catch {
      return null;
    }
  }
  return { entry, openKey: entry.key };
}

// Renderer-wrapped local targets are intentionally provisional until the same
// resolver used by history/navigation confirms the joined file. One cached
// verdict drives collection, decoration, and hit testing; an invalid join never
// falls through to opening either visible fragment.
const rendererWrappedViewerValidation = new Map();

function rendererWrappedViewerIdentity(entry) {
  return entry ? `${entry.kind}\0${entry.key}` : '';
}

function forgetRendererWrappedViewerValidation(entry) {
  const identity = rendererWrappedViewerIdentity(entry);
  if (identity) rendererWrappedViewerValidation.delete(identity);
}

function ensureRendererWrappedViewerValidation(entry) {
  const identity = rendererWrappedViewerIdentity(entry);
  const existing = rendererWrappedViewerValidation.get(identity);
  if (existing) return existing;

  const state = { status: 'pending', resolved: null, promise: null };
  state.promise = resolveViewerEntry(entry)
    .then((resolved) => {
      state.resolved = resolved;
      state.status = resolved ? 'valid' : 'invalid';
      if (isAlternateBufferActive()) altBufferDirty = true;
      scheduleDecorationProcessing();
      return resolved;
    })
    .catch(() => {
      state.status = 'invalid';
      if (isAlternateBufferActive()) altBufferDirty = true;
      scheduleDecorationProcessing();
      return null;
    });
  rendererWrappedViewerValidation.set(identity, state);
  return state;
}

function purgeViewerEntry(entry) {
  viewerValidationMemory.reject(entry);
  viewerHistory.remove(entry);
  if (typeof streamViewerCandidates.remove === 'function') streamViewerCandidates.remove(entry);
}

// Re-open from the list with the same destination as a plain terminal click.
// In-app opens move to the top of the viewed tier; external links leave the
// current viewer alone. A row found on disk is recorded the same way: opened
// once, it is a known row from then on.
async function openViewerFromHistory(entry, openKey) {
  if (!entry) return false;
  // A printed name can resolve to a review package, which only the review flow
  // renders: it opens, and is recorded, as that review, the way a click does.
  const mdPath = entry.kind === 'md' ? (openKey || entry.key) : '';
  if (mdPath.startsWith('/') && isReviewPackagePath(mdPath)) {
    return openViewerFromHistory({ kind: 'review', key: `review://${mdPath}` });
  }
  if (entry.kind === 'md') {
    closeWebViewer();
    const opened = await getMarkdownViewer().open({ filePath: openKey || entry.key });
    if (!opened) return false;
  } else if (entry.kind === 'review') {
    leaveColumnsForReview();
    closeMarkdownViewer();
    if (!(await renderAndOpenReview(entry.key))) return false;
  } else {
    const external = urlClickWantsExternal(entry.key);
    const opened = await Promise.resolve(
      openUrlFromTerminal(entry.key, 'recent', external, { recordHistory: false })
    );
    if (!opened) return false;
    if (external) return true;
  }
  viewerHistory.record({ kind: entry.kind, key: entry.key });
  return true;
}

// Open the most recently printed candidate that still resolves, stepping to an
// older one whenever an entry turns out to be gone. Reached only through the
// open-recent channel: no chord sends it, the e2e harness does to put the link
// it just echoed on screen.
async function openRecentViewer() {
  const current = viewerHistory.current;
  const candidates = (await collectDiscoveredViewerCandidates())
    .filter((candidate) => !sameViewer(candidate, current));
  for (const candidate of candidates) {
    const resolved = await resolveViewerEntry(candidate);
    if (!resolved) { purgeViewerEntry(candidate); continue; }
    if (!(await openViewerFromHistory(candidate, resolved.openKey))) {
      purgeViewerEntry(candidate);
      continue;
    }
    return;
  }
  showToast(current ? 'No older viewer' : 'No viewer to open');
}

// Serialize repeated opens so a slow filesystem check cannot make two of them
// race from the same cursor position.
let viewerNavigationQueue = Promise.resolve();
function queueRecentViewerOpen() {
  viewerNavigationQueue = viewerNavigationQueue
    .then(() => openRecentViewer())
    .catch((error) => console.warn('[viewer-history] open failed', error));
}

// Viewer selector (Cmd/Ctrl+Shift+U) — the merged candidate list as a filterable
// overlay: type any fragment of the URL/path to open it. It opens with an
// empty list too: three typed characters search the disk for anything the
// band renders (a file the session never printed, or one a resume's reprint
// left behind), so there is always something to type at.
let activeViewerSelector = null;
let viewerSelectorOpening = false;
let viewerSelectorRequest = 0;
function closeViewerSelector() {
  if (!activeViewerSelector && !viewerSelectorOpening) return;
  viewerSelectorOpening = false;
  viewerSelectorRequest++;
  try { if (activeViewerSelector) activeViewerSelector.destroy(); } catch {}
  activeViewerSelector = null;
  // Hand keyboard focus back to the terminal, matching the sessions picker.
  focusAfterModal(viewerSelectorFocusBefore);
  viewerSelectorFocusBefore = null;
}

// The viewer whose view fills the window: the web viewer while a review is
// in its three columns, otherwise the md viewer, whose views are a
// document's column and a table alone. Both answer isColumnView,
// focusFullView, getSearchHost, toggle and withdraw.
function viewOverWindow() {
  try { if (webViewer && webViewer.isColumnView && webViewer.isColumnView()) return webViewer; } catch {}
  return markdownViewer || null;
}

// A modal drawn over the window has closed: the keyboard is the terminal's.
// Over a view that fills the window (the three columns) it goes back to
// whichever of the two had it, the terminal beside the column or the
// document; the terminal at home is under the view.
let viewerSelectorFocusBefore = null;
function focusAfterModal(before) {
  const over = viewOverWindow();
  if (document.querySelector('.at-fullscreen-surface') && over
      && !(terminalDock.isDocked() && (!before || terminalDock.owns(before)))) {
    try { over.focusFullView(); } catch {}
    return;
  }
  try { terminal.focus(); } catch {}
}

async function toggleViewerSelector() {
  if (activeViewerSelector || viewerSelectorOpening) { closeViewerSelector(); return; }
  viewerSelectorFocusBefore = document.activeElement;
  viewerSelectorOpening = true;
  const request = ++viewerSelectorRequest;
  const discovered = await collectDiscoveredViewerCandidates();
  if (!viewerSelectorOpening || request !== viewerSelectorRequest) return;
  viewerSelectorOpening = false;
  viewerHistory.merge(discovered);
  const entries = viewerHistory.entries();
  activeViewerSelector = createViewerSelector({
    entries,
    current: viewerHistory.current,
    startDiskSearch: (payload) => window.pty.startViewerDiskSearch(payload),
    cancelDiskSearch: (requestId) => window.pty.cancelViewerDiskSearch(requestId),
    onPick: (entry) => {
      closeViewerSelector();
      viewerNavigationQueue = viewerNavigationQueue
        .then(() => openViewerSelection(entry))
        .catch((error) => console.warn('[viewer-selector] open failed', error));
    },
    onRemove: (entry) => { purgeViewerEntry(entry); },
    onClose: () => { closeViewerSelector(); },
  });
}

// A dead entry is purged and reported, never silently skipped — the user picked
// this entry, so there is no "next" candidate to fall through to.
//
// An md pick is an explicit gesture, so it gets the click path's ambiguity
// treatment: a bare name with several same-named files surfaces the chooser
// instead of silently opening the resolver's top choice. Dismissing the chooser
// neither purges nor toasts — the user saw the matches and declined.
async function openViewerSelection(entry) {
  // A disk row for a file the band renders (image, video, audio, pdf, html):
  // the file route resolves it to a file:// URL and records it, the way a
  // click on it in the terminal would.
  if (entry.kind === 'file') {
    if (await openFileInViewerBand(entry.key)) return;
    showToast(`Couldn't open ${entry.key}`, { variant: 'error' });
    return;
  }
  if (entry.kind === 'md') {
    const choice = await window.pty.resolveMarkdownChoices(entry.key);
    if (choice && (choice.path || Array.isArray(choice.choices))) {
      let openKey = choice.path;
      if (!openKey) {
        openKey = await showPathChooser(choice.choices);
        if (!openKey) return;
      }
      if (await openViewerFromHistory(entry, openKey)) return;
    }
    purgeViewerEntry(entry);
    showToast(`Couldn't locate ${entry.key}`, { variant: 'error' });
    return;
  }
  const resolved = await resolveViewerEntry(entry);
  if (resolved && await openViewerFromHistory(entry, resolved.openKey)) return;
  purgeViewerEntry(entry);
  showToast('Viewer target is gone', { variant: 'error' });
}

// Whichever band is up — open or rolled up — since both size chords act on it.
function bandOwningViewer() {
  try { if (webViewer && webViewer.isOpen && webViewer.isOpen()) return webViewer; } catch {}
  try { if (markdownViewer && markdownViewer.isOpen && markdownViewer.isOpen()) return markdownViewer; } catch {}
  return null;
}

// Band chords: Cmd/Ctrl+Shift+O toggles the band shown/hidden, and shown is
// the viewer's first view, the three columns where it has them. ...+I is the
// band's own page, the two columns: at the split, and from the split at
// full, as a modifier-click on a bar is (viewer-band.js, toggleFullSize). Either chord
// with no viewer at all opens the selector, so the whole cluster gets you a
// viewer from nothing.
function toggleViewerVisibility() {
  const viewer = bandOwningViewer();
  if (!viewer) { toggleViewerSelector(); return; }
  try { viewer.toggle(); } catch {}
}

function toggleViewerFullSize() {
  const viewer = bandOwningViewer();
  if (!viewer) { toggleViewerSelector(); return; }
  try { viewer.toggleFullSize(); } catch {}
}

// Single entry point for every chord source (main window and webview guest).
function handleViewerShortcut(action) {
  if (document.querySelector('.at-fullscreen-surface')) {
    // The three columns have the terminal beside the document (or the
    // review), both on screen: the chord that elsewhere shows one or the
    // other moves the keyboard from one to the other. On a screen with no
    // room for the terminal beside it the column is all there is, and the
    // chord goes to the terminal as it does from the pages; the next one
    // comes back to the column (markdown-viewer.js and web-viewer.js,
    // resumeColumn).
    const over = viewOverWindow();
    if (action === 'toggle' && terminalDock.isDocked()) {
      if (terminalDock.hasFocus()) { try { over && over.focusFullView(); } catch {} }
      else terminalDock.focus();
    } else if (action === 'toggle' && over && over.isColumnView()) {
      try { over.toggle(); } catch {}
    } else if (action === 'size' && over) {
      // The size chord is the split, as a modifier-click on the view's bar
      // is: from the three columns, a table alone, an image expanded.
      try { over.toggleFullSize(); } catch {}
    } else if (action === 'selector' && over && over.isColumnView()) {
      // The selector is drawn over the column (top-layer.js), and what is
      // picked opens in it.
      toggleViewerSelector();
    }
    return;
  }
  if (action === 'selector') { toggleViewerSelector(); return; }
  if (action === 'toggle') { toggleViewerVisibility(); return; }
  if (action === 'size') { toggleViewerFullSize(); return; }
}

// Open-the-most-recent channel: no chord sends it, but the e2e harness does.
window.pty.onOpenRecentViewerUrl(() => { queueRecentViewerOpen(); });
// The window's own full screen, as main reports it, for a view that takes the
// screen (src/full-view.js): once at the start, then as each animation ends.
{
  const announce = (fullscreen) => window.dispatchEvent(
    new CustomEvent('at-window-fullscreen', { detail: { fullscreen: !!fullscreen } }),
  );
  window.pty.onWindowFullScreen(announce);
  window.pty.isWindowFullScreen().then(announce, () => {});
}
// A batch went to the prompt unsubmitted (any surface): the user types there
// next, so the same withdraw as typing — viewers roll up, terminal focused.
if (typeof window.pty.onToPrompt === 'function') {
  window.pty.onToPrompt(() => {
    withdrawViewersOnInput();
    try { terminal.focus(); } catch {}
  });
}
// Main asks before that paste: it cannot see the screen, and whether the
// composer holds text decides if the batch starts on a new line.
window.promptHoldsInput = () => promptHoldsInput(terminal);
if (typeof window.pty.onViewerShortcut === 'function') {
  window.pty.onViewerShortcut((action) => { handleViewerShortcut(action); });
}

// Cmd/Ctrl+Shift+N: the handoff pill covers the gap until the new instance's
// window appears; a reported failure replaces it with a sticky error toast.
// The pill names the directory the new window's shell starts in (the
// established session cwd, or this window's original launch cwd before its
// first prompt); the new window's picker then shows the same directory on its
// start-new row.
if (typeof window.pty.onNewInstanceLaunching === 'function') {
  window.pty.onNewInstanceLaunching((cwd, why) => {
    const starting = cwd ? `Starting new AgentTerm in ${cwd}…` : 'Starting new AgentTerm…';
    showHandoffPill(why ? `${why} ${starting}` : starting, 20000);
  });
}
// An OS handoff gets the same pill; a failed one is taken down (null) before
// its caller reports the error.
if (typeof window.pty.onOsHandoff === 'function') {
  window.pty.onOsHandoff((label) => {
    if (label) showHandoffPill(label, 10000);
    else dismissHandoffPill();
  });
}
if (typeof window.pty.onNewInstanceLaunchFailed === 'function') {
  window.pty.onNewInstanceLaunchFailed((message) => {
    releaseRestartButton();
    dismissHandoffPill();
    showToast('New AgentTerm failed to start: ' + (message || 'unknown error'), { variant: 'error' });
  });
}
if (typeof window.pty.onNotice === 'function') {
  window.pty.onNotice((message) => { if (message) showToast(message); });
}
// This window came back from hiding on code older than the checkout. A notice
// strip under the chrome bar, until dismissed: it can arrive while the user is
// looking elsewhere. Its button restarts the session on the new code: a new
// window opens and resumes it, and this one closes once that window is up, so
// the button waits meanwhile and comes back if the restart does not happen.
const RESTART_LABEL = 'Restart on the new code';
let restartButton = null;
function releaseRestartButton() {
  if (!restartButton) return;
  restartButton.disabled = false;
  restartButton.textContent = RESTART_LABEL;
  restartButton = null;
}
window.pty.onOlderCodeNotice(() => {
  showNotice("AgentTerm's code changed since this window started. "
    + 'Restarting closes this window and resumes its session in a new one.',
  {
    top: NOTICE_TOP,
    action: {
      label: RESTART_LABEL,
      onClick: async (button) => {
        if (button.disabled) return;
        button.disabled = true;
        button.textContent = 'Restarting…';
        restartButton = button;
        let result = null;
        try { result = await window.pty.restartOnCurrentCode(); } catch {}
        if (result && result.ok) return;
        releaseRestartButton();
        showToast((result && result.reason) || 'Could not restart this window.', { variant: 'warn' });
      },
    },
  });
});
window.pty.onRestartCancelled((message) => {
  releaseRestartButton();
  dismissHandoffPill();
  if (message) showToast(message, { variant: 'warn' });
});

// Auto-refresh: main re-rendered the open review (its package or the source
// under it changed) → reload the viewer so the update shows, with comments
// re-anchored across it. Unseen updates keep the handle highlighted until
// displayed.
if (window.pty && typeof window.pty.onReviewRerendered === 'function') {
  // A package change is the agent's new content: the band comes up full once
  // the agent is through (web-viewer.js agentWrote). The agent's work on the
  // source reloads the page where the band is.
  window.pty.onReviewRerendered(({ reload, agent, waiting } = {}) => {
    try {
      if (!webViewer || !webViewer.isOpen || !webViewer.isOpen()) return;
      if (reload) webViewer.reload();
      if (agent) webViewer.agentWrote({ waiting });
    } catch {}
  });
}
// Main's re-render of the open review failed: the band keeps the last page
// that rendered, which would otherwise pass for current. Same copyable error
// toast as a failed open, one at a time, and the next render that works takes
// it down, since by then it would be the stale claim.
if (window.pty && typeof window.pty.onReviewRenderStatus === 'function') {
  let renderFailedToast = null;
  window.pty.onReviewRenderStatus(({ failed, error } = {}) => {
    if (renderFailedToast) { renderFailedToast.remove(); renderFailedToast = null; }
    if (!failed || !webViewer || !webViewer.isOpen || !webViewer.isOpen()) return;
    renderFailedToast = showToast(`Review didn't refresh; it shows the last render that worked.\n\n${error || 'Render failed'}`,
      { variant: 'error' });
  });
}
// Comments-only change (an agent reply, no source edit) → refresh the overlay IN PLACE so the
// reply surfaces and pulses, without a full reload (which would wipe the pulse baseline).
// While rolled up, pingRefresh flashes the handle. The agent's own words (its
// journal moved) are new content, which brings the band up full once the
// agent is through: a journal write that leaves no sent thread waiting is
// its last of the round.
if (window.pty && typeof window.pty.onReviewCommentsChanged === 'function') {
  window.pty.onReviewCommentsChanged(({ agent, waiting } = {}) => {
    try {
      if (!webViewer || !webViewer.isOpen || !webViewer.isOpen()) return;
      webViewer.pingRefresh();
      if (agent) webViewer.agentWrote({ waiting, final: !waiting });
    } catch {}
  });
}
// When a decoration action handles a press, xterm's OSC 8 activation for the
// same press (it fires on mouseup, after our mousedown) must be suppressed,
// or a URL that is both a visible match and an OSC 8 link opens twice.
let pressConsumedByDecoration = false;

function reportRendererDiagnostic(message) {
  try {
    if (window.pty && typeof window.pty.reportDiagnostic === 'function') {
      window.pty.reportDiagnostic(String(message).slice(0, 1000));
    }
  } catch {}
}

// xterm 6 honors synchronized output (DEC 2026). Codex's redraws can span PTY
// chunks; the renderer must hold the previous frame until the cursor has been
// restored and the update ends. Covered on DOM and WebGL by synchronized-output.mjs.
const terminal = new Terminal({
  cursorBlink: true,
  // Alt/Option-click is the search-everywhere chooser on decorations; xterm's
  // default (emit arrow keys to walk the prompt cursor to the click) would fire
  // on the same press.
  altClickMovesCursor: false,
  fontSize: 16,
  fontFamily: TERMINAL_FONT,
  scrollback: 100000,
  // Enables the overview ruler, where an unsent comment leaves a tick so the
  // scrollbar maps where it sits in the scrollback. Has to be set up front: the
  // width is part of the layout, so changing it later re-wraps the whole buffer.
  // The strip is transparent when nothing has marked it, which is most of the time.
  overviewRuler: { width: 10 },
  allowProposedApi: true, // Required for registerDecoration() and registerMarker()
  linkHandler: {
    activate: (_event, text) => {
      // xterm activates a link on the release of any button. The middle
      // button is the way to the end (terminal-mouse.js) and the right one
      // types the word, so only the primary opens it.
      if (_event && _event.button !== 0) return;
      if (pressConsumedByDecoration) {
        console.info(`[links] skipped osc8 (decoration handled this press): ${text}`);
        return;
      }
      openUrlFromTerminal(text, 'osc8', urlClickWantsExternal(text, _event));
    },
  },
  theme: TERMINAL_THEME,
});

// OSC 52 — the TUI-side "copy to clipboard" escape (e.g. copilot's own copy
// action). xterm.js ships no handler, so without this the CLI reports "Copied"
// while the host clipboard never changes. Write-only: '?' (clipboard read) is
// swallowed, never answered.
terminal.parser.registerOscHandler(52, (data) => {
  const payload = data.slice(data.indexOf(';') + 1);
  if (payload === '?') return true;
  try {
    const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
    const text = new TextDecoder().decode(bytes);
    if (text) navigator.clipboard.writeText(text);
  } catch {}
  return true;
});

const fitAddon = new FitAddon();
terminal.loadAddon(fitAddon);

const container = document.getElementById('terminal');
terminal.open(container);
const screenElement = document.querySelector('.xterm-screen');

// WebGL atlas corruption (yellow garbage chars mid-text) is a long-tail
// unresolved class of bugs on macOS — see xterm.js #3357/#4665/#3303 and
// VS Code #69665/#174399. Triggers include sleep/wake, DPR shifts, and
// ANGLE→Metal timing races we can't reach from JS. Released artifact is
// Windows-only (npm run dist:win), so skip WebGL on macOS and let xterm
// fall back to its DOM renderer — slower on huge redraws, zero atlas bugs.
let webglAddon = null;
if (window.pty.platform !== 'darwin') {
  try {
    webglAddon = new WebglAddon();
    webglAddon.onContextLoss(() => {
      reportRendererDiagnostic('webgl context-lost action=fallback-to-dom');
      webglAddon.dispose();
      webglAddon = null;
    });
    terminal.loadAddon(webglAddon);
  } catch (e) {
    reportRendererDiagnostic('webgl load-failed action=fallback-to-dom error=' +
      String(e && e.message ? e.message : e).replace(/[\r\n]+/g, ' ').slice(0, 240));
    console.warn('WebGL addon failed to load, falling back to DOM:', e);
  }

  // Defensive atlas resets for the platforms that keep WebGL. Cheap no-ops
  // when the addon isn't loaded.
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      if (webglAddon) webglAddon.clearTextureAtlas();
    });
  }
  if (window.matchMedia) {
    const watchDpr = () => {
      const mql = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      const onChange = () => {
        if (webglAddon) webglAddon.clearTextureAtlas();
        watchDpr();
      };
      mql.addEventListener('change', onChange, { once: true });
    };
    watchDpr();
  }
}

// Fit terminal to container
fitAddon.fit();

// The terminal beside the md viewer's column, and its size held while
// any full-screen view is up (src/terminal-dock.js).
const terminalDock = createTerminalDock({
  terminal,
  container,
  fit: () => fitAddon.fit(),
  // A viewer's band at full height covers the terminal whole.
  covered: () => !!document.querySelector('.vb-shell.open.vb-full'),
  fillsWindow: !!window.pty.viewsFillWindow,
  marks: (first, last) => dockMarksByRow(first, last),
  // The middle button over a side, as over the terminal.
  toEnd: () => terminalToEnd(),
  // A pill armed on a selection is put where its rows were; they are
  // somewhere else now. What counts the waiting comments and says the output
  // is held changes hands: the footer and the pill at home, the view's bar
  // beside its document.
  onDock: () => { try { hideTerminalSelectionCommentHint(); syncTerminalPauseNotice(); updateTerminalCommentFooter(); syncSidesForSearch(); } catch {} },
  onUndock: () => { try { hideTerminalSelectionCommentHint(); syncTerminalPauseNotice(); updateTerminalCommentFooter(); } catch {} },
});

// What the agent says under a thread's reference alone on a row is for the
// reader now (ref-line-light.js): beside a document or a review the dock
// shows the rows after it at full contrast. It stays lit across views, and
// goes faint when the reader is back in the page, in any view of it: a
// press or a key in a viewer's band (on the window for a document, from a
// review's own process: 'rv-input', pageInputInView). A wheel is reading
// and leaves it. What is the terminal's keeps it: the terminal at home, a
// side, the comment on its output, the search in it.
const refWatch = createRefLineWatch({ terminal });
const refLight = createRefLineLight({ terminal, watch: refWatch, onChange: (marker) => terminalDock.light(marker) });
refWatch.onChange(terminalPassagesChanged);
// What this window knows of its terminal, for a thread's reply that leads
// there (agent-journal.js, passageToCome): when the agent's work under way
// began, 0 when it is not at work, and when each thread's reference last
// reached the terminal, by its number. A view reads it when it draws a
// thread, and is told when either changes.
function terminalPassages() {
  return { workingSince: agentAtWork ? atWorkSince : 0, arrived: refWatch.arrivals() };
}
function terminalPassagesChanged() {
  try { if (markdownViewer) markdownViewer.terminalPassagesChanged(); } catch {}
  try { if (webViewer) webViewer.terminalPassagesChanged(); } catch {}
}
function readerInPage(e) {
  const target = e && e.target;
  if (!target || !target.closest || !target.closest('.vb-shell')) return;
  if (terminalDock.inSide(target)) return;
  if (target.closest('.terminal-comment-bubble')
    || (searchState.scope === 'terminal' && target.closest('#search-bar'))) return;
  refLight.clear();
}
window.addEventListener('pointerdown', readerInPage, true);
window.addEventListener('keydown', readerInPage, true);
// A press or a key in a review's page, which the window does not hear: the
// light goes, and the reference marked.
function pageInputInView() {
  refLight.clear();
  clearShownThreadRef();
}
// A search in the terminal from the view marks what it finds in the sides,
// which are awake while it is open.
function syncSidesForSearch() {
  if (searchState.isOpen && searchState.scope === 'terminal') terminalDock.wake('search');
  else terminalDock.rest('search');
}
// The band has moved: the terminal may be in sight again (its classes follow
// the announcement by a frame).
document.addEventListener('viewer-band-geometry', () => {
  setTimeout(() => terminalDock.settle(), 80);
});
// The grid follows its container, except under a full-screen view: the window
// is the view's then, and the grid is given back the container's size when
// the view has gone (terminalDock.release).
function fitTerminal() {
  if (terminalDock.isHeld() || panelHold.isTaken()) return;
  try { fitAddon.fit(); } catch {}
}

// The terminal in the Chrome panel (src/panel/page.js): its grid is the
// panel's until it comes back.
const panelCover = createPanelCover({ takeBack: () => window.pty.panelTakeBack() });
const panelHold = createPanelHold({
  terminal,
  send: (copy) => window.pty.panelCopy(copy),
  beforeTake: () => unfreezeTerminalOutput('panel'),
  onChange: (taken) => {
    panelCover.show(taken);
    if (!taken) { try { terminal.focus(); } catch {} }
  },
  refit: () => fitTerminal(),
  box: () => `${container.clientWidth}x${container.clientHeight}`,
  again: () => window.pty.panelAgain(),
});
window.pty.onPanelTake((take) => panelHold.take(take));
window.pty.onPanelReturned(() => panelHold.returned());
// As if typed here, so what listens to the terminal's input hears it.
window.pty.onPanelInput((data) => terminal.input(data, true));

// Start PTY with current dimensions
window.pty.start(terminal.cols, terminal.rows);

// The pty follows the grid, whatever re-fit it. A window resize is not the
// only thing that does: the launcher strip takes rows when it mounts and gives
// them back when it goes, with the window unchanged. A pty left at another
// size has the CLI (and ConPTY, on Windows) draw for a screen that is not
// there. Its scrolls land short, so the lines just written are painted over
// and stale rows stay at the bottom, until the next window resize.
terminal.onResize(({ cols, rows }) => {
  window.pty.resize(cols, rows);
  noteGridResized();
});

// Streaming buffer watcher: polls the active xterm buffer, pushes
// snapshots (or alt-screen flip events) to main via IPC. Quiet until
// main starts a run (first user prompt) — pre-run snapshots are
// dropped on the main side.
streamWatch.start(terminal);

// --- Freeze terminal output while commenting -------------------------------
// When output is streaming, pressing on the terminal pauses the local display so
// the text you want to comment on stops moving while you pick it. Incoming PTY
// data is buffered (never dropped) and flushed on resume; the hub stream upstream
// is untouched. Resume on Esc, right-click, a click of the pill, sending the
// comment(s), or typing into the shell.
let terminalOutputFrozen = false;
let lastTerminalOutputAt = 0;
const frozenTerminalChunks = [];
let frozenTerminalChars = 0;
let terminalFrozenAt = 0;
let terminalFreezeReason = '';
let terminalFreezeMouseMoves = 0;
let terminalFreezeLastHover = '';
let terminalWritePendingAt = 0;
let terminalWritePendingChars = 0;
let terminalFrozenPill = null;
const TERMINAL_LIVE_OUTPUT_MS = 1500;
// An accidental freeze — a stray press that paused the view but led to no
// commenting — resolves itself after a quiet stretch. Engagement (moving over the
// frozen frame, changing the selection, opening a comment) pushes it back; an
// open or queued comment disarms it entirely (you're mid-comment). Sending a
// comment already thaws, so this only backstops the do-nothing case.
//
// Beside a view's document a queued comment disarms it only while the reader
// stays with the terminal: one who has turned to the document (a press, a
// wheel or a key there) may read it for minutes with comments set aside,
// and the agent's output is not held from them for that
// (noteAttentionOnDocument).
let terminalFreezeIdleTimer = null;
let terminalAttentionElsewhere = false;
const TERMINAL_FREEZE_IDLE_MS = 4000;
// AgentTerm runs AI CLIs whose input box is pinned to the bottom of the screen —
// output streams *above* it, never into it. So a press in that bottom region is
// "back to the input," not "comment on output," and shouldn't pause the stream.
// The exempt zone hugs the input line (the cursor) but is never deeper than this
// many rows, so a cursor parked high mid-generation still only frees the strip
// where the box actually sits.
const TERMINAL_PROMPT_AREA_MAX_ROWS = 6;
// Nav keys xterm sends as ESC-prefixed sequences — the same shape as terminal-
// protocol replies, so onData's isAutoProtocol filter can't tell them apart and
// skips its thaw for both. Answering a running program (e.g. a codex permission
// prompt) is exactly arrow-key menu navigation, so a frozen view would move its
// highlight invisibly. A keydown IS genuine user input (a protocol reply never
// fires one), so we thaw on these keys from the key handler instead.
const TERMINAL_NAV_THAW_KEYS = new Set([
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown',
]);

function activeElementDiagnosticLabel() {
  const el = document.activeElement;
  if (!el) return 'none';
  const tag = String(el.tagName || 'unknown').toLowerCase();
  const id = el.id ? '#' + String(el.id).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) : '';
  const classes = typeof el.className === 'string'
    ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 3).join('.')
    : '';
  return tag + id + (classes ? '.' + classes : '');
}

// Four cheap clock checks per second, no steady-state logging. Backgrounded
// windows are excluded because Chromium intentionally throttles their timers.
// A recovered delay of 500ms+ catches the user's 1–few-second typing pauses,
// below Electron's much coarser BrowserWindow "unresponsive" threshold.
const RENDERER_LOOP_SAMPLE_MS = 250;
const RENDERER_LOOP_DELAY_LOG_MS = 500;
let rendererLoopExpectedAt = performance.now() + RENDERER_LOOP_SAMPLE_MS;
let rendererVisibilityChangedAt = performance.now();
// Two blind spots the loop check cannot see, both of which reach the user as a
// frozen window while every timer above keeps running normally.
//
// Frames: a healthy loop says nothing about whether this window can still get
// one on screen. The probe rides the same tick and keeps a single
// requestAnimationFrame outstanding, so it costs at most four a second rather
// than a permanent 60Hz loop; a probe that goes unserved while the document is
// visible means the compositor stopped presenting this window.
const PAINT_STALL_MS = 2000;
// A stalled window is nudged rather than only reported: main forces a repaint,
// which is what dragging the window to a new size does by hand. Attempts are
// capped per streak so a stall nothing can fix does not retry or log forever.
const PAINT_REPAINT_RETRY_MS = 2000;
const PAINT_REPAINT_MAX_ATTEMPTS = 3;
let paintProbeRequestedAt = null;
let paintStallLogged = false;
let paintRepaintAttempts = 0;
let paintRepaintRequestedAt = 0;
// Focus: a terminal whose keys land in a composer textarea or a viewer guest is
// keyboard-dead and reads as frozen with nothing else out of place. Transitions
// are logged once they settle, so the log can say where the keystrokes were
// going at the moment the user says the window stopped responding.
const FOCUS_DWELL_MS = 1000;
let lastLoggedFocusLabel = 'none';
let pendingFocusLabel = 'none';
let pendingFocusSince = performance.now();
setInterval(() => {
  const observedAt = performance.now();
  const delayMs = observedAt - rendererLoopExpectedAt;
  rendererLoopExpectedAt = observedAt + RENDERER_LOOP_SAMPLE_MS;
  if (document.visibilityState !== 'visible') return;
  if (delayMs >= RENDERER_LOOP_DELAY_LOG_MS) {
    reportRendererDiagnostic('event-loop delayed=' + Math.round(delayMs) +
      'ms outputFrozen=' + terminalOutputFrozen +
      ' focus=' + activeElementDiagnosticLabel());
  }
  if (paintProbeRequestedAt === null) {
    const requestedAt = observedAt;
    paintProbeRequestedAt = requestedAt;
    requestAnimationFrame(() => {
      paintProbeRequestedAt = null;
      if (!paintStallLogged) return;
      paintStallLogged = false;
      reportRendererDiagnostic('paint resumed after=' +
        Math.round(performance.now() - requestedAt) + 'ms' +
        ' repaintsRequested=' + paintRepaintAttempts +
        ' focus=' + activeElementDiagnosticLabel());
      paintRepaintAttempts = 0;
    });
  } else if (observedAt - paintProbeRequestedAt >= PAINT_STALL_MS) {
    if (!paintStallLogged) {
      paintStallLogged = true;
      reportRendererDiagnostic('paint stalled for=' +
        Math.round(observedAt - paintProbeRequestedAt) +
        'ms outputFrozen=' + terminalOutputFrozen +
        ' focus=' + activeElementDiagnosticLabel());
    }
    if (paintRepaintAttempts < PAINT_REPAINT_MAX_ATTEMPTS &&
        observedAt - paintRepaintRequestedAt >= PAINT_REPAINT_RETRY_MS) {
      paintRepaintAttempts++;
      paintRepaintRequestedAt = observedAt;
      try {
        if (window.pty && typeof window.pty.requestRepaint === 'function') {
          window.pty.requestRepaint();
        }
      } catch {}
    }
  }
  const focusLabel = activeElementDiagnosticLabel();
  if (focusLabel !== pendingFocusLabel) {
    pendingFocusLabel = focusLabel;
    pendingFocusSince = observedAt;
  } else if (focusLabel !== lastLoggedFocusLabel &&
             observedAt - pendingFocusSince >= FOCUS_DWELL_MS) {
    reportRendererDiagnostic('focus ' + lastLoggedFocusLabel + ' -> ' + focusLabel);
    lastLoggedFocusLabel = focusLabel;
  }
}, RENDERER_LOOP_SAMPLE_MS);
// A hidden window is throttled by Chromium on purpose, so the delay carried
// across the transition says nothing about the loop's health and is dropped.
// The transition itself is logged: hidden is the one state the watchdog above
// stays deliberately silent through, so without this line a window the user
// reports as frozen and a healthy backgrounded one leave the same empty trace.
document.addEventListener('visibilitychange', () => {
  const now = performance.now();
  reportRendererDiagnostic('visibility ' + document.visibilityState +
    ' after=' + Math.round(now - rendererVisibilityChangedAt) + 'ms');
  rendererVisibilityChangedAt = now;
  rendererLoopExpectedAt = now + RENDERER_LOOP_SAMPLE_MS;
  // requestAnimationFrame does not run for a hidden document, so a probe left
  // outstanding across the transition would read as a paint stall on the way
  // back. Drop it and let the next tick request a fresh one.
  paintProbeRequestedAt = null;
  paintStallLogged = false;
  paintRepaintAttempts = 0;
});

function writeTerminalOutput(data) {
  if (!terminalWritePendingAt) terminalWritePendingAt = performance.now();
  terminalWritePendingChars += data.length;
  terminal.write(data, panelHold.wrote(data));
}

function showTerminalFrozenPill() {
  if (terminalFrozenPill) return;
  ensureTerminalCommentStyles();
  const pill = document.createElement('div');
  pill.className = 'terminal-output-frozen-pill';
  pill.textContent = '❄ Output paused — right-click or Esc to resume';
  pill.title = 'Resume live output';
  pill.addEventListener('mousedown', (e) => e.stopPropagation());
  pill.addEventListener('click', (e) => { e.stopPropagation(); cancelTerminalFreeze('pill-click'); });
  document.body.appendChild(pill);
  terminalFrozenPill = pill;
}
function hideTerminalFrozenPill() {
  if (!terminalFrozenPill) return;
  try { terminalFrozenPill.remove(); } catch {}
  terminalFrozenPill = null;
}
function clearTerminalFreezeIdleTimer() {
  if (!terminalFreezeIdleTimer) return;
  clearTimeout(terminalFreezeIdleTimer);
  terminalFreezeIdleTimer = null;
}
// Arm-or-refresh the auto-thaw. It always clears first, then re-arms only while
// the freeze is "bare" — frozen, no comment open, none queued. So calling it at
// any transition (freeze, selection change, mouse move, comment open/close) keeps
// the invariant without per-site bookkeeping: engagement re-arms it, a live
// comment leaves it disarmed, and a freeze nobody acts on thaws itself.
function armTerminalFreezeIdleTimer({ elsewhere = false } = {}) {
  terminalAttentionElsewhere = elsewhere;
  clearTerminalFreezeIdleTimer();
  if (!terminalOutputFrozen) return;
  if (activeTerminalComment) return;
  if (queuedTerminalComments.length && !elsewhere) return;
  terminalFreezeIdleTimer = setTimeout(() => {
    terminalFreezeIdleTimer = null;
    if (!terminalOutputFrozen || activeTerminalComment) return;
    if (queuedTerminalComments.length && !terminalAttentionElsewhere) return;
    unfreezeTerminalOutput('idle-timeout');
  }, TERMINAL_FREEZE_IDLE_MS);
}
// The reader has turned from the terminal beside a view's document to the
// document: what is held is let go after the quiet stretch, comments set
// aside or not. Once, not at every wheel: reading on does not push it back.
// After the press's own handlers, one of which sets an open composer's draft
// aside and arms the timer as engagement.
function noteAttentionOnDocument() {
  if (!terminalOutputFrozen || terminalAttentionElsewhere || !terminalDock.isDocked()) return;
  setTimeout(() => {
    if (!terminalOutputFrozen || terminalAttentionElsewhere || !terminalDock.isDocked()) return;
    armTerminalFreezeIdleTimer({ elsewhere: true });
  }, 0);
}
// Where the pause is said: the pill at home; beside a view's document, the
// view's own bar, at its end under the terminal's last rows, where the
// output it holds would have come (publishTerminalState).
function syncTerminalPauseNotice() {
  if (terminalOutputFrozen && !terminalDock.isDocked()) showTerminalFrozenPill();
  else hideTerminalFrozenPill();
  publishTerminalState();
}
// What a view's bar says of the terminal beside its document: whether its
// output is held, whether more has come since, and how many comments on it
// wait to be sent. The view reads it when it draws its bar
// (markdown-viewer.js, terminalComments) and is told when it changes.
function terminalStateForView() {
  const docked = terminalDock.isDocked();
  return {
    paused: docked && terminalOutputFrozen,
    waiting: docked && terminalOutputFrozen && frozenTerminalChars > 0,
    comments: docked ? getPendingTerminalCommentCount() : 0,
    reachable: docked ? queuedTerminalComments.filter((c) => Number.isFinite(c.targetRow)).length : 0,
  };
}
let publishedTerminalState = '';
function publishTerminalState() {
  let key = '';
  try { key = JSON.stringify(terminalStateForView()); } catch { return; }
  if (key === publishedTerminalState) return;
  publishedTerminalState = key;
  try { if (markdownViewer && markdownViewer.terminalChanged) markdownViewer.terminalChanged(); } catch {}
  try { if (webViewer && webViewer.terminalChanged) webViewer.terminalChanged(); } catch {}
}
function freezeTerminalOutput(reason = 'unspecified') {
  if (terminalOutputFrozen || panelHold.isTaken()) return;
  terminalOutputFrozen = true;
  terminalFrozenAt = performance.now();
  terminalFreezeReason = reason;
  frozenTerminalChars = 0;
  terminalFreezeMouseMoves = 0;
  terminalFreezeLastHover = '';
  reportRendererDiagnostic('output-freeze begin reason=' + reason +
    ' outputAgeMs=' + Math.max(0, Date.now() - lastTerminalOutputAt) +
    ' focus=' + activeElementDiagnosticLabel());
  syncTerminalPauseNotice();
  armTerminalFreezeIdleTimer();
}
function unfreezeTerminalOutput(reason = 'unspecified') {
  if (!terminalOutputFrozen) return;
  terminalOutputFrozen = false;
  terminalAttentionElsewhere = false;
  clearTerminalFreezeIdleTimer();
  hideTerminalFrozenPill();
  const chunkCount = frozenTerminalChunks.length;
  reportRendererDiagnostic('output-freeze end reason=' + reason +
    ' beganBy=' + terminalFreezeReason +
    ' durationMs=' + Math.max(0, Math.round(performance.now() - terminalFrozenAt)) +
    ' bufferedChunks=' + chunkCount + ' bufferedChars=' + frozenTerminalChars +
    ' mouseMoves=' + terminalFreezeMouseMoves +
    ' lastHover=' + (terminalFreezeLastHover || 'none') +
    ' focus=' + activeElementDiagnosticLabel());
  terminalFrozenAt = 0;
  terminalFreezeReason = '';
  frozenTerminalChars = 0;
  terminalFreezeMouseMoves = 0;
  terminalFreezeLastHover = '';
  if (frozenTerminalChunks.length) {
    const pending = frozenTerminalChunks.join('');
    frozenTerminalChunks.length = 0;
    try { writeTerminalOutput(pending); } catch {}
  }
  publishTerminalState();
  scheduleReviewSurvey();
}
// Esc / pill click / right-click: abandon any in-progress comment, then resume.
// Focus MUST land back on the terminal: the click that froze (and the double-click
// that opens a comment) leaves focus on the composer textarea — or, with a viewer
// open, in its <webview> guest — so without this the shell stays keyboard-dead
// after dismissing (arrows/Enter reach nothing, e.g. a codex selection prompt).
// closeTerminalComment is called with focusTerminal:false so we focus once, here,
// after the whole teardown.
function cancelTerminalFreeze(reason = 'cancel') {
  clearPendingFreezePress(); // a hold-freeze in flight must not refreeze after the cancel
  if (!terminalOutputFrozen) return;
  // The queued batch survives resuming. This used to clear it, which made Esc
  // the fastest way to destroy comments already finished and set aside — while
  // the pill advertised it as "resume" and nothing else. Resuming and abandoning
  // are different intents and only one of them is reversible, so only the
  // labelled control does the destructive one. The cards stay anchored, the
  // ruler keeps its ticks and the footer keeps counting.
  //
  // The composer is a different matter: Esc on an open one cancels the draft
  // being written, which is what Esc means in a composer everywhere else. Only
  // work you already set aside is protected here.
  if (activeTerminalComment) closeTerminalComment({ focusTerminal: false });
  try { terminal.clearSelection(); } catch {}
  hideTerminalSelectionCommentHint();
  unfreezeTerminalOutput(reason);
  try { terminal.focus(); } catch {}
}

// Input to the terminal means the user's attention is back on it — roll up
// any OPEN viewer to its handle (reversible; the content stays alive) so the terminal
// is unobstructed and un-dimmed (the recede only applies while a viewer is open).
// The agent's next content may bring it back, since it answers what the user
// typed (viewer-band.js withdraw). The band overlays the terminal, so lifting
// it moves none of the text being typed: the one layout change typing may cause.
function withdrawViewersOnInput() {
  // The terminal beside the document's column is part of that view: using it is
  // not leaving the document.
  if (terminalDock.isDocked()) return;
  try { webViewer && webViewer.withdraw && webViewer.withdraw(); } catch {}
  try { markdownViewer && markdownViewer.withdraw && markdownViewer.withdraw(); } catch {}
}

// A click on the terminal under an open viewer takes the user there, as a key
// does: the band rolls up, by hand, so it stays up through the agent's next
// content (viewer-band.js hide). The click goes on to what it landed on: a
// link still opens, a drag still selects. The primary button only, and the
// wheel scrolls the dimmed terminal without moving the band.
container.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  if (terminalDock.isDocked()) return; // shown with the document, not under it
  try { webViewer && webViewer.hide && webViewer.hide(); } catch {}
  try { markdownViewer && markdownViewer.hide && markdownViewer.hide(); } catch {}
}, true);

// Typing in the terminal, for the band's no-automatic-move-while-typing rule:
// a composing keystroke or paste in the last few seconds, the span main's
// progress bar treats as the user writing a prompt (USER_QUIET_MS). A submit
// or a cleared line ends it — the user is watching again.
const TERMINAL_TYPING_MS = 5000;
let terminalTypedAt = 0;
function noteTerminalInput(data) {
  terminalTypedAt = /^(?:\r\n?|\n|\u0003|\u0015|\u001b)$/.test(data) ? 0 : Date.now();
}
setTypingProbe(() => terminalTypedAt > 0 && Date.now() - terminalTypedAt < TERMINAL_TYPING_MS);

// Away, for the band's hold at the split (viewer-band.js setUserAway): main
// says when the user has left this window with the terminal moving on, and
// when they are back. Its word of the return is a message, and can land
// behind the input that caused it; a key, press or scroll in this page ends
// the hold here first, so what that input opens or resizes is not held to
// the split. Pointer motion is left to main: the page moving under a still
// pointer reads as motion here.
if (typeof window.pty.onViewerAway === 'function') {
  window.pty.onViewerAway((away) => setUserAway(away));
}
for (const type of ['keydown', 'pointerdown', 'wheel']) {
  window.addEventListener(type, (event) => { if (event.isTrusted) setUserAway(false); }, { capture: true, passive: true });
}

// Terminal input → PTY (typing into the shell resumes a frozen view)
terminal.onData((data) => {
  // onData carries more than keystrokes: focus reports (CSI I / CSI O, mode
  // 1004) fire on every focus change, and terminal-protocol replies — cursor-
  // position (ESC[6n → ESC[r;cR), device attributes, palette queries — arrive
  // through this same channel. On macOS (real PTY, not ConPTY) the AI CLI
  // probes the terminal at startup — exactly when a launch-time auto-open
  // lands — and a fullscreen TUI (unsupported, but seen in the wild) probes
  // continuously. Treating replies as typing collapsed the viewer the instant
  // it opened and unfroze a commenting-frozen terminal. Arrow/F/nav keys read
  // as protocol too (terminal-input.js), so they don't withdraw the viewer.
  // Either way the data is forwarded to the pty so the shell's protocol
  // handling works.
  if (!isTerminalProtocol(data)) {
    if (terminalOutputFrozen) unfreezeTerminalOutput('terminal-input');
    // Genuine input reaching the shell (Enter, Esc, Ctrl-*) means attention is
    // back on the CLI — disarm the type-to-comment pill. Plain chars never get
    // here while armed (the pill's keydown handler opens the composer instead),
    // and mouse reports are ESC-prefixed, so the armed snapshot survives them.
    hideTerminalSelectionCommentHint();
    // Any input rolls an open viewer up — a prompt being typed, and a one-key
    // answer or an Enter to the CLI's question alike. The terminal under an
    // open viewer is dimmed: secondary, there to read. Acting on it makes it
    // the main pane again.
    withdrawViewersOnInput();
    noteTerminalInput(data);
  }
  // Sample the already-rendered composer before completion/submit keys.
  // Main correlates it with typed input; no output-wide path index is made.
  // A queued redraw is not a reliable snapshot of the current input.
  const promptSnapshot = currentCli && !terminalWritePendingAt && /^(?:\r\n?|\n|\t)$/.test(data)
    ? readPromptSnapshot(terminal) : null;
  window.pty.write(data, promptSnapshot);
});

// PTY output → Terminal (buffered while frozen so the display holds still)
window.pty.onData((data) => {
  lastTerminalOutputAt = Date.now();
  captureViewerCandidates(data); // durable URL/md history, including alt-screen output
  if (terminalOutputFrozen) {
    const first = !frozenTerminalChars;
    frozenTerminalChunks.push(data);
    frozenTerminalChars += data.length;
    if (first) publishTerminalState(); // a view's bar says more is waiting
  } else writeTerminalOutput(data);
  scheduleReviewSurvey();
});

// Handle PTY exit
window.pty.onExit((code) => {
  terminal.write(`\r\n[Process exited with code ${code}]\r\n`);
});

// Handle window resize
window.addEventListener('resize', () => {
  fitTerminal();
});

// Also handle resize events from main process
window.pty.onResize(() => {
  fitTerminal();
});

// Sync terminal title (from OSC sequences) to the Electron window title
terminal.onTitleChange((title) => {
  window.pty.setTitle(title);
});

// Focus terminal
terminal.focus();

// Paste from clipboard: if clipboard has an image (and no text), save it and paste the file path.
// Otherwise paste text as usual.
function pasteFromClipboard() {
  navigator.clipboard.readText().then((text) => {
    if (text) {
      terminal.paste(text);
    } else {
      // No text — try image
      window.pty.saveClipboardImage().then((imagePath) => {
        if (imagePath) terminal.paste(imagePath);
      });
    }
  });
}

// Insert current IDE caret position (file:line) into the terminal input.
function insertCaretPosition() {
  window.pty.getCaretPosition().then((result) => {
    if (result.success && result.status === 'ok' && result.file && result.line != null) {
      terminal.paste(` ${result.file}:${result.line} `);
      return;
    }

    if (result && result.status === 'ok') {
      const detail = result.file
        ? `${result.file}${result.line == null ? ' returned without a line' : ''}`
        : 'no file returned';
      showNavigationFeedback('caret', null, {
        status: 'error',
        message: `Could not resolve IDE caret location: ${detail}`,
      });
      return;
    }

    showNavigationFeedback(
      'caret',
      null,
      result && typeof result === 'object' ? result : { error: String(result) },
    );
  }).catch((error) => {
    showNavigationFeedback('caret', null, { error: error.message });
  });
}

function printCaretDiagnostic(message) {
  const lines = String(message)
    .split(/\r?\n/)
    .filter((line) => line.length > 0);
  const payload = lines.length ? lines : ['(no diagnostics returned)'];
  const rendered = payload.map((line) => `[Ctrl+Alt+K] ${line}`).join('\r\n');
  terminal.write(`\r\n${rendered}\r\n`);
  showToast(payload[0].length > 160 ? `${payload[0].slice(0, 157)}...` : payload[0]);
}

function showCaretDiagnostics() {
  window.pty.getCaretDiagnostics().then((result) => {
    const message = result && typeof result === 'object'
      ? result.message || JSON.stringify(result)
      : String(result);

    printCaretDiagnostic(message);

    if (!result || result.status !== 'ok') {
      showNavigationFeedback('caret diagnostics', null, {
        status: 'error',
        message,
      });
    }
  }).catch((error) => {
    const message = error && error.message ? error.message : String(error);
    printCaretDiagnostic(message);
    showNavigationFeedback('caret diagnostics', null, { status: 'error', message });
  });
}

// Listen for Ctrl+K/Cmd+K from main process (intercepted via before-input-event).
window.pty.onInsertCaretPosition(() => insertCaretPosition());
window.pty.onShowCaretDiagnostics(() => showCaretDiagnostics());

// Unified key handler — keeps platform-native search and clipboard shortcuts.
terminal.attachCustomKeyEventHandler((event) => {
  const proceed = handleTerminalKeydown({
    event,
    terminal,
    platform: window.pty.platform,
    getSearchState: () => searchState,
    openSearchBar,
    closeSearchBar,
    pasteFromClipboard,
    writeClipboardText: (text) => navigator.clipboard.writeText(text),
    copyArmedSelection: (transform) => {
      const armed = armedTerminalSelection();
      if (!armed) return false;
      const { text, startColumn } = armed;
      navigator.clipboard.writeText(transform ? transform(text, { startColumn }) : text);
      return true;
    },
    onSelectionCopied: hideTerminalSelectionCommentHint,
  });
  // A nav-key keydown headed for the shell means the user is driving a running
  // program (navigating a prompt/menu), not commenting — thaw the frozen view so
  // that navigation is visible. onData can't do this: those keys look like
  // protocol replies to it (see TERMINAL_NAV_THAW_KEYS). Printables/Enter already
  // thaw via onData, so this only closes the arrow-key gap.
  if (proceed && event.type === 'keydown' && terminalOutputFrozen && TERMINAL_NAV_THAW_KEYS.has(event.key)) {
    unfreezeTerminalOutput('navigation-key');
  }
  const altArrow = proceed && altArrowInput(event, window.pty.platform);
  if (altArrow) {
    event.preventDefault();
    terminal.input(altArrow, true);
    return false;
  }
  return proceed;
});

let activeTerminalComment = null;
let terminalCommentOpenToken = 0;
let terminalCommentIdSeq = 0;
let terminalCommentFooter = null;
let terminalCommentSelectionHint = null;
let terminalCommentSelectionTimer = null;
// Snapshot of the selection context backing the "Type to comment" pill. Mouse-
// captured TUIs (alt-screen CLIs like copilot) make this necessary: every mouse
// event xterm reports to the app counts as user input, and xterm clears the
// local selection on ANY user input — so the selection behind an armed pill
// vanishes on the next reported mouse move/click/wheel. The pill (and the
// comment it opens) works off this snapshot, taken while the selection is real.
let armedTerminalSelectionContext = null;
// The snapshot's text and the column its first row began at, which the smart
// copy measures that row from; null with nothing armed.
function armedTerminalSelection() {
  const context = armedTerminalSelectionContext;
  const text = context ? context.selectedText : '';
  if (!text) return null;
  const start = context.visualRange && context.visualRange.start;
  return { text, startColumn: start && Number.isFinite(start.column) ? start.column : 0 };
}
// Decoration standing in for the native selection once xterm clears it — keeps
// "what am I commenting on" visible while the pill is armed off the snapshot.
let armedTerminalSelectionHighlight = null;
const queuedTerminalComments = [];
const SELECTION_COMMENT_CONTEXT_ROWS = DEFAULT_SELECTION_CONTEXT_LINES;

function cleanTerminalOutputLine(text) {
  return String(text == null ? '' : text).replace(/\s+$/g, '');
}

function ensureTerminalCommentStyles() {
  if (document.getElementById('terminal-comment-style')) return;
  const style = document.createElement('style');
  style.id = 'terminal-comment-style';
  style.textContent = `
    .terminal-comment-bubble {
      position: fixed;
      z-index: 10000;
      width: min(420px, calc(100vw - 28px));
      background: #202124;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 7px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.44);
      padding: 10px;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      color: #e8eaed;
      -webkit-app-region: no-drag;
    }
    /* Slim grip at the top of the bubble — drag it to move the bubble off
       whatever it covers. CSS-drawn pill (no glyph) so it can't render as tofu. */
    .terminal-comment-drag {
      height: 12px;
      margin: -4px -4px 6px;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: move;
      user-select: none;
    }
    .terminal-comment-drag::before {
      content: '';
      width: 26px;
      height: 3px;
      border-radius: 2px;
      background: rgba(255, 255, 255, 0.22);
    }
    .terminal-comment-drag:hover::before { background: rgba(255, 255, 255, 0.42); }
    /* The composer (textarea + Cancel/Send) is the shared comment-ui widget
       (.cu-composer.cu-dark); the bubble above is the only terminal-local chrome. */
    .terminal-comment-footer {
      position: fixed;
      left: 50%;
      bottom: 18px;
      transform: translateX(-50%);
      z-index: 10001;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 10px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 7px;
      background: #202124;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.44);
      color: #e8eaed;
      font: 12px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      -webkit-app-region: no-drag;
    }
    /* The count is the way back to unsent work, so it reads as a control rather
       than as a label — but a quieter one than Discard beside it, since it is
       the safe action of the two. */
    .terminal-comment-footer button.terminal-comment-footer-count {
      min-width: 92px;
      color: #c9d1d9;
      background: transparent;
      border: 1px solid transparent;
      border-radius: 5px;
      padding: 4px 8px;
      font: inherit;
      text-align: left;
      cursor: pointer;
    }
    .terminal-comment-footer button.terminal-comment-footer-count:hover:not(:disabled) {
      border-color: rgba(255, 255, 255, 0.14);
      background: rgba(255, 255, 255, 0.06);
    }
    .terminal-comment-footer button.terminal-comment-footer-count:disabled {
      cursor: default;
    }
    /* Send is the one that finishes the work, so it carries the accent while
       Discard stays neutral — the destructive control should never be the
       most inviting thing in the row. */
    .terminal-comment-footer button.terminal-comment-footer-send {
      border-color: rgba(138, 180, 248, 0.55);
      color: #d7e3fc;
    }
    .terminal-comment-footer button.terminal-comment-footer-send:hover:not(:disabled) {
      background: rgba(138, 180, 248, 0.16);
    }
    .terminal-comment-footer button {
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 5px;
      padding: 5px 10px;
      font: inherit;
      color: #e8eaed;
      background: transparent;
      cursor: pointer;
    }
    .terminal-comment-footer button:hover {
      background: rgba(255, 255, 255, 0.08);
    }
    .terminal-output-frozen-pill {
      position: fixed;
      top: calc(var(--at-chrome-height, 0px) + var(--at-launcher-height, 0px) + 10px);
      left: 50%;
      transform: translateX(-50%);
      z-index: 10002;
      padding: 6px 12px;
      border-radius: 999px;
      background: rgba(32, 33, 36, 0.96);
      color: #e8eaed;
      border: 1px solid rgba(138, 180, 248, 0.55);
      font: 12px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      cursor: pointer;
      user-select: none;
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.4);
      -webkit-app-region: no-drag;
    }
    .terminal-output-frozen-pill:hover {
      background: rgba(48, 49, 52, 0.98);
    }
    .terminal-comment-selection-hint {
      position: fixed;
      z-index: 9999;
      border: 1px solid rgba(138, 180, 248, 0.32);
      border-radius: 5px;
      padding: 4px 8px;
      background: rgba(32, 33, 36, 0.9);
      color: #c9d1d9;
      box-shadow: 0 8px 20px rgba(0, 0, 0, 0.28);
      font: 12px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      pointer-events: none;
      -webkit-app-region: no-drag;
    }
  `;
  document.head.appendChild(style);
}

function positionTerminalCommentBubble(bubble, anchorX, anchorY) {
  const margin = 14;
  // The composer belongs to the terminal, so it opens below an open viewer band
  // rather than under it — the band is an overlay, and a bubble tucked behind it
  // is a bubble you can't type into. Capped so a full-screen band can't push it
  // off the bottom; dragging is left alone, that's the user's own placement.
  // Beside a view's document no band is over the terminal.
  const minTop = Math.min(
    Math.max(margin, (terminalDock.isDocked() ? 0 : getVisibleTerminalTop()) + 6),
    Math.max(margin, window.innerHeight - margin - 120),
  );
  bubble.style.left = `${Math.max(margin, Math.min(anchorX, window.innerWidth - margin - 420))}px`;
  bubble.style.top = `${Math.max(minTop, anchorY + 18)}px`;

  requestAnimationFrame(() => {
    if (!bubble.isConnected) return;
    const rect = bubble.getBoundingClientRect();
    let left = rect.left;
    let top = rect.top;
    if (rect.right > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - margin - rect.width);
    }
    if (rect.bottom > window.innerHeight - margin) {
      top = Math.max(minTop, anchorY - rect.height - 12);
    }
    bubble.style.left = `${left}px`;
    bubble.style.top = `${top}px`;
  });
}

// Drag the comment bubble by its grip — it floats over the terminal and may
// cover the line you're commenting on. Overrides positionTerminalCommentBubble's
// left/top and clamps to the viewport. The grip's mousedown stays inside the
// bubble, so the outside-click-queues handler doesn't fire.
function makeBubbleDraggable(bubble, handle) {
  handle.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const r = bubble.getBoundingClientRect();
    const dx = e.clientX - r.left;
    const dy = e.clientY - r.top;
    const margin = 6;
    const onMove = (m) => {
      m.preventDefault();
      const left = Math.max(margin, Math.min(m.clientX - dx, window.innerWidth - margin - bubble.offsetWidth));
      const top = Math.max(margin, Math.min(m.clientY - dy, window.innerHeight - margin - bubble.offsetHeight));
      bubble.style.left = `${left}px`;
      bubble.style.top = `${top}px`;
      bubble.style.right = 'auto';
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('mouseup', onUp, true);
    };
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('mouseup', onUp, true);
  });
}

// The comment mark: the band that says "this is what the comment is about".
//
// It is painted by us rather than left to xterm's own selection colour, because
// that colour cannot carry the mark over the one kind of output that has a
// background of its own — a diff's added/removed rows. The WebGL renderer
// (Windows) blends the selection into a cell that already has a background at
// half strength, so a selection over a green diff row moves the pixels about a
// quarter as far as over a plain row: the selection is real, the pill is armed,
// and nothing looks selected. A decoration's backgroundColor replaces the
// cell's own instead of blending with it, identically in both renderers and in
// both buffers, so a diff row marks exactly as strongly as a plain one.
//
// Glyph colours are deliberately left alone: inside the band you can still read
// which lines were added and which were removed.
const TERMINAL_MARK_BG = '#26639f';

// One decoration per visual row, covering just the marked cells (same mechanism
// as search highlights).
// Every mark painted, for the rows the dock draws beside a view's document
// (dockMarksByRow): a decoration is drawn only in the rows the terminal
// shows itself. A part goes with its marker.
const terminalMarkParts = new Set(); // { marker, startCol, endCol }
// A thread's reference being shown from its document (revealThreadRefInTerminal).
let shownThreadRef = null; // { marker, decoration, startCol, endCol }
function paintTerminalMarkRow(row, startCol, endCol, { ruler = false } = {}) {
  const buffer = terminal.buffer.active;
  const marker = terminal.registerMarker(row - buffer.baseY - buffer.cursorY);
  if (!marker) return null;
  const drawn = { marker, startCol, endCol };
  terminalMarkParts.add(drawn);
  marker.onDispose(() => { terminalMarkParts.delete(drawn); terminalDock.repaint(); });
  terminalDock.repaint();
  const decoration = terminal.registerDecoration({
    marker,
    x: startCol,
    width: Math.max(1, endCol - startCol),
    layer: 'top',
    backgroundColor: TERMINAL_MARK_BG,
    // A tick in the overview ruler, so the scrollbar maps where unsent work
    // sits in the scrollback even while its passage is off screen. First row
    // only — a selection spanning several rows is one comment, not several.
    ...(ruler
      ? { overviewRulerOptions: { color: 'rgba(138, 180, 248, 0.9)', position: 'right' } }
      : {}),
  });
  if (!decoration) {
    marker.dispose();
    return null;
  }
  // The decoration element carries no paint of its own now that the renderer
  // colours the cells — it stays only as something to hang the class on, and
  // must not sit between the mouse and the row it marks.
  decoration.onRender((element) => {
    element.classList.add('terminal-comment-mark');
    element.style.pointerEvents = 'none';
  });
  return { marker, decoration };
}

// The mark for a settled selection: the native selection is cleared when the
// bubble opens, so this is what keeps "what am I commenting on" visible while
// composing and on queued drafts.
function createTerminalSelectionHighlight(range, { ruler = false } = {}) {
  if (!range) return null;
  const endRow = getSelectionEndRow(range);
  const parts = [];
  for (let row = range.start.row; row <= endRow; row++) {
    const startCol = row === range.start.row ? range.start.column : 0;
    const endCol = row === endRow ? getSelectionEndColumn(range) : terminal.cols;
    const part = paintTerminalMarkRow(row, startCol, endCol, { ruler: ruler && row === range.start.row });
    if (part) parts.push(part);
  }
  if (!parts.length) return null;
  return {
    dispose() {
      for (const part of parts) {
        part.decoration.dispose();
        part.marker.dispose();
      }
    },
  };
}

// The same mark, tracking the live selection as it is dragged — so the band you
// judge the selection by while dragging is the same band that survives into the
// composer, and a drag over a diff hunk reads as clearly as one over plain text.
const liveTerminalMarkRows = new Map(); // absolute buffer row -> { marker, decoration, startCol, endCol }
let liveTerminalMarkSyncQueued = false;

function disposeLiveTerminalMarkRow(row) {
  const part = liveTerminalMarkRows.get(row);
  if (!part) return;
  part.decoration.dispose();
  part.marker.dispose();
  liveTerminalMarkRows.delete(row);
}

function syncLiveTerminalMark() {
  const range = terminal.hasSelection()
    ? normalizeTerminalSelectionRange(terminal.getSelectionPosition())
    : null;
  const wanted = new Map();
  if (range) {
    const buffer = terminal.buffer.active;
    const endRow = getSelectionEndRow(range);
    // Only what is on screen is painted: a drag down the scrollback can select
    // thousands of rows, and a decoration for a row nobody can see costs the
    // same as one you can. onScroll re-syncs, so rows are painted as they
    // arrive.
    const first = Math.max(range.start.row, buffer.viewportY);
    const last = Math.min(endRow, buffer.viewportY + terminal.rows - 1);
    for (let row = first; row <= last; row++) {
      wanted.set(row, {
        startCol: row === range.start.row ? range.start.column : 0,
        endCol: row === endRow ? getSelectionEndColumn(range) : terminal.cols,
      });
    }
  }
  // Rows whose span is unchanged are kept: a drag only ever changes the row it
  // is on, and re-registering every row on every mouse move would churn a
  // decoration per row per frame for no visible difference.
  for (const [row, part] of [...liveTerminalMarkRows]) {
    const want = wanted.get(row);
    if (want && want.startCol === part.startCol && want.endCol === part.endCol) {
      wanted.delete(row);
      continue;
    }
    disposeLiveTerminalMarkRow(row);
  }
  for (const [row, want] of wanted) {
    const part = paintTerminalMarkRow(row, want.startCol, want.endCol);
    if (part) liveTerminalMarkRows.set(row, { ...part, ...want });
  }
  terminalDock.repaint(); // the rows the dock draws show the selection too
}

function scheduleLiveTerminalMarkSync() {
  if (liveTerminalMarkSyncQueued) return;
  liveTerminalMarkSyncQueued = true;
  requestAnimationFrame(() => {
    liveTerminalMarkSyncQueued = false;
    syncLiveTerminalMark();
  });
}

// A viewer band is an OVERLAY: the terminal keeps its full height behind it, so
// a row under the band is still in the viewport while none of it is on screen.
// The band's bottom edge (the bar, or the collapsed handle) is therefore where
// visible terminal starts.
function getVisibleTerminalTop() {
  const band = document.querySelector('.vb-shell.open, .vb-shell.hidden');
  if (!band) return 0;
  return band.getBoundingClientRect().bottom;
}

// Where buffer row `bufferRow` is drawn, { left, top, cellWidth, cellHeight }
// in the window's pixels, or null where it is not on the screen: among the
// terminal's own rows at home, and beside a view's document wherever the
// dock shows it, in the rows it draws as in the terminal's own
// (terminal-dock.js, rowBox).
function terminalRowBox(bufferRow) {
  if (terminalDock.isDocked()) return terminalDock.rowBox(bufferRow);
  if (!screenElement || !terminal || !terminal.buffer) return null;
  const viewportLine = bufferRow - terminal.buffer.active.viewportY;
  if (viewportLine < 0 || viewportLine >= terminal.rows) return null;

  const rect = screenElement.getBoundingClientRect();
  const cellHeight = rect.height / Math.max(1, terminal.rows);
  const top = rect.top + viewportLine * cellHeight;
  // Covered by a viewer band counts as off-screen: the type-to-comment pill
  // sits above the band in z-order, so it would otherwise float over the viewer
  // pointing at text nobody can see. The 1px slack absorbs the band's grid-snap
  // rounding.
  if (top < getVisibleTerminalTop() - 1) return null;
  return { left: rect.left, top, cellWidth: rect.width / Math.max(1, terminal.cols), cellHeight };
}

function getTerminalRowTop(bufferRow) {
  const box = terminalRowBox(bufferRow);
  return box ? box.top : null;
}

function clearTerminalSelection() {
  try { terminal.clearSelection(); } catch {}
}

function hideTerminalSelectionCommentHint() {
  if (terminalCommentSelectionTimer) {
    clearTimeout(terminalCommentSelectionTimer);
    terminalCommentSelectionTimer = null;
  }
  if (terminalCommentSelectionHint) {
    terminalCommentSelectionHint.remove();
    terminalCommentSelectionHint = null;
  }
  armedTerminalSelectionContext = null;
  if (armedTerminalSelectionHighlight) {
    try { armedTerminalSelectionHighlight.dispose(); } catch {}
    armedTerminalSelectionHighlight = null;
  }
}

function normalizeTerminalSelectionRange(range) {
  if (!range || !range.start || !range.end) return null;
  const start = {
    row: Number.isFinite(range.start.y) ? range.start.y : 0,
    column: Number.isFinite(range.start.x) ? range.start.x : 0,
  };
  const end = {
    row: Number.isFinite(range.end.y) ? range.end.y : start.row,
    column: Number.isFinite(range.end.x) ? range.end.x : start.column,
  };
  if (end.row < start.row || (end.row === start.row && end.column < start.column)) {
    return { start: end, end: start };
  }
  return { start, end };
}

function getSelectionEndRow(range) {
  if (!range) return null;
  return range.end.column === 0 && range.end.row > range.start.row
    ? range.end.row - 1
    : range.end.row;
}

function getSelectionEndColumn(range) {
  if (!range) return 0;
  if (range.end.column === 0 && range.end.row > range.start.row) {
    return terminal.cols;
  }
  return range.end.column;
}

function collectLogicalSelectionLines(buffer, startLogicalRow, endLogicalRow) {
  const contextLines = [];
  let row = startLogicalRow;
  while (row <= endLogicalRow && row < buffer.length) {
    const { text, endIndex } = getRowText(row);
    contextLines.push({
      row,
      endRow: endIndex,
      text: cleanTerminalOutputLine(text),
    });
    row = Math.max(row + 1, endIndex + 1);
  }
  return contextLines;
}

function collectTerminalSelectionCommentContext() {
  if (!terminal.hasSelection()) return null;
  const selectedText = terminal.getSelection();
  const range = normalizeTerminalSelectionRange(terminal.getSelectionPosition());
  if (!selectedText || !range) return null;

  const buffer = terminal.buffer.active;
  const selectedEndRow = getSelectionEndRow(range);
  const startLogicalRow = bufferLogicalLineStart(buffer, range.start.row);
  const endLogicalRow = bufferLogicalLineStart(buffer, selectedEndRow);
  const contextStartRow = Math.max(0, startLogicalRow - SELECTION_COMMENT_CONTEXT_ROWS);
  const contextEndRow = Math.min(buffer.length - 1, endLogicalRow + SELECTION_COMMENT_CONTEXT_ROWS);
  const contextLines = collectLogicalSelectionLines(buffer, contextStartRow, contextEndRow);
  const selection = {
    start: {
      row: startLogicalRow,
      column: getLogicalLineOffset(buffer, startLogicalRow, range.start.row, range.start.column),
    },
    end: {
      row: endLogicalRow,
      column: getLogicalLineOffset(buffer, endLogicalRow, selectedEndRow, getSelectionEndColumn(range)),
    },
  };

  return {
    kind: 'selection',
    selectedText,
    selection,
    contextLines,
    targetRow: startLogicalRow,
    // Visual (wrapped-row) buffer coords, unlike `selection` above which is
    // logical — the cell-exact highlight needs what was on screen.
    visualRange: range,
  };
}

function positionTerminalSelectionCommentHint(hint, range) {
  const endRow = getSelectionEndRow(range);
  const box = terminalRowBox(endRow == null ? range.start.row : endRow);
  if (!box) {
    // Selection scrolled off-screen (e.g. streaming output pushed it past the
    // viewport): hide rather than strand the pill at the terminal's edge.
    hideTerminalSelectionCommentHint();
    return;
  }
  const top = box.top;
  const rowHeight = box.cellHeight;
  const endColumn = Math.max(0, Math.min(terminal.cols, getSelectionEndColumn(range)));
  const anchorX = box.left + endColumn * box.cellWidth;
  // Measured, not assumed: the pill's text is no longer a fixed two words, and a
  // hardcoded width would hang its right edge off the selection end.
  const width = hint.offsetWidth || 118;
  const left = Math.min(window.innerWidth - width - 18, Math.max(14, anchorX - width));
  const baseTop = top + rowHeight + 4;
  hint.style.left = `${left}px`;
  hint.style.top = `${Math.max(14, Math.min(baseTop, window.innerHeight - 42))}px`;
}

function showTerminalSelectionCommentHint() {
  if (activePicker || document.querySelector('.at-picker-overlay')) {
    hideTerminalSelectionCommentHint();
    return;
  }
  if (activeTerminalComment) {
    hideTerminalSelectionCommentHint();
    return;
  }
  const live = collectTerminalSelectionCommentContext();
  const context = live || armedTerminalSelectionContext;
  if (!context) {
    hideTerminalSelectionCommentHint();
    return;
  }
  armedTerminalSelectionContext = context;
  if (live) {
    // Native selection is visible again — the stand-in highlight would double it.
    if (armedTerminalSelectionHighlight) {
      try { armedTerminalSelectionHighlight.dispose(); } catch {}
      armedTerminalSelectionHighlight = null;
    }
  } else if (!armedTerminalSelectionHighlight) {
    armedTerminalSelectionHighlight = createTerminalSelectionHighlight(context.visualRange);
  }

  ensureTerminalCommentStyles();
  if (!terminalCommentSelectionHint) {
    const hint = document.createElement('div');
    hint.className = 'terminal-comment-selection-hint';
    // Names its own exit. The pill owns the next printable key, and it outlives
    // the freeze that put it up (the idle thaw leaves the selection alone), so a
    // pill can be sitting armed over settled output while you turn back to the
    // shell to type a command. "Type to comment" announces the capture; without
    // the second clause nothing announces the release. Copy goes unsaid: the
    // copy chord is the copy chord, and it copies agent output as message text
    // (src/smart-copy.js); Shift keeps the terminal layout.
    hint.textContent = 'Type to comment · esc dismisses';
    document.body.appendChild(hint);
    raise(hint); // over a view that has the terminal beside its document (top-layer.js)
    terminalCommentSelectionHint = hint;
  }
  positionTerminalSelectionCommentHint(terminalCommentSelectionHint, context.selection);
}

function scheduleTerminalSelectionCommentHint() {
  armTerminalFreezeIdleTimer(); // selecting text is engagement — push back the idle thaw
  // Snapshot NOW, not at debounce time: under app mouse capture the selection
  // can be cleared (report → user input → clearSelection) before the debounced
  // show runs, and the pill would never arm.
  const live = collectTerminalSelectionCommentContext();
  if (live) armedTerminalSelectionContext = live;
  // A pill that's already up must track its selection synchronously. Streaming
  // output fires onScroll faster than the debounce interval, so a debounced-only
  // refresh keeps getting reset and never runs — stranding the pill at a stale
  // pixel while its text scrolls out from under it (and never hiding it once the
  // selection scrolls off-screen). The debounce only guards first appearance, so
  // the pill doesn't flicker up mid-drag before the selection settles.
  if (terminalCommentSelectionHint) {
    if (terminalCommentSelectionTimer) {
      clearTimeout(terminalCommentSelectionTimer);
      terminalCommentSelectionTimer = null;
    }
    showTerminalSelectionCommentHint();
    return;
  }
  if (terminalCommentSelectionTimer) clearTimeout(terminalCommentSelectionTimer);
  terminalCommentSelectionTimer = setTimeout(() => {
    terminalCommentSelectionTimer = null;
    showTerminalSelectionCommentHint();
  }, 120);
}

function isPlainSelectionCommentKey(event) {
  return event
    && typeof event.key === 'string'
    && event.key.length === 1
    && !event.ctrlKey
    && !event.metaKey
    && !event.altKey
    && !event.isComposing;
}

// Focus-based on purpose — never gated on what happens to be visible. An open
// search bar must not block typing aimed at the terminal: selecting a search
// hit and typing IS the comment flow. Keys typed into the search field target
// the INPUT itself, which the tag check below routes away.
function isSelectionCommentTypingTarget(target) {
  if (!target || !target.closest) return true;
  if (activePicker || document.querySelector('.at-picker-overlay')) return false;
  if (target.closest('.terminal-comment-bubble, .terminal-comment-footer, .terminal-comment-selection-hint')) return false;
  const tagName = target.tagName ? target.tagName.toUpperCase() : '';
  if (target.isContentEditable) return false;
  if (tagName === 'INPUT' || tagName === 'SELECT') return false;
  if (tagName === 'TEXTAREA' && !target.classList.contains('xterm-helper-textarea')) return false;
  return true;
}

function handleSelectionCommentHintKeydown(event) {
  if (!terminalCommentSelectionHint || activeTerminalComment) return;
  const paste = isPasteCommentShortcut(event);
  if (!paste && !isPlainSelectionCommentKey(event)) return;
  if (!isSelectionCommentTypingTarget(event.target)) return;
  if (!collectTerminalSelectionCommentContext() && !armedTerminalSelectionContext) {
    hideTerminalSelectionCommentHint();
    return;
  }

  event.preventDefault();
  event.stopPropagation();
  if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
  if (paste) {
    // Seed the bubble with the clipboard. The selection survives the async read:
    // output is frozen while a selection exists, and the paste never reaches the
    // terminal (prevented above).
    navigator.clipboard.readText().catch(() => '').then((text) => {
      openTerminalSelectionComment({ initialComment: text || '', seedFrom: 'paste' });
    });
    return;
  }
  openTerminalSelectionComment({ initialComment: event.key, seedFrom: 'key' });
}

function getActiveTerminalCommentText() {
  return activeTerminalComment && activeTerminalComment.textarea
    ? activeTerminalComment.textarea.value.trim()
    : '';
}

function buildQueuedTerminalComment(context, comment, highlight, existing = null) {
  return {
    id: existing && Number.isFinite(existing.id) ? existing.id : ++terminalCommentIdSeq,
    // Authoring order, which is what terminal-annotations sorts on — the id
    // sequence IS that order, so it needs no clock (it used to be a wall-clock
    // stamp with the sequence as a fractional tiebreaker, which ordered the
    // same right up until the clock stepped backwards).
    createdAt: existing && Number.isFinite(existing.createdAt) ? existing.createdAt : terminalCommentIdSeq,
    ...context,
    comment,
    highlight,
  };
}

function getPendingTerminalCommentCount() {
  return queuedTerminalComments.length + (getActiveTerminalCommentText() ? 1 : 0);
}

function isTerminalCommentQueueMode() {
  return queuedTerminalComments.length > 0
    || !!(activeTerminalComment && activeTerminalComment.queueMode);
}

function disposeQueuedTerminalComment(comment) {
  try {
    if (comment && comment.highlight) comment.highlight.dispose();
  } catch {}
}

function insertQueuedTerminalComment(comment, index) {
  const targetIndex = Number.isInteger(index)
    ? Math.max(0, Math.min(index, queuedTerminalComments.length))
    : queuedTerminalComments.length;
  queuedTerminalComments.splice(targetIndex, 0, comment);
  updateTerminalCommentFooter();
}

function getQueuedTerminalCommentContext(comment) {
  if (!comment || typeof comment !== 'object') return {};
  if (comment.kind === 'selection') {
    return {
      kind: 'selection',
      selectedText: comment.selectedText,
      selection: comment.selection,
      contextLines: comment.contextLines,
      targetRow: comment.targetRow,
    };
  }
  return {
    kind: 'line',
    targetLine: comment.targetLine,
    targetRow: comment.targetRow,
  };
}

// Queued comments rest as their passage highlights and ruler ticks, leaving the
// output readable. The footer count opens one editor at a time, walking the
// buffer top-down. Track the last comment by id: opening it takes it out of the
// queue until the editor is left, so an array index would skip or repeat notes.
let lastRevealedTerminalCommentId = null;

function revealNextQueuedTerminalComment() {
  // Repeated clicks save the editor being left before choosing the next note.
  if (getActiveTerminalCommentText()) {
    queueActiveTerminalCommentDraft();
  } else if (activeTerminalComment) {
    closeTerminalComment({
      focusTerminal: false,
      restoreQueuedDraft: !!activeTerminalComment.queueMode,
    });
  }

  const ordered = queuedTerminalComments
    .filter((c) => Number.isFinite(c.targetRow))
    .sort((a, b) => a.targetRow - b.targetRow || a.id - b.id);
  if (!ordered.length) return;
  const previousIndex = ordered.findIndex((c) => c.id === lastRevealedTerminalCommentId);
  const target = ordered[(previousIndex + 1) % ordered.length];
  lastRevealedTerminalCommentId = target.id;
  // Centred, like a search hit: the comment is usually about the lines around
  // its anchor, so landing it at the viewport edge would hide the context.
  // Beside a view's document two sides of the buffer are on the screen, and
  // a passage that is already shown stays where the reader has it.
  if (!(terminalDock.isDocked() && terminalRowBox(target.targetRow))) {
    terminal.scrollToLine(Math.max(0, target.targetRow - Math.floor(terminal.rows / 2)));
  }
  openQueuedTerminalCommentForEdit(target);
}

function ensureTerminalCommentFooter() {
  ensureTerminalCommentStyles();
  if (terminalCommentFooter) return terminalCommentFooter;

  const footer = document.createElement('div');
  footer.className = 'terminal-comment-footer';

  const count = document.createElement('button');
  count.type = 'button';
  count.className = 'terminal-comment-footer-count';
  count.addEventListener('click', () => revealNextQueuedTerminalComment());

  // Send belongs here because a queued batch can outlive every composer. The
  // composer's Enter still flushes, but that only reaches a batch you are
  // actively adding to; queue a few comments and walk away and Enter is nowhere,
  // which left Discard as the only control that still worked on the batch.
  const sendButton = document.createElement('button');
  sendButton.type = 'button';
  sendButton.className = 'terminal-comment-footer-send';
  sendButton.textContent = 'Send';

  // Send's sibling: the same batch into the CLI input, unsubmitted, for the
  // user to finish (comment-ui's toPromptAction; the composer carries the chord).
  const toPromptButton = document.createElement('button');
  toPromptButton.type = 'button';
  toPromptButton.textContent = 'To prompt';
  toPromptButton.title = toPromptAction(() => {}).title;

  const discardButton = document.createElement('button');
  discardButton.type = 'button';
  discardButton.textContent = 'Discard';

  footer.append(count, sendButton, toPromptButton, discardButton);
  footer._count = count;
  footer._sendButton = sendButton;
  footer._toPromptButton = toPromptButton;
  footer._discardButton = discardButton;

  const stopTerminalEvent = (e) => e.stopPropagation();
  footer.addEventListener('mousedown', stopTerminalEvent);
  footer.addEventListener('click', stopTerminalEvent);
  footer.addEventListener('dblclick', stopTerminalEvent);
  const flush = (opts) => {
    sendButton.disabled = true; // guards a double click through the async send
    toPromptButton.disabled = true;
    Promise.resolve(submitTerminalCommentBatch(opts)).finally(() => {
      if (terminalCommentFooter === footer) { sendButton.disabled = false; toPromptButton.disabled = false; }
    });
  };
  sendButton.addEventListener('click', () => flush());
  toPromptButton.addEventListener('click', () => flush({ toPrompt: true }));
  discardButton.addEventListener('click', () => discardTerminalCommentBatch());

  document.body.appendChild(footer);
  terminalCommentFooter = footer;
  return footer;
}

function updateTerminalCommentFooter() {
  publishTerminalState();
  terminalDock.repaint(); // a mark may have come or gone in the rows the dock draws
  // Beside a view's document the view's own bar counts them and sends them
  // (markdown-viewer.js, terminalComments).
  if (!isTerminalCommentQueueMode() || terminalDock.isDocked()) {
    if (terminalCommentFooter) {
      terminalCommentFooter.remove();
      terminalCommentFooter = null;
    }
    return;
  }

  const footer = ensureTerminalCommentFooter();
  const count = getPendingTerminalCommentCount();
  // Only queued drafts have a row to go to; the one being written is already in
  // front of you, so with nothing else pending the count stays a plain readout.
  const reachable = queuedTerminalComments.filter((c) => Number.isFinite(c.targetRow)).length;
  footer._count.textContent = `${count} comment${count === 1 ? '' : 's'}`;
  footer._count.disabled = reachable === 0;
  footer._count.title = reachable ? 'Open the next unsent comment' : '';
}

function queueActiveTerminalCommentDraft() {
  const comment = getActiveTerminalCommentText();
  if (!activeTerminalComment || !comment) return false;
  const source = activeTerminalComment;

  const queued = buildQueuedTerminalComment(
    source.context,
    comment,
    source.highlight,
    source.originalQueuedComment || source,
  );
  source.highlight = null;
  insertQueuedTerminalComment(queued, source.queueIndex);
  closeTerminalComment({ focusTerminal: false });
  updateTerminalCommentFooter();
  return true;
}

function getActiveTerminalCommentRecord() {
  const comment = getActiveTerminalCommentText();
  if (!activeTerminalComment || !comment) return null;
  return buildQueuedTerminalComment(
    activeTerminalComment.context,
    comment,
    null,
    activeTerminalComment.originalQueuedComment || activeTerminalComment,
  );
}

function getPendingTerminalCommentRecords() {
  const activeRecord = getActiveTerminalCommentRecord();
  if (!activeRecord) return [...queuedTerminalComments];

  const comments = [...queuedTerminalComments];
  if (activeTerminalComment && activeTerminalComment.queueMode) {
    const index = Number.isInteger(activeTerminalComment.queueIndex)
      ? Math.max(0, Math.min(activeTerminalComment.queueIndex, comments.length))
      : comments.length;
    comments.splice(index, 0, activeRecord);
    return comments;
  }

  comments.push(activeRecord);
  return comments;
}

function restoreQueuedTerminalCommentDraft(comment) {
  if (!comment || !comment.originalQueuedComment) return false;
  const restored = comment.originalQueuedComment;
  restored.highlight = comment.highlight;
  comment.highlight = null;
  insertQueuedTerminalComment(restored, comment.queueIndex);
  return true;
}

function clearQueuedTerminalComments() {
  for (const comment of queuedTerminalComments) {
    disposeQueuedTerminalComment(comment);
  }
  queuedTerminalComments.length = 0;
  updateTerminalCommentFooter();
}

function discardTerminalCommentBatch() {
  closeTerminalComment();
  clearQueuedTerminalComments();
}

async function submitTerminalCommentBatch({ toPrompt = false } = {}) {
  const comments = getPendingTerminalCommentRecords();
  if (comments.length === 0) return;

  // Called from the composer's Enter (which already disabled its own button) and
  // not from a footer button anymore, so there's nothing here to toggle.
  const message = buildTerminalCommentBatchMessage(comments);
  try {
    const result = await window.pty.submitInlineComment(message, { toPrompt });
    if (!result || !result.success) {
      showToast((result && result.error) || 'Could not send comments');
      return;
    }

    finishTerminalCommentBatch(comments);
    showToast(toPrompt
      ? 'In the prompt — finish and press Enter'
      : (comments.length === 1 ? 'Comment sent' : `${comments.length} comments sent`));
    try { terminal.focus(); } catch {}
  } catch (error) {
    showToast(error && error.message ? error.message : 'Could not send comments');
  }
}

// The batch has reached the CLI: its composer, its marks and the hold on the
// output go.
function finishTerminalCommentBatch(comments) {
  closeTerminalComment({ focusTerminal: false });
  for (const comment of comments) {
    disposeQueuedTerminalComment(comment);
  }
  queuedTerminalComments.length = 0;
  updateTerminalCommentFooter();
  clearTerminalSelection();
  unfreezeTerminalOutput('comment-batch-sent');
}

// A Send from a view's document takes the comments waiting on the terminal
// beside it along, in the one message: every Send is a Send all, and the
// view's bar counts both kinds as what a Send takes (markdown-viewer.js).
// Main puts the terminal's part before the document's pointer (`lead`).
async function submitMarkdownThreadsWithTerminal(payload) {
  const comments = terminalDock.isDocked() ? getPendingTerminalCommentRecords() : [];
  if (!comments.length) return window.pty.mdAddThreads(payload);
  const result = await window.pty.mdAddThreads({ ...payload, lead: buildTerminalCommentBatchMessage(comments) });
  if (result && result.success) {
    finishTerminalCommentBatch(comments);
    result.terminalComments = comments.length;
  }
  return result;
}

function closeTerminalComment({ focusTerminal = true, restoreQueuedDraft = false } = {}) {
  if (!activeTerminalComment) return;
  const comment = activeTerminalComment;
  activeTerminalComment = null;
  terminalCommentOpenToken++;
  const restoredQueuedDraft = restoreQueuedDraft
    ? restoreQueuedTerminalCommentDraft(comment)
    : false;

  try {
    if (comment.bubble) comment.bubble.remove();
  } catch {}
  try {
    if (comment.highlight && !restoredQueuedDraft) comment.highlight.dispose();
  } catch {}
  if (comment.onPageFocus) {
    document.removeEventListener('focusout', comment.onPageFocus, true);
  }
  if (comment.onOutsidePointerDown) {
    document.removeEventListener('pointerdown', comment.onOutsidePointerDown, true);
  }
  if (comment.onDocumentKeyDown) {
    document.removeEventListener('keydown', comment.onDocumentKeyDown, true);
  }

  clearTerminalSelection();
  if (focusTerminal) {
    try { terminal.focus(); } catch {}
  }
  updateTerminalCommentFooter();
  armTerminalFreezeIdleTimer(); // comment closed — re-arm the idle thaw if still bare-frozen
}


function openTerminalCommentEditor({
  context,
  highlight,
  anchorX,
  anchorY,
  initialComment = '',
  seedFrom,
  queueMode = false,
  queueIndex = null,
  originalQueuedComment = null,
} = {}) {
  // The composer anchors to on-screen rows — hold the view still while it's up.
  // Same live-output gate as the press path: idle output needs no hold. The
  // selection that fed this composer has usually frozen the view already; this
  // covers a composer opened from an idle-output selection that then went live.
  if (Date.now() - lastTerminalOutputAt <= TERMINAL_LIVE_OUTPUT_MS) {
    freezeTerminalOutput('comment-editor-open');
  }
  hideTerminalSelectionCommentHint();
  ensureTerminalCommentStyles();
  const bubble = document.createElement('div');
  bubble.className = 'terminal-comment-bubble';

  // Two exits: Escape backs out of the session (a revisited queued comment
  // survives as its mark); Discard destroys the comment — the typed draft,
  // and on a revisit the queued original too. Same grammar as the md bubble.
  const cancel = () => closeTerminalComment({ restoreQueuedDraft: queueMode });
  const discard = () => closeTerminalComment();
  // Enter always sends; queueing happens by moving away from the composer. So the
  // primary flushes everything — this comment plus anything already queued.
  // Beside a view's document, or a review's page, that takes what waits
  // there too.
  const queuedCount = queuedTerminalComments.length
    + (terminalDock.isDocked() && markdownViewer && markdownViewer.waitingCount ? markdownViewer.waitingCount() : 0)
    + (terminalDock.isDocked() && webViewer && webViewer.waitingCount ? webViewer.waitingCount() : 0);
  const primaryLabel = queuedCount > 0 ? `Send all (${queuedCount + 1})` : 'Send';
  // Shared composer (comment-ui), dark variant so it sits on the terminal bubble.
  // The bubble, positioning, outside-click and queue/draft stay terminal-local;
  // only the textarea + buttons come from the shared piece. submit() is forward-
  // referenced — the action only fires after it's assigned.
  const composer = createComposer({
    theme: 'dark',
    placeholder: 'Comment...',
    seed: initialComment,
    seedFrom,
    rows: 3,
    onCancel: cancel,
    onInput: () => updateTerminalCommentFooter(),
    actions: [
      { label: 'Discard', onClick: discard },
      { label: primaryLabel, primary: true, title: 'Enter', onClick: () => submit() },
      toPromptAction(() => submit({ toPrompt: true })),
    ],
  });
  composer.textarea.spellcheck = true;
  const dragHandle = document.createElement('div');
  dragHandle.className = 'terminal-comment-drag';
  dragHandle.title = 'Drag to move';
  makeBubbleDraggable(bubble, dragHandle);
  bubble.appendChild(dragHandle);
  bubble.appendChild(composer.root);

  const stopTerminalEvent = (e) => e.stopPropagation();
  bubble.addEventListener('mousedown', stopTerminalEvent);
  bubble.addEventListener('click', stopTerminalEvent);
  bubble.addEventListener('dblclick', stopTerminalEvent);
  bubble.addEventListener('keydown', stopTerminalEvent);

  const openToken = ++terminalCommentOpenToken;
  const onOutsidePointerDown = (e) => {
    if (terminalCommentOpenToken !== openToken) return;
    if (bubble.contains(e.target)) return;
    if (terminalCommentFooter && terminalCommentFooter.contains(e.target)) return;
    if (terminalCommentSelectionHint && terminalCommentSelectionHint.contains(e.target)) return;
    if (getActiveTerminalCommentText()) {
      queueActiveTerminalCommentDraft();
      return;
    }
    closeTerminalComment({ focusTerminal: false, restoreQueuedDraft: queueMode });
  };
  // A press in a page of the web viewer (a review beside the terminal in
  // the three columns) is the page's process's, and reaches this document
  // only as the composer losing the keyboard to the page's element: that is
  // the press outside.
  const onPageFocus = (e) => {
    if (!bubble.contains(e.target)) return;
    setTimeout(() => {
      const active = document.activeElement;
      if (active && active.tagName === 'WEBVIEW') onOutsidePointerDown({ target: active });
    }, 0);
  };
  const onDocumentKeyDown = (e) => {
    if (terminalCommentOpenToken !== openToken) return;
    if (e.key !== 'Escape') return;
    e.preventDefault();
    closeTerminalComment({ restoreQueuedDraft: queueMode });
  };

  activeTerminalComment = {
    bubble,
    highlight,
    context,
    textarea: composer.textarea,
    sendButton: composer.primaryButton,
    onOutsidePointerDown,
    onPageFocus,
    onDocumentKeyDown,
    queueMode,
    queueIndex,
    originalQueuedComment,
  };
  armTerminalFreezeIdleTimer(); // a comment is now open — disarm the idle auto-thaw
  document.body.appendChild(bubble);
  raise(bubble); // over a view that has the terminal beside its document (top-layer.js)
  positionTerminalCommentBubble(bubble, anchorX, anchorY);
  // Listening starts now, not a tick later: a deferred start left a gap (a
  // tick behind a busy main thread can be tens of ms) in which a click away
  // went unseen and the bubble stayed up. The gesture that opened the bubble
  // cannot close it: a listener added during an event's dispatch does not
  // see that event.
  document.addEventListener('pointerdown', onOutsidePointerDown, true);
  document.addEventListener('focusout', onPageFocus, true);
  document.addEventListener('keydown', onDocumentKeyDown, true);

  const submit = async ({ toPrompt = false } = {}) => {
    const comment = composer.textarea.value.trim();
    if (composer.primaryButton.disabled) return;
    // An empty box is no comment, but "Send all" still means the queued ones:
    // flush them and let the empty draft close with the batch (the md
    // viewer's rule). Empty with nothing queued has nothing to send.
    if (!comment && queuedTerminalComments.length === 0) return;
    composer.primaryButton.disabled = true; // also guards against a double Enter

    // Beside a view's document a Send is a Send all for both: what waits in
    // the document goes with this, in the one message
    // (submitMarkdownThreadsWithTerminal).
    if (terminalDock.isDocked() && markdownViewer && markdownViewer.hasWaiting && markdownViewer.hasWaiting()) {
      await markdownViewer.sendWaiting({ toPrompt });
      if (activeTerminalComment) composer.primaryButton.disabled = false; // not sent; still open
      return;
    }
    // Beside a review, the same: what waits in its page goes with this, the
    // page sending with the terminal's comments before its pointer
    // (web-viewer.js, sendWaiting). The page has nothing to send: this one
    // goes by itself.
    if (terminalDock.isDocked() && webViewer && webViewer.isColumnView && webViewer.isColumnView()) {
      const outcome = await webViewer.sendWaiting({ toPrompt });
      if (outcome !== 'nothing') {
        if (activeTerminalComment) composer.primaryButton.disabled = false; // not sent; still open
        return;
      }
    }

    // Enter always sends. If earlier comments were queued (by moving away from
    // them), flush the whole batch with this one; otherwise send this one alone.
    if (queuedTerminalComments.length > 0) {
      await submitTerminalCommentBatch({ toPrompt });
      if (activeTerminalComment) composer.primaryButton.disabled = false; // batch failed; still open
      return;
    }

    const message = buildTerminalCommentMessage({ ...context, comment });
    try {
      const result = await window.pty.submitInlineComment(message, { toPrompt });
      if (!result || !result.success) {
        showToast((result && result.error) || 'Could not send comment');
        composer.primaryButton.disabled = false;
        return;
      }
      closeTerminalComment();
      unfreezeTerminalOutput('comment-sent');
      showToast(toPrompt ? 'In the prompt — finish and press Enter' : 'Comment sent');
    } catch (error) {
      showToast(error && error.message ? error.message : 'Could not send comment');
      composer.primaryButton.disabled = false;
    }
  };

  updateTerminalCommentFooter();
  composer.focus();
  return true;
}

function openQueuedTerminalCommentForEdit(comment) {
  if (!comment) return false;

  const queueIndex = queuedTerminalComments.indexOf(comment);
  if (queueIndex === -1) return false;

  queuedTerminalComments.splice(queueIndex, 1);

  const highlight = comment.highlight;
  comment.highlight = null;

  const box = terminalRowBox(comment.targetRow);
  const anchorY = box ? box.top : window.innerHeight / 2;
  // At home the editor keeps to the window's right, clear of the passage;
  // beside a view's document it opens under its passage, on the passage's
  // own side.
  const anchorX = terminalDock.isDocked() && box ? Math.max(14, box.left + 16) : Math.max(14, window.innerWidth - 360);
  return openTerminalCommentEditor({
    context: getQueuedTerminalCommentContext(comment),
    highlight,
    anchorX,
    anchorY,
    initialComment: comment.comment,
    queueMode: true,
    queueIndex,
    originalQueuedComment: comment,
  });
}

function openTerminalSelectionComment({ initialComment = '', seedFrom } = {}) {
  const context = collectTerminalSelectionCommentContext() || armedTerminalSelectionContext;
  if (!context) return false;
  clearTerminalSelection();

  if (getActiveTerminalCommentText()) {
    queueActiveTerminalCommentDraft();
  } else {
    closeTerminalComment({
      focusTerminal: false,
      restoreQueuedDraft: !!(activeTerminalComment && activeTerminalComment.queueMode),
    });
  }

  hideTerminalSelectionCommentHint();
  // Under the passage's last row, in from the left edge of the rows it is in
  // (the terminal's at home, a side's beside a view's document).
  const endRow = getSelectionEndRow(context.visualRange || context.selection);
  const box = terminalRowBox(endRow == null ? context.targetRow : endRow);
  const top = box ? box.top : null;
  const rect = box || screenElement.getBoundingClientRect();
  // Ruler tick from the moment a comment is being written: this highlight is
  // handed to the queued draft if the composer is left, so the mark and the
  // unsent work have the same lifetime.
  const highlight = createTerminalSelectionHighlight(context.visualRange, { ruler: true });

  return openTerminalCommentEditor({
    context,
    highlight,
    anchorX: Math.max(14, rect.left + 16),
    anchorY: top == null ? rect.top + 20 : top,
    initialComment,
    seedFrom,
    queueMode: queuedTerminalComments.length > 0,
  });
}

function snapTerminalSelectionToWords() {
  if (!terminal.hasSelection()) return;
  const snapped = snapTerminalSelection(terminal.buffer.active, terminal.cols,
    normalizeTerminalSelectionRange(terminal.getSelectionPosition()));
  if (snapped) selectTerminalRange(snapped.start, snapped.end);
}

function selectTerminalRange(start, end) {
  if (!start || !end) return;
  let rangeStart = start;
  let rangeEnd = end;
  if (
    rangeEnd.bufferRow < rangeStart.bufferRow ||
    (rangeEnd.bufferRow === rangeStart.bufferRow && rangeEnd.col < rangeStart.col)
  ) {
    rangeStart = end;
    rangeEnd = start;
  }

  const length = Math.max(
    1,
    (rangeEnd.bufferRow - rangeStart.bufferRow) * terminal.cols + (rangeEnd.col - rangeStart.col) + 1,
  );
  terminal.select(rangeStart.col, rangeStart.bufferRow, length);
}

function handleShiftSelectionMouseDown(event) {
  if (event.button !== 0 || !event.shiftKey || event.detail !== 1) return false;
  const start = getMouseBufferPosition(event);
  if (!start) return false;

  event.preventDefault();
  event.stopPropagation();
  if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
  hideTerminalSelectionCommentHint();
  clearTerminalSelection();
  selectTerminalRange(start, start);

  const onMove = (moveEvent) => {
    moveEvent.preventDefault();
    moveEvent.stopPropagation();
    const next = getMouseBufferPosition(moveEvent);
    if (next) selectTerminalRange(start, next);
  };
  const onUp = (upEvent) => {
    upEvent.preventDefault();
    upEvent.stopPropagation();
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('mouseup', onUp, true);
    scheduleTerminalSelectionCommentHint();
  };

  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('mouseup', onUp, true);
  return true;
}

// True when the press lands in the input box pinned at the bottom (see
// TERMINAL_PROMPT_AREA_MAX_ROWS). Anchored to the input line (the cursor) so it
// tracks the box as it grows, clamped to the bottom strip so a cursor sitting
// high in the output still only exempts where the box is. Scrolled up into
// history the cursor falls below the viewport, so nothing there counts.
function isPromptAreaMouseEvent(event) {
  const coords = terminal?._core?._mouseService?.getCoords?.(
    event, screenElement, terminal.cols, terminal.rows,
  );
  if (!coords) return false;
  const clickRow = coords[1] - 1; // 0-based row within the viewport
  const buffer = terminal.buffer.active;
  const cursorRow = buffer.baseY + buffer.cursorY - buffer.viewportY; // input line, viewport-relative
  const exemptStart = Math.max(cursorRow - 1, terminal.rows - TERMINAL_PROMPT_AREA_MAX_ROWS);
  return clickRow >= exemptStart;
}

// True while the running CLI has mouse reporting enabled (alt-screen TUIs like
// copilot): xterm forwards mouse gestures to the app instead of selecting.
function isAppMouseCaptureActive() {
  try { return !!terminal._core.coreMouseService.areMouseEventsActive; } catch { return false; }
}

// Pressing on streaming output freezes the local view, so the text you're about
// to select stops moving — but only once the press declares text intent: it
// moved past the drag threshold (a selection starting) or it's still held down
// after a beat. A quick click never freezes, so tapping a link opens it without
// also pausing the stream. Shift presses freeze immediately: shift declares
// selection intent at mousedown. Idle output (nothing recent) is left alone —
// there's nothing to hold still — and so is the bottom input box, where a press
// means "back to the input," not "comment on this."
const TERMINAL_FREEZE_HOLD_MS = 200;
let pendingFreezePress = null;

function clearPendingFreezePress() {
  if (!pendingFreezePress) return;
  clearTimeout(pendingFreezePress.timer);
  document.removeEventListener('mousemove', pendingFreezePress.onMove, true);
  document.removeEventListener('mouseup', pendingFreezePress.onUp, true);
  pendingFreezePress = null;
}

// drawn: the press is on a row the dock draws beside a view's document
// (terminal-dock.js), which is output and never the input box.
function armPressFreeze(event, { drawn = false } = {}) {
  if (event.button !== 0 || terminalOutputFrozen) return;
  if (Date.now() - lastTerminalOutputAt > TERMINAL_LIVE_OUTPUT_MS) return;
  if (!drawn && isPromptAreaMouseEvent(event)) return;
  if (event.shiftKey) {
    freezeTerminalOutput('shift-press');
    return;
  }
  // A double/triple click is xterm's word/line select: selection intent is
  // already declared, so freeze now rather than waiting out the hold — the word
  // under the pointer must not scroll away mid-gesture.
  if (event.detail >= 2) {
    freezeTerminalOutput('multi-click');
    return;
  }
  // While the CLI owns the mouse, a plain press/drag is the app's gesture and
  // can't start a local selection — there is nothing to freeze for. Shift
  // (above) stays: that's the local-selection escape hatch under capture.
  if (isAppMouseCaptureActive()) return;
  clearPendingFreezePress();
  const press = {
    x: event.clientX,
    y: event.clientY,
    timer: setTimeout(() => {
      clearPendingFreezePress();
      freezeTerminalOutput('held-press');
    }, TERMINAL_FREEZE_HOLD_MS),
    onMove: (moveEvent) => {
      if (
        Math.abs(moveEvent.clientX - press.x) > DEFAULT_DRAG_THRESHOLD_PX
        || Math.abs(moveEvent.clientY - press.y) > DEFAULT_DRAG_THRESHOLD_PX
      ) {
        clearPendingFreezePress();
        freezeTerminalOutput('drag');
      }
    },
    onUp: () => clearPendingFreezePress(),
  };
  pendingFreezePress = press;
  document.addEventListener('mousemove', press.onMove, true);
  document.addEventListener('mouseup', press.onUp, true);
}
screenElement.addEventListener('mousedown', (event) => armPressFreeze(event), true);

// A plain press on the terminal dismisses an armed type-to-comment pill, the
// same way a click clears a native selection. Mouse-captured TUIs clear the
// selection themselves (report → user input), so with the armed snapshot now
// surviving that, dismissal needs its own gesture.
screenElement.addEventListener('mousedown', (event) => {
  if (event.button !== 0 || event.shiftKey) return;
  hideTerminalSelectionCommentHint();
}, true);

// Right-click types into the prompt. With text selected it types the
// selection, wherever the click lands: the highlight is what you see as
// chosen, and a drag's word snap (terminal-word-snap.js) can leave the pointer
// just past it. It arrives as the copy chord's message text
// (src/smart-copy.js), as copy and paste would bring it, and the paste clears
// the selection as a copy does. With nothing selected it types the
// whitespace-delimited token under the pointer — grab a path/branch/identifier
// for the command you're mid-typing. Either way a separating space is added
// when the cursor sits against a half-typed argument. It goes through paste(),
// so the typing rules apply: a frozen view resumes and the viewport snaps back
// to the prompt. A right-click with nothing to type keeps its old meaning:
// escape a frozen view (and while a comment bubble is open it ONLY escapes — a
// stray right-click must not type into the shell mid-comment).
function handleTerminalContextMenu(event) {
  const text = activeTerminalComment ? '' : (terminalSelectionPasteText() || getWordAtMouseEvent(event));
  if (!text && !terminalOutputFrozen) return;
  event.preventDefault();
  event.stopPropagation();
  if (text) {
    terminal.paste(pastedTextNeedsLeadingSpace() ? ` ${text}` : text);
    terminal.focus();
    return;
  }
  cancelTerminalFreeze('right-click');
}

// The selection as message text, the copy chord's (src/smart-copy.js): the
// live selection, or the snapshot an armed pill still shows where the CLI's
// mouse capture cleared it. '' with nothing selected.
function terminalSelectionPasteText() {
  let source;
  if (terminal.hasSelection()) {
    const start = terminal.getSelectionPosition()?.start;
    source = { text: terminal.getSelection(), startColumn: start && Number.isFinite(start.x) ? start.x : 0 };
  } else {
    source = armedTerminalSelection();
  }
  return source ? smartCopyText(source.text, { cols: terminal.cols, startColumn: source.startColumn }) : '';
}

screenElement.addEventListener('contextmenu', handleTerminalContextMenu, true);
// The same on a row the dock draws beside a view's document.
document.addEventListener('contextmenu', (event) => {
  if (terminalDock.cellAt(event)) handleTerminalContextMenu(event);
}, true);

// xterm fires onSelectionChange on mouse UP, never while the drag is in flight,
// so the mark has to follow the drag itself. Without this, a growing selection
// is painted by xterm's own colour alone — precisely what cannot carry it over a
// cell with a background of its own, or under one of our span decorations, which
// the DOM renderer lets suppress the selection paint. The band then looked like
// it only arrived on release, and only over part of the row.
//
// Named at module scope, not closed over per press: re-adding the same listener
// is a no-op, so a drag that never reports its mouseup (focus lost mid-drag)
// leaves one dormant pair behind rather than one per press.
//
// Beside a view's document the drag may leave the terminal's own rows for
// the ones the dock draws (terminal-dock.js), where xterm's own drag knows
// of no cell: from the first such row the selection is set from the cell
// pressed to the cell under the pointer, in either kind of row, and setting
// it ends xterm's drag (SelectionService.setSelection).
let terminalPressAnchor = null; // the cell pressed, while docked
let terminalPressTaken = false;
const onTerminalDragMove = (event) => {
  if (terminalPressAnchor && event && event.buttons === 1 && (terminalPressTaken || terminalDock.cellAt(event))) {
    const next = cellUnderPointer(event);
    if (next) {
      terminalPressTaken = true;
      selectTerminalRange(terminalPressAnchor, next);
    }
  }
  scheduleLiveTerminalMarkSync();
};
let terminalPressClicks = 0; // the press's click count: a drag is a single press
const onTerminalDragEnd = (event) => {
  document.removeEventListener('mousemove', onTerminalDragMove, true);
  document.removeEventListener('mouseup', onTerminalDragEnd, true);
  terminalPressAnchor = null;
  terminalPressTaken = false;
  scheduleLiveTerminalMarkSync();
  // A drag covers whole words (terminal-word-snap.js), once xterm's own
  // mouseup has finished the selection. A double- or triple-click keeps
  // xterm's word (a whole path or URL) and line.
  if (event && event.button === 0 && terminalPressClicks === 1) setTimeout(snapTerminalSelectionToWords, 0);
  // The pill cannot rely on onSelectionChange alone. xterm's mouse path fires
  // it only when the released selection differs from the last one it FIRED,
  // and clearSelection() fires without updating that memory (5.5.0,
  // SelectionService._fireEventIfSelectionChanged vs clearSelection). So after
  // Esc or a copy clears a selection, the identical drag paints a selection
  // and fires nothing, and the pill never came back. (A plain click in between
  // resets that memory, which is why clicking away first always worked, and
  // why a double-click is unaffected: its first press is that click.) The
  // release itself is the moment the event stood for; the model is final by
  // the time it bubbles here, and a duplicate schedule only resets the debounce.
  if (event && event.button === 0 && terminal.hasSelection()) scheduleTerminalSelectionCommentHint();
};

screenElement.addEventListener('mousedown', (event) => {
  terminalPressClicks = event.detail;
  terminalPressTaken = false;
  terminalPressAnchor = terminalDock.isDocked() && event.button === 0 && !event.shiftKey && !isAppMouseCaptureActive()
    ? cellUnderPointer(event) : null;
  handleShiftSelectionMouseDown(event);
  document.addEventListener('mousemove', onTerminalDragMove, true);
  document.addEventListener('mouseup', onTerminalDragEnd, true);
}, true);

// Alt-screen notice (alt-screen-notice.js): when a fullscreen CLI takes the
// conversation off the scrollback, where commenting and search cannot reach
// it, say so once.
// onBufferChange fires on every switch either way, so the dwell timer is reset
// each time and only an alternate screen that stays lands the notice. The
// question is asked when the timer fires rather than when the buffer changed:
// a CLI reaches the alternate screen before main has told us which CLI it is,
// and by the end of the dwell it has.
let altScreenNoticed = false;
let altScreenDwellTimer = null;
terminal.buffer.onBufferChange(() => {
  clearTimeout(altScreenDwellTimer);
  if (terminal.buffer.active.type !== 'alternate') return;
  altScreenDwellTimer = setTimeout(() => {
    if (!shouldNoticeAltScreen({
      cli: currentCli,
      bufferType: terminal.buffer.active.type,
      alreadyNoticed: altScreenNoticed,
    })) return;
    altScreenNoticed = true;
    showToast(altScreenNotice(currentCli), { variant: 'warn', sticky: true });
  }, NOTICE_DWELL_MS);
});

// The middle button: to where the CLI is writing, with the keyboard in it.
// Output held for a selection or for comments set aside is released first,
// as typing releases it: the end of held output is not where the CLI is.
function terminalToEnd() {
  if (terminalOutputFrozen) unfreezeTerminalOutput('middle-click');
  terminal.scrollToBottom();
  terminal.focus();
}
attachTerminalMouseShortcuts({ screenElement, toEnd: terminalToEnd });

screenElement.addEventListener('mousemove', (event) => {
  const match = getClickableMatchAtMouseEvent(event);
  setHoveredMatch(match, event);
  if (terminalOutputFrozen) {
    terminalFreezeMouseMoves++;
    if (match && match.patternName) terminalFreezeLastHover = match.patternName;
    armTerminalFreezeIdleTimer(); // presence over the frozen frame = engagement
  }
});

screenElement.addEventListener('mouseleave', () => {
  setHoveredMatch(null);
});

terminal.onSelectionChange(() => {
  scheduleLiveTerminalMarkSync();
  scheduleTerminalSelectionCommentHint();
});
// Esc resumes a frozen view (and abandons any in-progress comment) — the easy
// cancel. Registered before any composer's own Esc so it wins while frozen.
//
// It also disarms a pill on an unfrozen view: an armed pill owns the next
// printable key, so on idle output (select a word, then start typing a command)
// there has to be a way to hand that key back to the shell. Scoped to keystrokes
// aimed at the terminal, so Esc still closes a viewer or a picker that has focus.
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  // Under a view the key is the view's, but in the terminal beside its
  // document: there it resumes a held terminal and disarms a pill as at
  // home, before the CLI has it.
  if (document.querySelector('.at-fullscreen-surface')
      && !(terminalDock.isDocked() && terminalDock.owns(event.target))) return;
  // Esc in the search field means "close search", frozen or not — the input's
  // own handler does that, and closeSearchBar refocuses the terminal so the
  // next Esc reaches the freeze cancel below. Without this the frozen branch
  // swallows the key and yanks focus out of the search bar.
  if (event.target && event.target.closest && event.target.closest('#search-bar')) return;
  const disarmOnly = !terminalOutputFrozen;
  if (disarmOnly && !(terminalCommentSelectionHint && isSelectionCommentTypingTarget(event.target))) return;
  event.preventDefault();
  event.stopPropagation();
  if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
  if (disarmOnly) {
    clearTerminalSelection();
    hideTerminalSelectionCommentHint();
    return;
  }
  cancelTerminalFreeze('escape');
}, true);
document.addEventListener('keydown', handleSelectionCommentHintKeydown, true);

// Viewer links and modified clicks keep immediate mouseup activation. Plain
// clicks on IDE/OS targets wait for another press to declare selection intent.
// Nothing here prevents xterm's native selection events or freezes output.
function decorationNavigationContext(match) {
  if (match.patternName === 'diff_line') return diffLineFileContext(match);
  if (match.patternName === 'diff_block') return findCursorDiffHeader(match.bufferRow);
  if (match.patternName === 'line_ref') return resolveLineRefFileContext(match.bufferRow, match.start, match.end);
  if (CONTEXT_PATH_PATTERNS.has(match.patternName) || match.patternName.endsWith('_symbol')) {
    return findFileContext(match.bufferRow, match.start);
  }
  return null;
}

function nativeHyperlinkAtMouseEvent(event) {
  // xterm's public cell currently carries its extended OSC 8 attributes. Keep
  // this guarded like our other xterm-internal adapters. Its built-in provider
  // accepts only http(s) unless allowNonHttpProtocols is enabled (ours isn't).
  try {
    const position = getMouseBufferPosition(event);
    const cell = position?.buffer.getLine(position.bufferRow)?.getCell(position.col);
    const uri = terminal._core._oscLinkService.getLinkData(cell?.extended?.urlId)?.uri;
    return uri && /^https?:$/.test(new URL(uri).protocol) ? uri : null;
  } catch { return null; }
}

const decorationPress = createDecorationPressController({
  onPending: (match, ms) => setPendingMatch(match, ms),
  getDoubleClickMs: () => window.pty.getDoubleClickInterval(),
  holdMs: TERMINAL_FREEZE_HOLD_MS,
  canNavigate: (match) => !terminal.hasSelection() && !activeTerminalComment
    && !terminalCommentSelectionHint
    && match.pressBuffer === terminal.buffer.active
    && match.pressRowText === getRowText(match.bufferRow).text
    && match.pressContextPath === decorationNavigationContext(match),
  navigate: (match, options) => {
    // xterm still needs the mouseup to end its drag state. Clear only once a
    // navigation has actually won, never while a delayed click is pending.
    try { terminal.clearSelection(); } catch {}
    if (terminalOutputFrozen && !activeTerminalComment && !queuedTerminalComments.length) {
      unfreezeTerminalOutput('decoration-navigation');
    }
    if (typeof match.action === 'function') match.action(match, withClickFolders(match, options));
  },
});

// Capture at the document/window before selection, focus, and Esc handlers can
// stop propagation. A new press cancels on DOWN, including a second press that
// is held beyond the navigation deadline before its mouseup arrives.
document.addEventListener('mousedown', decorationPress.cancel, true);
window.addEventListener('keydown', decorationPress.cancel, true);
window.addEventListener('blur', decorationPress.cancel);
window.addEventListener('pagehide', decorationPress.cancel);
document.addEventListener('wheel', decorationPress.cancel, { capture: true, passive: true });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) decorationPress.cancel();
});
terminal.onData((data) => {
  // Focus/mouse reports and terminal query replies share onData with typing.
  // They must not cancel a click just because the CLI probes the terminal.
  // Real navigation keys are already caught by the keydown listener above.
  if (!(data.length > 1 && /^\u001b[\[\]OP_^]/.test(data))) decorationPress.cancel();
});
terminal.onResize(decorationPress.cancel);
terminal.buffer.onBufferChange(decorationPress.cancel);
terminal.onSelectionChange(() => {
  if (terminal.hasSelection()) decorationPress.cancel();
});
document.addEventListener('mousemove', (event) => {
  decorationPress.move({ x: event.clientX, y: event.clientY });
}, true);

function handleTerminalPress(event) {
  // Only a fresh sequence clears the OSC 8 guard. xterm activates a hyperlink on
  // every mouseup, so on a double click over a URL that is both a visible match
  // and an OSC 8 link, the second release would re-open what the first press
  // already navigated to.
  if (event.detail <= 1) pressConsumedByDecoration = false;
  let match = (event.button === 0 && !event.shiftKey)
    ? matchForPress(getClickableMatchAtMouseEvent(event), event)
    : null;
  let delayed = navigationNeedsDelay(match, event);
  if (delayed) {
    // A symbol/path caption may already be an OSC 8 hyperlink. Before plain
    // decoration clicks were enabled, its URL opened immediately via xterm.
    // Preserve that target and timing; Ctrl/Cmd keeps the decoration action.
    const uri = nativeHyperlinkAtMouseEvent(event);
    if (uri) {
      match = { ...match, action: (_match, options) => openUrlFromTerminal(uri, 'osc8', urlClickWantsExternal(uri, options.modifiers)) };
      delayed = false;
    }
  }
  if (match) {
    // Also suppress OSC 8 on a cancelled decoration drag/double click: its
    // independent mouseup activation must not bypass selection protection.
    pressConsumedByDecoration = true;
    if (delayed) {
      match.pressBuffer = terminal.buffer.active;
      match.pressRowText = getRowText(match.bufferRow).text;
      match.pressContextPath = decorationNavigationContext(match);
    }
  }
  decorationPress.down({
    button: event.button,
    shiftKey: event.shiftKey,
    match,
    x: event.clientX,
    y: event.clientY,
    detail: event.detail,
    delayed,
  });
}
screenElement.addEventListener('mousedown', handleTerminalPress);

// The rows the dock draws beside the document's column are rows of the terminal
// too, out of its window: a press on a link in one is a press on the link,
// and the link under the pointer is picked out as the terminal picks out its
// own (terminalDock.pick). Nothing is picked out while a button is down or
// while text is picked out in those rows: the pointer is selecting then.
let drawnLink = null; // { key, row, start, end }
function showDrawnLink() {
  terminalDock.pick(drawnLink
    ? { ...drawnLink, pending: !!pendingMatchMark && pendingMatchMark.key === drawnLink.key }
    : null);
}
function setDrawnLink(next) {
  const same = (a, b) => (!a && !b) || (!!a && !!b && a.key === b.key && a.row === b.row && a.start === b.start && a.end === b.end);
  if (same(drawnLink, next)) return;
  drawnLink = next;
  showDrawnLink();
}
// The cell of the buffer under the pointer beside a view's document,
// { bufferRow, col }: in a row the dock draws, or in one of the terminal's
// own; null anywhere else (over the document, the view's bar).
function cellUnderPointer(event) {
  const drawn = terminalDock.cellAt(event);
  if (drawn) return { bufferRow: drawn.row, col: drawn.col };
  if (!terminalDock.owns(event.target)) return null;
  const at = getMouseBufferPosition(event);
  return at ? { bufferRow: at.bufferRow, col: at.col } : null;
}
// The word under a cell, as cells of its row: what is between two blanks.
function wordCellsAt(bufferRow, col) {
  const line = terminal.buffer.active.getLine(bufferRow);
  if (!line) return null;
  const blank = (x) => { const cell = line.getCell(x); return !cell || !cell.getChars().trim(); };
  if (blank(col)) return null;
  let start = col;
  let end = col;
  while (start > 0 && !blank(start - 1)) start -= 1;
  while (end < terminal.cols - 1 && !blank(end + 1)) end += 1;
  return { start, end };
}
// A press on a row the dock draws is a press on the terminal's text, and
// what it picks out is the terminal's own selection: the one a copy, a
// search and a comment take, and the one that runs on into the terminal's
// own rows. A drag picks out from the cell pressed to the cell under the
// pointer, on either side and in either kind of row; a double click a word,
// a triple click its row. The page's own selection is not used here (the
// rows are not selectable): it would stop where the terminal's rows begin.
function handleDrawnRowsPress(event) {
  if (event.button !== 0) return;
  const anchor = cellUnderPointer(event);
  if (!anchor) return;
  event.preventDefault();
  hideTerminalSelectionCommentHint();
  armPressFreeze(event, { drawn: true });
  const word = event.detail === 2 ? wordCellsAt(anchor.bufferRow, anchor.col) : null;
  if (word) selectTerminalRange({ bufferRow: anchor.bufferRow, col: word.start }, { bufferRow: anchor.bufferRow, col: word.end });
  else if (event.detail >= 3) selectTerminalRange({ bufferRow: anchor.bufferRow, col: 0 }, { bufferRow: anchor.bufferRow, col: terminal.cols - 1 });
  else clearTerminalSelection();
  let moved = false;
  const onMove = (move) => {
    const next = cellUnderPointer(move);
    if (!next || (!moved && next.bufferRow === anchor.bufferRow && next.col === anchor.col)) return;
    moved = true;
    selectTerminalRange(anchor, next);
    scheduleLiveTerminalMarkSync();
  };
  const onUp = (up) => {
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('mouseup', onUp, true);
    if (up.button !== 0) return;
    // A drag covers whole words, as one in the terminal's own rows does.
    if (moved) snapTerminalSelectionToWords();
    scheduleLiveTerminalMarkSync();
    if (terminal.hasSelection()) scheduleTerminalSelectionCommentHint();
  };
  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('mouseup', onUp, true);
}
// The cells of buffer row `row` a match covers: a match on a fragment of a
// wrapped target has its cells on its own row, any other its offsets in the
// logical line the row is part of.
function matchCellsOnRow(match, row) {
  const cols = terminal.cols;
  if (match.joinRow != null || match.patternName === 'image_attachment') {
    return match.bufferRow === row ? { start: match.start, end: Math.min(cols, match.end) } : null;
  }
  const offset = getLogicalLineOffset(terminal.buffer.active, match.bufferRow, row, 0);
  const start = Math.max(0, match.start - offset);
  const end = Math.min(cols, match.end - offset);
  return end > start ? { start, end } : null;
}
// On the way down: the viewer's band keeps a press inside it to itself. The
// press controller's own cancel on a new press is on the way down too, and
// was added first.
document.addEventListener('mousedown', (event) => {
  if (!terminalDock.cellAt(event)) return;
  handleTerminalPress(event);
  handleDrawnRowsPress(event);
}, true);
// A press, a wheel or a key in the document beside the docked terminal: the
// reader is with the document. A pill armed on the terminal's selection
// would take the next key typed there for a comment on the terminal, so it
// goes; and output held for comments set aside is let go after the quiet
// stretch (noteAttentionOnDocument).
const inDocumentBesideTerminal = (event) => {
  if (!terminalDock.isDocked()) return false;
  const target = event.target;
  if (!target || !target.closest || !target.closest('.at-fullscreen-surface')) return false;
  return !target.closest('.at-terminal-side, .terminal-comment-bubble, .terminal-comment-selection-hint');
};
document.addEventListener('pointerdown', (event) => {
  // The other way: a press on the terminal's rows rests a comment being
  // written in the document, as a press elsewhere in the document does.
  if (terminalDock.isDocked() && event.target && event.target.closest && event.target.closest('.at-terminal-side')) {
    if (markdownViewer && markdownViewer.restOpenComment) markdownViewer.restOpenComment();
    return;
  }
  if (!inDocumentBesideTerminal(event)) return;
  if (terminalCommentSelectionHint && !event.target.closest('.md-full-view-bar')) {
    clearTerminalSelection();
    hideTerminalSelectionCommentHint();
  }
  noteAttentionOnDocument();
}, true);
for (const type of ['wheel', 'keydown']) {
  document.addEventListener(type, (event) => { if (inDocumentBesideTerminal(event)) noteAttentionOnDocument(); }, { capture: true, passive: true });
}
document.addEventListener('mousemove', (event) => {
  if (!terminalDock.isDocked()) return;
  const position = terminalDock.cellAt(event);
  if (!position) { setDrawnLink(null); return; }
  if (event.buttons) { setDrawnLink(null); return; }
  const match = matchForPress(getClickableMatchAtMouseEvent(event), event);
  const cells = match ? matchCellsOnRow(match, position.row) : null;
  setDrawnLink(cells ? { key: getMatchKey(match), row: position.row, ...cells } : null);
});

// Resolve before xterm's own mouseup link activation. Let the event continue so
// xterm can end its selection drag; the guard set on mousedown prevents a URL
// that is both a decoration and an OSC 8 link from opening twice.
document.addEventListener('mouseup', (event) => {
  decorationPress.up({
    button: event.button,
    x: event.clientX,
    y: event.clientY,
  }, decorationPressOptions(event));
}, true);

// Drag-and-drop file → paste escaped path into terminal
// Prevent Electron's default file navigation on drag-and-drop
document.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (hasSupportedPathDropType(e.dataTransfer)) {
    e.dataTransfer.dropEffect = 'copy';
  }
});
document.addEventListener('drop', (e) => {
  e.preventDefault();
  const droppedPaths = extractDroppedPaths({
    dataTransfer: e.dataTransfer,
    getPathForFile: window.pty.getPathForFile,
    platform: window.pty.platform,
  });
  if (!droppedPaths.length) return;

  const escapedPaths = droppedPaths.map((path) => {
    let normalizedPath = path;
    if (window.pty.platform === 'win32') {
      // Convert Windows path to WSL path: C:\foo\bar → /mnt/c/foo/bar
      const m = normalizedPath.match(/^([A-Za-z]):[\\\/](.*)/);
      if (m) {
        normalizedPath = '/mnt/' + m[1].toLowerCase() + '/' + m[2].replace(/\\/g, '/');
      }
    }
    return "'" + normalizedPath.replace(/'/g, "'\\''") + "'";
  });

  window.pty.write(escapedPaths.join(' '));
});

// Listen for logs from main process and display in DevTools console
window.pty.onMainLog((msg) => {
  console.log('[main]', msg);
});

// =============================================================================
// Find / Search System (Ctrl+F / Cmd+F)
// =============================================================================

const uf = new uFuzzy({ intraMode: 1 }); // SingleError mode: tolerates 1 typo per term

const searchState = {
  scope: 'terminal',
  isOpen: false,
  query: '',
  matches: [],           // live matches: { kind, row, col, length }
  currentIndex: -1,
  preSearchScrollY: 0,   // saved viewport position
  preSearchWasAtBottom: true,
  preSearchBufferType: 'normal',
  decorations: [],       // search highlight decorations (marker + decoration pairs)
  debounceTimer: null,
  isLoading: false,
};

function getActiveBufferType() {
  return terminal.buffer.active.type;
}

function isAlternateBufferActive() {
  return getActiveBufferType() === 'alternate';
}

function isAltScreenSearchMode() {
  return searchState.scope === 'terminal' && searchState.isOpen && isAlternateBufferActive();
}

function getOpenMarkdownViewer() {
  return markdownViewer && typeof markdownViewer.isOpen === 'function' && markdownViewer.isOpen()
    ? markdownViewer
    : null;
}

// Search follows what you're looking at: a rolled-up viewer still reports
// isOpen() (it owns the band, for mutual exclusion) but it isn't on screen, so
// Ctrl-F targets the terminal until the band is shown again. The other
// getOpenMarkdownViewer() call sites stay broad on purpose — they operate on an
// existing markdown search session, and its cleanup (viewer.closeSearch via the
// band's onHide) runs just after the band rolls up.
function getVisibleMarkdownViewer() {
  const viewer = getOpenMarkdownViewer();
  return viewer && typeof viewer.isVisible === 'function' && viewer.isVisible() ? viewer : null;
}

function getPreferredSearchScope(scope) {
  if (scope === 'terminal') return 'terminal';
  return getVisibleMarkdownViewer() ? 'markdown' : 'terminal';
}

function makeSearchMatchPlaceholders(count, kind) {
  return Array.from({ length: Math.max(0, count) }, () => ({ kind }));
}

function syncMarkdownSearchState(result = {}) {
  const matchCount = Number.isFinite(result.matchCount) ? result.matchCount : 0;
  searchState.matches = makeSearchMatchPlaceholders(matchCount, 'markdown');
  searchState.currentIndex = Number.isFinite(result.currentIndex) ? result.currentIndex : -1;
  searchState.query = typeof result.query === 'string' ? result.query : searchState.query;
  searchState.isLoading = false;
}

function isViewportAtBottom() {
  const buffer = terminal.buffer.active;
  return buffer.viewportY >= buffer.baseY;
}

// Get all buffer lines as an array of { row, text }.
//
// Reads buffer.active — search deliberately follows what you're looking at. In
// normal mode that's the full scrollback (up to scrollback:100000); in a
// full-screen TUI it's the alternate buffer, which keeps NO scrollback (just the
// visible rows), so search can only reach the current screen, not history, while
// the TUI is up (see isAltScreenSearchMode). Viewer-history navigation also
// scans this live frame, but supplements it with buffer.normal and the raw PTY
// accumulator so links erased by later alternate-screen repaints remain usable.
function getBufferLines() {
  const buffer = terminal.buffer.active;
  const lines = [];
  for (let row = 0; row < buffer.length; row++) {
    const line = buffer.getLine(row);
    if (!line) continue;
    lines.push({ row, text: line.translateToString() });
  }
  return lines;
}

function isLiveSearchMatch(match) {
  return !!match && match.kind === 'live';
}

function getCurrentSearchMatch() {
  if (searchState.currentIndex < 0 || searchState.currentIndex >= searchState.matches.length) return null;
  return searchState.matches[searchState.currentIndex];
}

function getBestInitialSearchIndex(matches) {
  const buffer = terminal.buffer.active;
  const viewportCenter = buffer.viewportY + Math.floor(terminal.rows / 2);
  let bestLiveIndex = -1;
  let bestLiveDist = Infinity;

  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    if (!isLiveSearchMatch(match)) continue;
    const dist = Math.abs(match.row - viewportCenter);
    if (dist < bestLiveDist) {
      bestLiveDist = dist;
      bestLiveIndex = i;
    }
  }

  if (bestLiveIndex >= 0) return bestLiveIndex;
  return matches.length > 0 ? 0 : -1;
}

function applyCurrentSearchPresentation() {
  if (isAltScreenSearchMode()) {
    return;
  }

  updateCurrentHighlight();
  const match = getCurrentSearchMatch();
  if (!match) return;
  scrollToCurrentMatch();
}

// Exact case-insensitive search across all buffer lines
function searchExact(query) {
  const lowerQuery = query.toLowerCase();
  const matches = [];
  const lines = getBufferLines();
  for (const { row, text } of lines) {
    const lowerText = text.toLowerCase();
    let idx = 0;
    while ((idx = lowerText.indexOf(lowerQuery, idx)) !== -1) {
      matches.push({ row, col: idx, length: query.length });
      idx += 1; // advance by 1 to find overlapping matches
    }
  }
  return matches;
}

// Fuzzy search using uFuzzy — fallback when exact yields 0 results
function searchFuzzy(query) {
  const lines = getBufferLines();
  const haystack = lines.map((l) => l.text);

  const idxs = uf.filter(haystack, query);
  if (!idxs || idxs.length === 0) return [];

  const info = uf.info(idxs, haystack, query);
  const order = uf.sort(info, haystack, query);

  const matches = [];
  for (const idx of order) {
    const lineIdx = idxs[info.idx[idx]];
    const row = lines[lineIdx].row;
    const ranges = info.ranges[idx]; // flat array of [start, end, start, end, ...]
    // Each pair is a contiguous highlight range
    for (let r = 0; r < ranges.length; r += 2) {
      const col = ranges[r];
      const length = ranges[r + 1] - ranges[r]; // uFuzzy ranges are [start, end) — end exclusive
      matches.push({ row, col, length });
    }
  }

  // Sort by row, then col
  matches.sort((a, b) => a.row - b.row || a.col - b.col);
  return matches;
}

// Run search: exact first, fuzzy fallback if 0 live exact hits and query >= 2 chars
async function runSearch(query) {
  if (searchState.scope === 'markdown') {
    const viewer = getOpenMarkdownViewer();
    if (!viewer) {
      closeSearchBar({ restoreFocus: false });
      return;
    }
    searchState.query = query;
    searchState.isLoading = !!query;
    const result = viewer.runSearch(query);
    syncMarkdownSearchState(result);
    updateSearchNavigationState();
    updateSearchCount();
    return;
  }

  const altScreenOnly = isAltScreenSearchMode();
  clearSearchDecorations();
  searchState.query = query;
  searchState.matches = [];
  searchState.currentIndex = -1;
  searchState.isLoading = !!query;

  if (!query) {
    searchState.isLoading = false;
    updateSearchNavigationState();
    updateSearchCount();
    return;
  }

  let liveMatches = searchExact(query).map((match) => ({
    ...match,
    kind: 'live',
  }));
  // Fuzzy only for word-like queries. Punctuation (e.g. "work//", "foo.bar") means
  // the user typed it literally, so keep it exact — fuzzy loosely matches such a
  // query to unrelated lines (matching just "work" and ignoring "//"), which shows
  // a hit count whose ranges don't line up with the query, desyncing count from
  // the visible highlights.
  if (liveMatches.length === 0 && query.length >= 2 && /^[\w\s]+$/.test(query)) {
    liveMatches = searchFuzzy(query).map((match) => ({
      ...match,
      kind: 'live',
    }));
  }

  searchState.isLoading = false;
  searchState.matches = liveMatches;

  if (searchState.matches.length > 0) {
    searchState.currentIndex = altScreenOnly ? -1 : getBestInitialSearchIndex(searchState.matches);
    createSearchDecorations();
    applyCurrentSearchPresentation();
  }

  updateSearchNavigationState();
  updateSearchCount();
}

// Create xterm decorations for live search matches in the active buffer
function createSearchDecorations() {
  clearSearchDecorations();
  const buffer = terminal.buffer.active;
  const altScreenOnly = isAltScreenSearchMode();

  for (let i = 0; i < searchState.matches.length; i++) {
    const match = searchState.matches[i];
    if (!isLiveSearchMatch(match)) continue;

    const isCurrent = i === searchState.currentIndex;

    const marker = terminal.registerMarker(match.row - buffer.baseY - buffer.cursorY);
    if (!marker) continue;

    const decoration = terminal.registerDecoration({
      marker,
      x: match.col,
      width: match.length,
      layer: 'top',
    });

    if (!decoration) {
      marker.dispose();
      continue;
    }

    const bgColor = altScreenOnly
      ? 'rgba(234, 179, 8, 0.32)'
      : (isCurrent ? 'rgba(234, 179, 8, 0.55)' : 'rgba(234, 179, 8, 0.18)');
    decoration.onRender((element) => {
      const viewportLine = marker.line - terminal.buffer.active.viewportY;
      if (isAlternateBufferActive() && viewportLine >= 0 && viewportLine < terminal.rows) {
        element.style.display = 'block';
      }
      element.style.backgroundColor = bgColor;
      element.style.pointerEvents = 'none'; // don't interfere with clickable decorations
    });

    searchState.decorations.push({ marker, decoration, matchIndex: i });
  }
  terminalDock.repaint();
}

// Update the highlight of current vs other matches without recreating all decorations
function updateCurrentHighlight() {
  if (isAltScreenSearchMode()) return;

  for (const entry of searchState.decorations) {
    const isCurrent = entry.matchIndex === searchState.currentIndex;
    const bgColor = isCurrent ? 'rgba(234, 179, 8, 0.55)' : 'rgba(234, 179, 8, 0.18)';
    // Update via onRender — the element may not be rendered yet
    entry.decoration.onRender((element) => {
      element.style.backgroundColor = bgColor;
    });
  }
  terminalDock.repaint();
}

// Clear all search decorations
function clearSearchDecorations() {
  for (const entry of searchState.decorations) {
    entry.decoration.dispose();
    entry.marker.dispose();
  }
  searchState.decorations = [];
  terminalDock.repaint();
}

// A search's matches by the buffer row each is on now (its marker's), for
// the rows of the buffer the dock draws beside the document's column
// (terminal-dock.js): the terminal's decorations mark only the rows it
// shows itself.
// first, last: the buffer rows the dock draws. With the search's matches,
// what is picked out in the terminal (its selection runs on from its own
// rows into these) and the passages comments are on.
function dockMarksByRow(first, last) {
  const rows = new Map();
  const add = (row, mark) => {
    if (!(row >= first && row <= last)) return;
    const marks = rows.get(row);
    if (marks) marks.push(mark); else rows.set(row, [mark]);
  };
  if (searchState.decorations.length && !isAltScreenSearchMode()) {
    for (const entry of searchState.decorations) {
      const match = searchState.matches[entry.matchIndex];
      const row = entry.marker.line;
      if (!match || !(row >= 0)) continue;
      add(row, { start: match.col, end: match.col + match.length, cls: entry.matchIndex === searchState.currentIndex ? 'find current' : 'find' });
    }
  }
  const range = terminal.hasSelection() ? normalizeTerminalSelectionRange(terminal.getSelectionPosition()) : null;
  if (range) {
    const endRow = getSelectionEndRow(range);
    for (let row = Math.max(range.start.row, first); row <= Math.min(endRow, last); row += 1) {
      add(row, {
        start: row === range.start.row ? range.start.column : 0,
        end: row === endRow ? getSelectionEndColumn(range) : terminal.cols,
        cls: 'sel',
      });
    }
  }
  for (const part of terminalMarkParts) {
    const row = part.marker.isDisposed ? -1 : part.marker.line;
    if (!(row >= 0)) { terminalMarkParts.delete(part); continue; }
    add(row, { start: part.startCol, end: part.endCol, cls: 'sel' });
  }
  // A thread's reference its document has just asked for, in the colour of
  // a search's current match.
  if (shownThreadRef && !shownThreadRef.marker.isDisposed && shownThreadRef.marker.line >= 0) {
    add(shownThreadRef.marker.line, { start: shownThreadRef.startCol, end: shownThreadRef.endCol, cls: 'find current' });
  }
  return rows.size ? rows : null;
}

// ---- Thread references: the terminal and a document's threads lead to one another ----
//
// An agent that takes a document thread to the terminal starts what it says
// there with the thread's reference, `anchor:14` (thread-ref.js). In the
// terminal's rows the reference is a link to the thread (the `thread_ref`
// pattern), and the thread's row in the document is a link back to it
// (markdown-viewer.js, buildViaTerminal). Neither side keeps a record of the
// other: the number names its thread in main's index, and the passage is
// found by reading the buffer when it is asked for.

// A press on a reference: its thread, in its document, in the column, with
// the keyboard left where the conversation is.
async function openThreadRef(ref) {
  if (!ref) return;
  let hit = null;
  try {
    const result = await window.pty.mdThreadRef({ number: ref.number });
    hit = result && result.success ? result.data : null;
  } catch {}
  if (!hit) {
    showToast(`${threadRefText(ref.number)} is not a comment sent from this app`);
    return;
  }
  if (searchState.isOpen) closeSearchBar({ restoreFocus: false });
  // A review's thread: the review opens, if it is not the one up, and shows
  // the thread's card in the three columns, the terminal beside it, as a
  // document's thread is shown (web-viewer.js, showThread).
  if (hit.reviewUrl) {
    const viewer = getWebViewer();
    if (openReviewUrl !== hit.reviewUrl || !viewer.isOpen()) {
      leaveColumnsForReview();
      closeMarkdownViewer();
      if (!(await renderAndOpenReview(hit.reviewUrl))) return;
      recordViewer('review', hit.reviewUrl);
    }
    viewer.showThread(hit.threadId, { keepKeyboard: true });
    return;
  }
  const opened = await getMarkdownViewer().showThread({ filePath: hit.docPath, threadId: hit.threadId, keepKeyboard: true });
  if (opened) { closeWebViewer(); recordViewer('md', hit.docPath); }
}

// The cell a character of a row's text is in: a wide character is two
// cells and one character, an empty cell one space.
function cellOfTextIndex(line, index) {
  let at = 0;
  for (let x = 0; x < line.length; x += 1) {
    const cell = line.getCell(x);
    if (!cell || cell.getWidth() === 0) continue;
    if (at >= index) return x;
    at += (cell.getChars() || ' ').length;
  }
  return line.length;
}

// Where a reference was last written in the terminal: the lowest row that
// holds it, or null when the output it was in is gone.
function findThreadRefInTerminal(number) {
  const buffer = terminal.buffer.active;
  const want = threadRefText(number);
  for (let row = buffer.length - 1; row >= 0; row -= 1) {
    const line = buffer.getLine(row);
    if (!line) continue;
    const text = line.translateToString(true);
    if (!text.includes(want)) continue;
    const refs = findThreadRefs(text).filter((r) => r.number === number);
    if (!refs.length) continue;
    const last = refs[refs.length - 1];
    return { row, startCol: cellOfTextIndex(line, last.start), endCol: cellOfTextIndex(line, last.end) };
  }
  return null;
}

// The reference being shown: marked in the terminal's own rows (a
// decoration) and in the rows the dock draws (dockMarksByRow), as a search
// marks its current match. It stays until the next press or key, as that
// match stays while its bar is open: the eye is on the document when the
// row is pressed and comes to the terminal after, so a mark on a timer is
// gone before it is looked for. A wheel leaves it, to read around it.
function clearShownThreadRef() {
  const shown = shownThreadRef;
  if (!shown) return;
  shownThreadRef = null;
  window.removeEventListener('pointerdown', clearShownThreadRef, true);
  window.removeEventListener('keydown', clearShownThreadRef, true);
  terminalDock.rest('ref');
  try { if (shown.decoration) shown.decoration.dispose(); } catch {}
  try { shown.marker.dispose(); } catch {}
  terminalDock.repaint();
}
function markShownThreadRef(found) {
  clearShownThreadRef();
  const buffer = terminal.buffer.active;
  const marker = terminal.registerMarker(found.row - buffer.baseY - buffer.cursorY);
  if (!marker) return;
  const decoration = terminal.registerDecoration({
    marker,
    x: found.startCol,
    width: Math.max(1, found.endCol - found.startCol),
    layer: 'top',
  });
  if (decoration) {
    decoration.onRender((element) => {
      element.classList.add('terminal-thread-ref-shown');
      element.style.backgroundColor = 'rgba(234, 179, 8, 0.55)';
      element.style.pointerEvents = 'none';
    });
  }
  shownThreadRef = { marker, decoration, startCol: found.startCol, endCol: found.endCol };
  // Its row trimmed out of the scrollback takes the mark with it.
  marker.onDispose(() => { if (shownThreadRef && shownThreadRef.marker === marker) clearShownThreadRef(); });
  window.addEventListener('pointerdown', clearShownThreadRef, true);
  window.addEventListener('keydown', clearShownThreadRef, true);
  // Beside the view the sides wake with it: the reader is led there.
  terminalDock.wake('ref');
  terminalDock.repaint();
}

// A thread's row in a document or a review asks for its passage: the
// terminal goes to the row the reference is on and marks it. Beside the
// view the terminal is in sight and only scrolls. From the pages, the view
// opens its three columns on the thread (toColumns, the viewer's), and the
// passage is shown once the terminal is beside them: the combined view is
// where a thread is talked about, not the terminal alone (2026-12-10; until
// then the document rolled up for it). A view that cannot rolls up. False
// when the reference is no longer in the terminal's output (the row then
// says so).
function revealThreadRefInTerminal(number, { toColumns = null } = {}) {
  if (isAlternateBufferActive()) return false;
  if (!findThreadRefInTerminal(number)) return false;
  if (!terminalDock.isDocked()) {
    if (typeof toColumns === 'function' && toColumns()) {
      whenTerminalDocked().then((docked) => { if (docked) showThreadRefRow(number); });
      return true;
    }
    const viewer = getOpenMarkdownViewer();
    if (viewer && viewer.isVisible()) viewer.hide();
  }
  return showThreadRefRow(number);
}

// The reference's row, scrolled to and marked. Found where it is now: the
// terminal beside a view has the view's width, and its rows moved with it.
function showThreadRefRow(number) {
  const found = findThreadRefInTerminal(number);
  if (!found) return false;
  if (!terminalRowBox(found.row)) {
    terminal.scrollToLine(Math.max(0, found.row - Math.floor(terminal.rows / 2)));
  }
  markShownThreadRef(found);
  return true;
}

// True once the terminal is beside a view that is coming up, false if it is
// not within a few seconds (the view did not come).
function whenTerminalDocked(ms = 4000) {
  const until = Date.now() + ms;
  return new Promise((resolve) => {
    const check = () => {
      if (terminalDock.isDocked()) { requestAnimationFrame(() => resolve(true)); return; }
      if (Date.now() > until) { resolve(false); return; }
      requestAnimationFrame(check);
    };
    check();
  });
}

// Scroll viewport to center the current live match
function scrollToCurrentMatch() {
  const match = getCurrentSearchMatch();
  if (!isLiveSearchMatch(match)) return;
  const targetLine = Math.max(0, match.row - Math.floor(terminal.rows / 2));
  terminal.scrollToLine(targetLine);
}

// Navigate to next match (with wrap-around)
function navigateToNextMatch() {
  armTerminalFreezeIdleTimer(); // stepping matches is engagement — hold the thaw
  if (searchState.scope === 'markdown') {
    const viewer = getOpenMarkdownViewer();
    if (!viewer || searchState.matches.length === 0) return;
    syncMarkdownSearchState(viewer.navigateSearch(1));
    updateSearchCount();
    return;
  }

  if (!shouldNavigateSearchResults({
    isAltScreenSearchMode: isAltScreenSearchMode(),
    matchCount: searchState.matches.length,
  })) return;
  searchState.currentIndex = (searchState.currentIndex + 1) % searchState.matches.length;
  applyCurrentSearchPresentation();
  updateSearchCount();
}

// Navigate to previous match (with wrap-around)
function navigateToPrevMatch() {
  armTerminalFreezeIdleTimer();
  if (searchState.scope === 'markdown') {
    const viewer = getOpenMarkdownViewer();
    if (!viewer || searchState.matches.length === 0) return;
    syncMarkdownSearchState(viewer.navigateSearch(-1));
    updateSearchCount();
    return;
  }

  if (!shouldNavigateSearchResults({
    isAltScreenSearchMode: isAltScreenSearchMode(),
    matchCount: searchState.matches.length,
  })) return;
  searchState.currentIndex = (searchState.currentIndex - 1 + searchState.matches.length) % searchState.matches.length;
  applyCurrentSearchPresentation();
  updateSearchCount();
}

function updateSearchNavigationState() {
  const prevBtn = document.getElementById('search-prev');
  const nextBtn = document.getElementById('search-next');
  const navigationState = getSearchNavigationState({
    isAltScreenSearchMode: isAltScreenSearchMode(),
  });
  const displayValue = navigationState.hidden ? 'none' : '';

  if (prevBtn) {
    prevBtn.disabled = navigationState.disabled;
    prevBtn.style.display = displayValue;
  }

  if (nextBtn) {
    nextBtn.disabled = navigationState.disabled;
    nextBtn.style.display = displayValue;
  }
}

// Update the match counter display
function updateSearchCount() {
  const countEl = document.getElementById('search-count');
  if (!countEl) return;
  const altScreenOnly = isAltScreenSearchMode();
  const liveCount = searchState.matches.filter((match) => isLiveSearchMatch(match)).length;
  countEl.textContent = getSearchCountText({
    isLoading: searchState.isLoading,
    isAltScreenSearchMode: altScreenOnly,
    query: searchState.query,
    matchCount: searchState.matches.length,
    liveCount,
    historyCount: 0,
    currentIndex: searchState.currentIndex,
  });
}

// The bar is the window's, drawn over it. A markdown view that has the screen
// covers the window, so there the bar is put inside the view (host), and it
// goes back to the window when the search closes.
let searchBarHome = null;
function placeSearchBar(host) {
  const bar = document.getElementById('search-bar');
  if (!bar || !bar.parentNode) return;
  if (!searchBarHome) searchBarHome = { parent: bar.parentNode, next: bar.nextSibling, previous: bar.previousSibling };
  const parent = host && host.isConnected ? host : searchBarHome.parent;
  if (bar.parentNode === parent) return;
  if (parent !== searchBarHome.parent) { parent.appendChild(bar); return; }
  // Before what followed it; that is the terminal, which may itself be away
  // in the view (terminal-dock.js), so failing that, after what preceded it.
  const { next, previous } = searchBarHome;
  if (next && next.parentNode === parent) parent.insertBefore(bar, next);
  else parent.insertBefore(bar, previous && previous.parentNode === parent ? previous.nextSibling : parent.firstChild);
}

// Open the search bar
function openSearchBar(scope) {
  const bar = document.getElementById('search-bar');
  const input = document.getElementById('search-input');
  if (!bar || !input) return;

  const nextScope = getPreferredSearchScope(scope);
  if (searchState.isOpen && searchState.scope !== nextScope) {
    closeSearchBar({ restoreFocus: false });
  }

  searchState.scope = nextScope;
  const markdownSearch = nextScope === 'markdown' ? getOpenMarkdownViewer() : null;

  if (!searchState.isOpen && nextScope === 'terminal') {
    searchState.preSearchScrollY = terminal.buffer.active.viewportY;
    searchState.preSearchWasAtBottom = isViewportAtBottom();
    searchState.preSearchBufferType = getActiveBufferType();
  }

  searchState.isOpen = true;
  syncSidesForSearch();
  // A view over the window has the bar inside it, whichever of the two it
  // searches: the document, or the terminal beside it.
  const view = markdownSearch || (terminalDock.isDocked() ? viewOverWindow() : null);
  placeSearchBar(view && typeof view.getSearchHost === 'function' ? view.getSearchHost() : null);
  bar.classList.toggle('for-terminal', nextScope === 'terminal');
  bar.style.display = 'flex';

  if (markdownSearch) {
    syncMarkdownSearchState(markdownSearch.openSearch());
  }

  updateSearchNavigationState();
  updateSearchCount();

  // Pre-fill from the active search target selection if any.
  if (markdownSearch) {
    const selected = markdownSearch.getSearchSelectionText();
    if (selected && selected.length < 200) {
      input.value = selected;
    }
  } else if (terminal.hasSelection()) {
    const sel = terminal.getSelection();
    if (sel && sel.length < 200) {
      input.value = sel;
    }
  }

  input.focus();
  input.select();

  // Run search if there's already text
  if (input.value) {
    void runSearch(input.value);
  }
}

// Close the search bar
function closeSearchBar({ restoreFocus = true } = {}) {
  const bar = document.getElementById('search-bar');
  if (!bar) return;

  clearTimeout(altScreenSearchRefreshTimer);
  const previousScope = searchState.scope;
  searchState.isOpen = false;
  bar.style.display = 'none';
  placeSearchBar(null);

  if (previousScope === 'markdown') {
    const viewer = getOpenMarkdownViewer();
    if (viewer) viewer.closeSearch();
  } else {
    clearSearchDecorations();
  }

  searchState.matches = [];
  searchState.currentIndex = -1;
  searchState.query = '';
  searchState.isLoading = false;
  searchState.scope = 'terminal';
  syncSidesForSearch();
  updateSearchNavigationState();

  if (previousScope === 'terminal' && getActiveBufferType() === searchState.preSearchBufferType) {
    if (searchState.preSearchWasAtBottom) {
      terminal.scrollToBottom();
    } else {
      terminal.scrollToLine(searchState.preSearchScrollY);
    }
  }
  if (restoreFocus && previousScope === 'terminal') terminal.focus();
}

// Initialize search bar event wiring
function initSearchBar() {
  const input = document.getElementById('search-input');
  const prevBtn = document.getElementById('search-prev');
  const nextBtn = document.getElementById('search-next');
  const closeBtn = document.getElementById('search-close');
  if (!input) return;
  const bar = document.getElementById('search-bar');

  if (bar) {
    bar.addEventListener('mousedown', (e) => e.stopPropagation());
    bar.addEventListener('click', (e) => e.stopPropagation());
  }

  // Debounced search on input
  input.addEventListener('input', () => {
    armTerminalFreezeIdleTimer(); // searching a frozen frame is engagement — hold the thaw
    clearTimeout(searchState.debounceTimer);
    searchState.debounceTimer = setTimeout(() => {
      void runSearch(input.value);
    }, 150);
  });

  // Keyboard navigation inside search input
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    const canNavigate = shouldNavigateSearchResults({
      isAltScreenSearchMode: isAltScreenSearchMode(),
      matchCount: searchState.matches.length,
    });

    if (e.key === 'Escape') {
      closeSearchBar();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!canNavigate) return;
      if (e.shiftKey) {
        navigateToPrevMatch();
      } else {
        navigateToNextMatch();
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!canNavigate) return;
      navigateToPrevMatch();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!canNavigate) return;
      navigateToNextMatch();
      return;
    }
  });

  // Stop keypress/keyup from reaching the terminal
  input.addEventListener('keypress', (e) => e.stopPropagation());
  input.addEventListener('keyup', (e) => e.stopPropagation());

  // Button handlers
  if (prevBtn) prevBtn.addEventListener('click', () => navigateToPrevMatch());
  if (nextBtn) nextBtn.addEventListener('click', () => navigateToNextMatch());
  if (closeBtn) closeBtn.addEventListener('click', () => closeSearchBar());
}

initSearchBar();

let altScreenSearchRefreshTimer = null;

function scheduleAltScreenSearchRefresh(delay = 50) {
  if (!isAltScreenSearchMode() || !searchState.query) return;
  clearTimeout(altScreenSearchRefreshTimer);
  altScreenSearchRefreshTimer = setTimeout(() => {
    if (!isAltScreenSearchMode() || !searchState.query) return;
    void runSearch(searchState.query);
  }, delay);
}

// =============================================================================
// Clickable Text Decoration System
// =============================================================================
//
// DEBUG MODE: Set to true to see processing logs in console
const DEBUG = false;

// Source code extensions - used for IDE file context navigation
const SOURCE_EXTENSIONS = /\.(js|ts|jsx|tsx|mjs|cjs|py|pyc|pyi|rb|rs|go|java|c|h|cpp|hpp|cc|cs|swift|kt|scala|php|pl|sh|bash|zsh|css|scss|sass|less|sql|html|htm|xml|json|yaml|yml|toml|ini|cfg|md|txt|rst)$/i;

// Resource file extensions - opened with OS default handler (not IDE)
const RESOURCE_EXTENSIONS = /\.(png|jpe?g|gif|svg|ico|webp|bmp|tiff?|pdf|docx?|xlsx?|pptx?|rtf|epub|mp[34]|wav|avi|mov|mkv|flac|ogg|webm|zip|tgz|gz|bz2|xz|rar|7z|zst|csv|tsv|parquet|avro)$/i;

// All file extensions - used to prevent filenames from being treated as symbols
const FILE_EXTENSIONS = new RegExp(`\\.(?:${FILE_EXTENSION_NAMES.join('|')})$`, 'i');
const MARKDOWN_EXTENSIONS = /\.(?:md|markdown|mdown)$/i;
const DISPLAY_PATH_PREFIX = /^(?:\.\.\.|…)(?:[\\/]+|[^\\/]+[\\/]+)/;
const TRAILING_PATH_PUNCTUATION = /[.,;:!?]+$/;

function normalizeNavigablePath(text) {
  if (!text) return null;
  let normalized = text.replace(DISPLAY_PATH_PREFIX, '');
  normalized = normalized.replace(TRAILING_PATH_PUNCTUATION, '');
  return normalized || null;
}

// --- Claude Code image attachments -----------------------------------------
// Claude Code prints attached/echoed images as `› [image]<path> (<size>)`. When
// the path outruns the row, Ink keeps the size pinned to the right of the first
// row and hangs the remainder onto following rows, indented to the column where
// the path began — splitting the path mid-token. These are hard newlines
// (isWrapped=false), and the bytes between the two path pieces are the size
// annotation plus padding, so neither xterm's wrap-stitching nor the generic
// path matchers ever see a whole path. Reassemble the pieces by geometry so the
// image resolves to one clickable target.
const IMAGE_ATTACHMENT_MARKER = '[image]';
// A trailing size like " (422KB)", " (1.2 MB)", " (<1 KB)".
const IMAGE_SIZE_ANNOTATION = /\s+\(\s*[<~]?\s*\d[\d.,]*\s?(?:[KMGT]i?)?B\)\s*$/i;

// Parse a candidate head row. Returns { pathCol, head } where head is the path
// fragment shown on this row (size annotation and trailing padding removed), or
// null when the row is not an image-attachment head.
function parseImageAttachmentHead(rowText) {
  const text = String(rowText == null ? '' : rowText).replace(/\s+$/, '');
  const markerIdx = text.indexOf(IMAGE_ATTACHMENT_MARKER);
  if (markerIdx === -1) return null;
  // The path may sit immediately after the marker or after a space
  // ("[image]/path" vs "[image] /path"); skip the gap so pathCol lands on the
  // path's first character (and the hang indent lines up with it).
  const afterMarker = markerIdx + IMAGE_ATTACHMENT_MARKER.length;
  const pathCol = afterMarker + text.slice(afterMarker).match(/^\s*/)[0].length;
  const head = text.slice(pathCol).replace(IMAGE_SIZE_ANNOTATION, '');
  // The head is a path fragment: non-empty and space-free.
  if (!head || /\s/.test(head)) return null;
  return { markerCol: markerIdx, pathCol, head };
}

// Stitch a head row plus its hanging-indented continuation rows into one path.
// Returns { headRow, endRow, pathCol, fullPath, segments:[{row,col,width,text}] }
// or null when `headRow` isn't an attachment head or the path isn't a resource.
function analyzeImageAttachment(buffer, headRow) {
  const headLine = buffer.getLine(headRow);
  if (!headLine) return null;
  const parsed = parseImageAttachmentHead(headLine.translateToString());
  if (!parsed) return null;
  const { markerCol, pathCol, head } = parsed;

  const segments = [{ row: headRow, col: pathCol, width: head.length, text: head }];
  let full = head;
  let endRow = headRow;

  // Ink only wraps a path that doesn't fit, so once the accumulated path ends in
  // a known resource extension it is complete — stop before swallowing unrelated
  // output below it.
  const complete = () => RESOURCE_EXTENSIONS.test(normalizeNavigablePath(full) || full);
  for (let row = headRow + 1; !complete() && row < buffer.length; row++) {
    const line = buffer.getLine(row);
    if (!line) break;
    const raw = line.translateToString().replace(/\s+$/, '');
    // A hanging-indent continuation: blank out to the marker column, then a
    // single bare fragment (no interior space, no new marker). Ink hangs the
    // wrap under the "[image]" region, which can land a column or two left of
    // pathCol (before the space we skipped past), so anchor the required-blank
    // prefix at the marker — never left of "[image]" — not at the path.
    if (raw.length <= markerCol || raw.slice(0, markerCol).trim() !== '') break;
    const fragCol = markerCol + raw.slice(markerCol).match(/^\s*/)[0].length;
    const frag = raw.slice(fragCol);
    if (!frag || /\s/.test(frag) || frag.includes(IMAGE_ATTACHMENT_MARKER)) break;
    segments.push({ row, col: fragCol, width: frag.length, text: frag });
    full += frag;
    endRow = row;
  }

  if (!complete()) return null;
  return { headRow, endRow, pathCol, fullPath: normalizeNavigablePath(full) || full, segments };
}

// A parseRow-style match for one on-screen segment of the stitched path. `text`
// sizes the underline to the visible fragment; the action opens the reassembled
// whole path (an image opens with the OS default app via openResourceChoosing).
function imageAttachmentSegmentMatch(analysis, seg) {
  return {
    patternName: 'image_attachment',
    text: seg.text,
    start: seg.col,
    end: seg.col + seg.width,
    bufferRow: seg.row,
    style: 'default',
    priority: 'high',
    action: async (match, options = {}) => {
      const mod = options.modifiers || {};
      // The stitched path is always an image by construction, so it renders in
      // the band unless a modifier asks for the OS.
      const context = clickContext(options);
      if (isBandFilePath(analysis.fullPath) && !fileWantsOsHandoff(mod)) {
        if (await openFileInViewerBand(analysis.fullPath, context)) return;
      }
      const result = await openResourceChoosing(analysis.fullPath, { forceChoose: !!mod.altKey, ...context });
      if (result && !result.success && !result.dismissed) {
        showToast(result.error || 'Could not open file');
      }
    },
  };
}

// Click resolution: does (bufferRow, col) land on a stitched image path? A click
// can land on the head row or any continuation, so scan the click row and a
// bounded window above it for the attachment head, then test the segment spans.
function imageAttachmentMatchAt(buffer, bufferRow, col) {
  for (let h = bufferRow; h >= 0 && h >= bufferRow - 24; h--) {
    const line = buffer.getLine(h);
    if (!line || !parseImageAttachmentHead(line.translateToString())) continue;
    const analysis = analyzeImageAttachment(buffer, h);
    if (analysis && analysis.endRow >= bufferRow) {
      const seg = analysis.segments.find(
        (s) => s.row === bufferRow && col >= s.col && col < s.col + s.width,
      );
      if (seg) return imageAttachmentSegmentMatch(analysis, seg);
    }
    if (h === bufferRow) break; // clicked a head row but outside the path span
  }
  return null;
}

function isMarkdownDocumentPath(text) {
  return MARKDOWN_EXTENSIONS.test(String(text || ''));
}

// Windows-side output prints WSL files in UNC form (\\wsl.localhost\<distro>\...,
// legacy \\wsl$\...). Everything downstream (openResource, navigateToFileLine,
// the md viewer) speaks WSL POSIX paths, so convert at the decoration boundary:
// strip the \\wsl…\<distro> prefix and flip separators. The distro segment is
// dropped — paths printed in this terminal come from its own distro.
const WSL_UNC_PREFIX = /^\\\\wsl(?:\.localhost|\$)\\[^\\]+/i;
function wslUncToPosix(text) {
  return text.replace(WSL_UNC_PREFIX, '').replace(/\\/g, '/');
}

// The other Windows shape the same output prints: a drive path for a file on
// the Windows side of the machine, C:\Temp\out\ or C:/Temp/out. The drive is
// mounted in the WSL the terminal runs in, so the POSIX form is /mnt/c/Temp/out
// — the same conversion drag-and-drop and the clipboard image already make —
// and from there it is an ordinary path: a folder opens in Explorer, a file in
// its default app.
// A trailing separator goes, since a directory is named without one everywhere
// downstream (`find` prints it bare, and the suffix search compares against
// that). The mount prefix is what keeps that safe: the shortest result is the
// drive root, /mnt/c, never the empty string.
const WINDOWS_DRIVE_PREFIX = /^([A-Za-z]):[\\/]/;
function windowsDrivePathToPosix(text) {
  return text.replace(WINDOWS_DRIVE_PREFIX, (_, drive) => `/mnt/${drive.toLowerCase()}/`)
    .replace(/\\/g, '/')
    .replace(/\/+$/, '');
}

const HTML_EXTENSIONS = /\.(?:html?|xhtml)$/i;
function isHtmlDocumentPath(text) {
  return HTML_EXTENSIONS.test(String(text || ''));
}

// Files the viewer band renders itself: images, video, audio, pdf
// (band-viewable.js). Looking at a screenshot or a clip the agent just produced
// is a reading action, the same as opening a doc, so it belongs in a built-in
// viewer rather than in whatever app the OS would hand it to — which is a full
// application switch for something that fits in the band. A modifier still
// sends it to the OS, same as any other viewer target.
//
// Archives, office documents and the media formats Chromium can't play stay
// handoffs, since the band has nothing better to do with them than the OS does.
// Open a file the band renders itself — an image, a video, an audio file, a
// pdf (band-viewable.js) — as a file:// URL in the web band, where Chromium's
// own image, media and pdf pages show it. Returns false when the path can't
// be resolved, leaving the caller to fall back to the OS — the same shape the
// .html branch uses.
//
// There is no external variant on purpose. On a URL the modifier means the
// system browser, but the escalation for a file is the OS default app: a
// browser tab is a worse place to look at a PNG than Preview is. So a modified
// click skips this entirely and takes the openResourceChoosing path below.
// Folders already printed around a clicked row, nearest the click first, for
// the resolver to try a relative name in (src/mentioned-folders.js): an
// agent's scratch directory shows up in a tool header a few lines before the
// bare name of the file it made there. Read from the active buffer at click
// time over a bounded window; nothing is kept between clicks.
function mentionedFoldersAround(bufferRow) {
  try {
    const buffer = terminal.buffer.active;
    const length = Number.isFinite(buffer.length) ? buffer.length : 0;
    const row0 = Number.isFinite(bufferRow) ? bufferRow : Math.max(0, length - 1);
    const start = bufferLogicalLineStart(buffer, Math.max(0, row0 - MENTIONED_SCAN_ROWS_ABOVE));
    const end = Math.min(length, row0 + MENTIONED_SCAN_ROWS_BELOW);
    const lines = [];
    for (let row = start; row < end;) {
      const logical = readBufferLogicalLine(buffer, row);
      if (!logical) { row++; continue; }
      lines.push({ row, text: logical.text });
      row = logical.endRow + 1;
    }
    return extractMentionedFolders(lines, row0);
  } catch (err) {
    console.warn('[mentioned-folders] scan failed', err);
    return [];
  }
}

// Every path action can ask for the folders printed around its row. The scan
// runs once per click, and only when an action asks.
function withClickFolders(match, options) {
  let folders = null;
  return {
    ...(options || {}),
    mentionedFolders: () => {
      if (!folders) folders = mentionedFoldersAround(match && match.bufferRow);
      return folders;
    },
  };
}

// The IPC context a resolver takes from a click's options.
function clickContext(options) {
  const ask = options && options.mentionedFolders;
  return { folders: typeof ask === 'function' ? ask() : [] };
}

async function openFileInViewerBand(filePath, context = {}) {
  const res = await window.pty.resolveFileUrl(filePath, context);
  if (res && res.success && res.url) {
    openUrlFromTerminal(res.url, 'band-file', false);
    return true;
  }
  return false;
}

// A modified click on a band-viewable file asks for the OS instead. Alt is
// included because it already means "choose among all matches" before opening.
function fileWantsOsHandoff(mod) {
  return !!(mod && (mod.ctrlKey || mod.metaKey || mod.altKey));
}

// Dispatch for the two Windows path shapes the terminal claims whole — a WSL
// UNC path and a drive path. Both arrive spelled in backslashes and both are
// reachable from the shell once converted, so they differ only in `toPosix`;
// what happens after is the ordinary path dispatch, held here so the two
// patterns cannot drift into two answers for the same click. A resource opens
// the way a resource does anywhere (the band renders what it can, a modifier
// hands it to the OS, alt chooses first); everything else — a folder, a source
// file — goes to navigateToFileLine, which lands a folder in Explorer.
async function openWindowsPathMatch(match, options, toPosix) {
  const normalized = normalizeNavigablePath(match.text);
  if (!normalized) return;
  const posix = toPosix(normalized);
  if (RESOURCE_EXTENSIONS.test(posix)) {
    const mod = (options && options.modifiers) || {};
    const context = clickContext(options);
    if (isBandFilePath(posix) && !fileWantsOsHandoff(mod)) {
      if (await openFileInViewerBand(posix, context)) return;
    }
    const result = await openResourceChoosing(posix, { forceChoose: !!mod.altKey, ...context });
    if (result && !result.success && !result.dismissed) {
      showToast(result.error || 'Could not open file');
    }
    return;
  }
  await navigateToFileLine(posix, null, null, options);
}

// Check if text looks like a file path (known extension or structured path)
function isLikelyFilePath(text) {
  if (SOURCE_EXTENSIONS.test(text)) return true;
  if (!text.includes('/')) return false;
  // Has slash — require real path evidence (not just "word/word" in prose)
  if (text.length < 3) return false;
  // Accept: known file extension, path prefix (/, ./, ../, ~/), or 4+ segments
  return FILE_EXTENSIONS.test(text) || /^(?:\.{0,2}|~)\//.test(text)
    || text.split('/').length >= 4;
}

// Matches identifiers that look like code symbols (underscore, camelCase, PascalCase)
const IS_SYMBOL_LIKE = /^(?:_[a-zA-Z0-9_]+|[a-zA-Z][a-zA-Z0-9]*_[a-zA-Z0-9_]*|[a-z][a-zA-Z0-9]*[A-Z][a-zA-Z0-9]*|[A-Z][a-zA-Z0-9]*[a-z][a-zA-Z0-9]*[A-Z][a-zA-Z0-9]*)$/;

// Check if a symbol match at (index, matchLength) in line is a file path component.
// Returns true → reject as path, false → allow as symbol.
function isLikelyPathNotSymbol(line, index, matchLength) {
  const charBefore = index > 0 ? line[index - 1] : '';
  const charAfter = line[index + matchLength] || '';
  if (charBefore !== '/' && charBefore !== '\\' && charAfter !== '/' && charAfter !== '\\') return false;

  // Extract the full path-like token around this match
  let ts = index;
  while (ts > 0 && /[a-zA-Z0-9_.\/\\-]/.test(line[ts - 1])) ts--;
  let te = index + matchLength;
  while (te < line.length && /[a-zA-Z0-9_.\/\\-]/.test(line[te])) te++;
  const fullToken = line.substring(ts, te).replace(/\\/g, '/');
  if (isLikelyFilePath(fullToken)) return true;

  // Not obviously a file path — check if adjacent segment is also a symbol.
  // If yes, treat as "A/B" notation; if no, treat as path.
  if (charBefore === '/' || charBefore === '\\') {
    let i = index - 2;
    while (i >= 0 && /[a-zA-Z0-9_]/.test(line[i])) i--;
    if (!IS_SYMBOL_LIKE.test(line.substring(i + 1, index - 1))) return true;
  }
  if (charAfter === '/' || charAfter === '\\') {
    let i = index + matchLength + 1;
    while (i < line.length && /[a-zA-Z0-9_]/.test(line[i])) i++;
    if (!IS_SYMBOL_LIKE.test(line.substring(index + matchLength + 1, i))) return true;
  }
  return false;
}

const CODE_KEYWORDS = /^(?:def|class|if|elif|else:|for|while|return|import|from|try:|except|finally:|with|yield|raise|pass|break|continue|lambda|assert|function|const|let|var|async|await|export|switch|case|throw|new|fn|pub|struct|enum|impl|match|use|type|interface|package)\b/;

function looksLikeCode(text) {
  // Strong signal: starts with a code keyword
  if (CODE_KEYWORDS.test(text)) return true;

  // Count code-like features
  let signals = 0;
  if (/\w+\(/.test(text)) signals++;         // function call
  if (/[=!<>]=|[<>]/.test(text)) signals++;  // operators
  if (/[{}\[\]()]/.test(text)) signals++;    // brackets/parens
  if (/\w\.\w/.test(text)) signals++;        // dot access
  if (/;\s*$/.test(text)) signals++;         // trailing semicolon
  if (/^\s*[#\/]/.test(text)) signals++;     // comment start
  if (/\w+\s*=\s*\S/.test(text)) signals++; // assignment

  // Lines with many words are likely prose with embedded code references;
  // require stronger evidence (e.g. "- process_user_group() discovers the user group...")
  const words = text.split(/\s+/).filter(w => w.length > 0).length;
  if (words >= 6) signals--;

  return signals >= 2;
}

function isLikelySourceLine(text) {
  const span = getSourceRowContentSpan(text);
  if (!span || !span.content.trim()) return false;

  const trimmed = span.content.trim();

  // Reject file paths
  if (isLikelyFilePath(trimmed)) return false;

  // Reject overly long lines (prose, not code)
  if (trimmed.length > 120) return false;

  return looksLikeCode(trimmed);
}

function hasLeadingLineRefContext(line, index) {
  const prefix = line.substring(0, index);
  return /\b[Ll]ines?\s+~?\d+(?:\s*-\s*~?\d+)?(?:,\s*~?\d+(?:\s*-\s*~?\d+)?)?\s+(?:in|of)\s+["'`]?$/i.test(prefix);
}

function getCursorDiffContentSpan(text) {
  const bordered = getBorderedContentSpan(text);
  if (bordered) return bordered;

  const gutter = /^(\s*)▎(.*)$/.exec(text);
  if (!gutter) return null;

  let start = gutter[1].length + 1;
  let content = gutter[2];
  if (content.startsWith(' ')) {
    start += 1;
    content = content.slice(1);
  }

  return {
    content,
    start,
    end: text.length,
  };
}

// Content of a source-looking row minus its box chrome: │ borders or the ▎
// diff gutter, plus a leading +/- diff marker. The chrome is not code —
// leaving it in the span used to put "▎+ " into matchText, text that exists
// in no file, so every navigation from a ▎-gutter code row missed. Inner
// indentation is kept: it is part of the code. Borderless rows keep the
// 4+ space indent requirement as their only evidence.
function getSourceRowContentSpan(text) {
  const chrome = getCursorDiffContentSpan(text);
  if (chrome) {
    const marker = /^[+-]\s/.exec(chrome.content);
    const lead = marker ? marker[0].length : 0;
    const content = chrome.content.slice(lead);
    if (!content) return null;
    return { content, start: chrome.start + lead, end: chrome.end };
  }
  const content = text.trimStart();
  if (!content || text.length - content.length < 4) return null;
  return { content, start: text.length - content.length, end: text.length };
}

const CURSOR_DIFF_HEADER_REGEX = /^(\S.*?)\s+\+\d+(?:\s+-\d+)?$/;
const CURSOR_DIFF_HEADER_PREFIX_REGEX = /^Edited\s+/i;
const CURSOR_DIFF_OMISSION = /^(?:\.{3}|…)(?:\s+truncated\b.*)?$/i;

// Header that opens a Cursor diff box, e.g. "src/foo.md +3 -6" or
// "Edited src/foo.md +5" (often with a truncated "..." path prefix). The change-count
// suffix is the anchor; the captured path must still look like a file, so prose is rejected.
function parseCursorDiffHeader(text) {
  const bordered = getCursorDiffContentSpan(text);
  const source = (bordered ? bordered.content : text).trim().replace(CURSOR_DIFF_HEADER_PREFIX_REGEX, '');
  const m = CURSOR_DIFF_HEADER_REGEX.exec(source);
  if (!m) return null;
  const path = m[1].trim();
  const normalized = normalizeNavigablePath(path) || path;
  return isMarkdownDocumentPath(normalized) || isLikelyFilePath(normalized) ? { path } : null;
}

// The first column inside the gutter may carry a change marker.
function parseCursorDiffRow(text) {
  const bordered = getCursorDiffContentSpan(text);
  if (!bordered) return null;
  const first = bordered.content[0];
  const marker = first === '+' || first === '-' ? first : null;
  const markerWidth = marker ? 1 : 0;
  const body = bordered.content.slice(markerWidth);
  const content = body.trim();
  const contentStart = bordered.start + markerWidth + body.length - body.trimStart().length;
  return { marker, content, contentStart, contentEnd: contentStart + content.length };
}

// Outside a confirmed Markdown diff, leave code rows to source_line and only
// consider changed prose. A diff header still has to confirm the surrounding box.
function parseCursorDiffBlockLine(text) {
  const row = parseCursorDiffRow(text);
  if (!row?.marker || !row.content || row.content.length > 200) return null;
  if (isLikelyFilePath(row.content) || looksLikeCode(row.content)) return null;
  return row;
}

// Capture recent errors to a global array for debugging (capped at 100)
window._decorErrors = [];
window.onerror = (msg, url, line, col, error) => {
  if (window._decorErrors.length >= 100) window._decorErrors.shift();
  window._decorErrors.push({ msg, url, line, col, stack: error?.stack });
  console.error('[decor error]', msg, error?.stack);
};

function debug(...args) {
  if (DEBUG) console.log('[decor]', ...args);
}

// Show visual feedback for clicks (temporary flash)
function showClickFeedback(text, patternName, status = 'info') {
  const feedback = document.createElement('div');
  feedback.textContent = `Clicked: ${text} (${patternName})`;

  const bgColors = {
    info: '#569cd6',
    success: '#6a9955',
    error: '#f44747',
  };

  feedback.style.cssText = `
    position: fixed;
    top: calc(var(--at-overlay-bottom, 0px) + 10px);
    right: 10px;
    background: ${bgColors[status] || bgColors.info};
    color: white;
    padding: 8px 16px;
    border-radius: 4px;
    font-family: sans-serif;
    font-size: 14px;
    z-index: 9999;
    animation: fadeOut 2s forwards;
  `;

  // Add fadeOut animation if not exists
  if (!document.getElementById('click-feedback-style')) {
    const style = document.createElement('style');
    style.id = 'click-feedback-style';
    style.textContent = `
      @keyframes fadeOut {
        0% { opacity: 1; }
        70% { opacity: 1; }
        100% { opacity: 0; }
      }
    `;
    document.head.appendChild(style);
  }

  document.body.appendChild(feedback);
  setTimeout(() => feedback.remove(), 2000);
}

// The handoff pill: another application is coming forward, and until its
// window shows, this one is the only surface that can say anything — a new
// AgentTerm instance (Cmd/Ctrl+Shift+N, a separate Electron process), an OS
// handoff (a mail draft, the browser, a file's default app; main announces
// each one) or an IDE jump (jumpWithPill). It pulses while the handoff is in
// flight; handoff-pill.js decides when it shows and goes. The other window
// taking focus blurs this one — exactly when the feedback becomes redundant — so
// blur dismisses it. A toast already on screen (the device-gated notice says why
// a page left for the browser) keeps its place, and the pill sits below it.
let handoffPill = null;
const handoffPillTiming = createHandoffPillTiming({
  show: renderHandoffPill,
  hide: () => { if (handoffPill) { handoffPill.remove(); handoffPill = null; } },
});
window.addEventListener('blur', () => handoffPillTiming.dismiss());
function dismissHandoffPill() {
  handoffPillTiming.dismiss();
}
function showHandoffPill(text, timeoutMs) {
  return handoffPillTiming.begin(text, timeoutMs);
}
function renderHandoffPill(text) {
  const el = document.createElement('div');
  const top = lastToast && lastToast.isConnected
    ? `${Math.round(lastToast.getBoundingClientRect().bottom) + 8}px`
    : 'calc(var(--at-overlay-bottom, 0px) + 16px)';
  el.className = 'handoff-pill';
  el.style.cssText = `
    position: fixed; top: ${top}; left: 50%; transform: translateX(-50%);
    display: flex; align-items: center; gap: 9px;
    background: #569cd6; color: white;
    border-radius: 8px; z-index: 9999; box-shadow: 0 8px 28px rgba(0,0,0,.38);
    padding: 12px 20px;
    font: 500 15px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;`;
  const dot = document.createElement('span');
  dot.style.cssText = `
    width: 8px; height: 8px; border-radius: 50%; background: currentColor;
    animation: launchPillPulse 1.1s ease-in-out infinite;`;
  el.append(dot, document.createTextNode(text));
  if (!document.getElementById('launch-pill-style')) {
    const style = document.createElement('style');
    style.id = 'launch-pill-style';
    style.textContent = '@keyframes launchPillPulse { 0%, 100% { opacity: 1; } 50% { opacity: .25; } }';
    document.head.appendChild(style);
  }
  document.body.appendChild(el);
  raise(el); // over a view that fills the window (top-layer.js)
  handoffPill = el;
}

let lastToast = null;

// Show a simple toast message (blue, 2-second fade)
// variant: 'info' (default, blue) | 'success' (green) | 'warn' (yellow) | 'error' (red).
function showToast(message, { variant = 'info', sticky = variant === 'error' } = {}) {
  const palette = {
    info: { bg: '#569cd6', fg: 'white' },
    success: { bg: '#6a9955', fg: 'white' },
    warn: { bg: '#dcdcaa', fg: '#1e1e1e' },
    error: { bg: '#f44747', fg: 'white' },
  };
  const { bg, fg } = palette[variant] || palette.info;
  // Errors often carry info worth reading/copying (e.g. a render traceback), so an
  // error toast STAYS until dismissed and its text is selectable, with Copy + ✕
  // controls. info/warn stay transient (fade after 2s) unless the caller asks
  // to stay — a toast carrying a command to run cannot be read in 2s.
  const el = document.createElement('div');
  // Centered at the top so it's actually seen — a content-sized chip in the corner
  // was easy to miss. Bigger type + padding + a shadow; progress lingers a beat.
  el.style.cssText = `
    position: fixed; top: calc(var(--at-overlay-bottom, 0px) + 16px); left: 50%; transform: translateX(-50%);
    background: ${bg}; color: ${fg};
    border-radius: 8px; z-index: 9999; box-shadow: 0 8px 28px rgba(0,0,0,.38);`
    + (sticky
      ? ` max-width: 72vw; max-height: 55vh; overflow: auto; padding: 10px 14px;
          font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace;`
      : ` padding: 12px 20px; max-width: 60vw; text-align: center;
          font: 500 15px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          animation: fadeOut 2.8s forwards;`);
  if (!document.getElementById('click-feedback-style')) {
    const style = document.createElement('style');
    style.id = 'click-feedback-style';
    style.textContent = `@keyframes fadeOut { 0% { opacity: 1; } 70% { opacity: 1; } 100% { opacity: 0; } }`;
    document.head.appendChild(style);
  }
  if (sticky) {
    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex; gap:6px; justify-content:flex-end; margin-bottom:6px;';
    const mk = (label, onClick) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.style.cssText = 'font:600 11px sans-serif; cursor:pointer; color:inherit;'
        + 'background:rgba(255,255,255,.22); border:0; border-radius:4px; padding:2px 8px;';
      b.onclick = onClick;
      return b;
    };
    const copy = mk('Copy', () => {
      try { navigator.clipboard.writeText(message); copy.textContent = 'Copied ✓'; } catch {}
    });
    actions.append(copy, mk('✕', () => el.remove()));
    const body = document.createElement('div');
    body.textContent = message;
    body.style.cssText = 'white-space: pre-wrap; user-select: text; -webkit-user-select: text;';
    el.append(actions, body);
  } else {
    el.textContent = message;
    setTimeout(() => el.remove(), 2800);
  }
  document.body.appendChild(el);
  raise(el); // over a view that fills the window (top-layer.js)
  lastToast = el;
  return el;
}

let markdownViewer = null;
function getMarkdownViewer() {
  if (!markdownViewer) {
    markdownViewer = createMarkdownViewer({
      onOpen: dismissResumeHintOnViewerOpen,
      focusTerminal: () => { try { terminal.focus(); } catch {} },
      terminalDock,
      agentWorking: () => agentWorking,
      readMarkdownFile: (filePath) => window.pty.readMarkdownFile(filePath),
      statMarkdownFile: (filePath, imagePaths) => window.pty.statMarkdownFile(filePath, imagePaths),
      submitMarkdownThreads: (payload) => submitMarkdownThreadsWithTerminal(payload),
      // The terminal beside a view's document, for the view's bar: what it
      // says of it, and what its count, its Send and its Resume do there.
      terminalComments: {
        state: () => terminalStateForView(),
        next: () => revealNextQueuedTerminalComment(),
        send: (options) => submitTerminalCommentBatch(options),
        resume: () => cancelTerminalFreeze('view-bar'),
      },
      // A thread the agent took to the terminal: the way to its passage,
      // and whether the passage is there yet.
      terminalRefs: {
        reveal: (number, options) => revealThreadRefInTerminal(number, options),
        passages: () => terminalPassages(),
      },
      preflightMarkdownRunbook: (payload) => window.pty.mdRunbookPreflight(payload),
      requestRunbookClone: () => window.pty.mdRunbookClone(),
      readMarkdownThreads: (payload) => window.pty.mdReadThreads(payload),
      syncMarkdownDrafts: (payload) => window.pty.mdSyncDrafts(payload),
      addMarkdownThreadMessage: (payload) => window.pty.mdAddMessage(payload),
      writeMarkdownFile: (payload) => window.pty.mdWriteFile(payload),
      showToast,
      openURL: (url) => window.pty.openURL(url),
      openDocPath: (filePath) => openMarkdownDocLink(filePath),
      openSearchBar: (scope) => openSearchBar(scope),
      closeSearchBar: () => {
        if (searchState.scope === 'markdown') closeSearchBar();
      },
      getSearchState: () => searchState,
      // Closing the md band with ✕ drops it from the viewed tier of the recents list.
      onClose: () => {
        if (!suppressViewerEvict) dismissCurrentViewer(); // user ✕ → done with this viewer
      },
      platform: window.pty.platform,
      getTerminalMetrics: () => {
        // Under the three columns the terminal is not where the band snaps to.
        if (terminalDock.isDocked()) return null;
        const rect = screenElement.getBoundingClientRect();
        return {
          top: rect.top,
          height: rect.height,
          rows: terminal.rows,
        };
      },
    });
  }
  return markdownViewer;
}

// A link in an md doc naming another file. It lands where the same path lands
// when clicked in the terminal: .md in this viewer, .html in the web viewer,
// anything else with the OS. No chooser on the way — the path was resolved
// against the doc's own directory, so it is already absolute and unambiguous.
// Recording it as a viewer entry makes the selector the way back to the doc you
// followed the link from.
async function openMarkdownDocLink(filePath) {
  if (isMarkdownDocumentPath(filePath)) {
    const opened = await getMarkdownViewer().open({ filePath });
    if (opened) recordViewer('md', filePath);
    return;
  }
  if (isHtmlDocumentPath(filePath)) {
    const res = await window.pty.resolveFileUrl(filePath);
    if (res && res.success && res.url) openUrlFromTerminal(res.url, 'md-link', false);
    else showToast(`Couldn't locate ${filePath}`);
    return;
  }
  const osOpen = await openResourceChoosing(filePath);
  if (!osOpen || (!osOpen.success && !osOpen.dismissed)) showToast(`Couldn't open ${filePath}`);
}

// No IDE listening: said once per window on a plain click, every time on a
// Ctrl/Cmd-click (src/ide-notice.js). The notice stays until dismissed, so
// the link can be followed, and it is not red: for someone without an IDE it
// is not an error, it is the one place the feature introduces itself.
const ideNoticeState = { shown: false };
function showIdeSetupNotice(notice) {
  document.querySelectorAll('.nav-feedback-ide').forEach((n) => n.remove());
  const el = document.createElement('div');
  el.className = 'nav-feedback nav-feedback-ide';
  el.style.cssText = `
    position: fixed; top: calc(var(--at-overlay-bottom, 0px) + 10px); right: 10px; z-index: 9999;
    display: flex; align-items: center; gap: 8px;
    background: #569cd6; color: white;
    padding: 8px 12px 8px 16px; border-radius: 4px;
    font-family: sans-serif; font-size: 14px;`;
  const text = document.createElement('span');
  text.textContent = notice.text + ' ';
  const link = document.createElement('a');
  link.href = notice.url;
  link.textContent = notice.linkLabel;
  link.style.cssText = 'color: inherit; text-decoration: underline; cursor: pointer;';
  link.addEventListener('click', (event) => {
    event.preventDefault();
    try { window.pty.openURL(notice.url); } catch {}
  });
  text.appendChild(link);
  const close = document.createElement('button');
  close.textContent = '✕';
  close.title = 'Dismiss';
  close.style.cssText = 'font: 600 12px sans-serif; cursor: pointer; color: inherit;'
    + 'background: rgba(255,255,255,.22); border: 0; border-radius: 4px; padding: 2px 7px;';
  close.onclick = () => el.remove();
  el.append(text, close);
  document.body.appendChild(el);
  raise(el);
}

// An unreachable IDE takes the notice path; anything else renders as before.
function maybeIdeSetupNotice(result, explicit) {
  if (!(result && !result.status && result.unreachable)) return false;
  const notice = ideUnreachableNotice(result, { explicit, state: ideNoticeState });
  if (notice) showIdeSetupNotice(notice);
  return true;
}

const explicitJump = (modifiers) => !!(modifiers && (modifiers.metaKey || modifiers.ctrlKey));

// An IDE jump, shown like every other handoff. The answer ends the pill and its
// toast takes over where the pill was. 'multiple' has no toast: the IDE's own
// picker is on its way instead, so the pill waits for that window.
async function jumpWithPill(label, jump) {
  const handoff = showHandoffPill(label, 10000);
  let result;
  try {
    result = await jump();
    return result;
  } finally {
    if (result && result.status === 'multiple') handoffPillTiming.linger(handoff);
    else handoffPillTiming.finish(handoff);
  }
}

// Show navigation result feedback, for a file or a symbol. `explicit` is a
// Ctrl/Cmd-click: a deliberate jump rather than a click that may have been a
// selection. A stray click can land here, so it fades even when red, and the
// next result replaces it.
function showNavigationFeedback(target, line, result, { explicit = false } = {}) {
  if (maybeIdeSetupNotice(result, explicit)) return;

  let message;
  let variant = 'error';

  if (!result.status) {
    // TCP failure — no status field
    message = result.error || 'Navigation failed';
  } else if (result.status === 'ok') {
    message = `Navigated to ${target}` + (line != null ? `:${line}` : '');
    variant = 'success';
  } else if (result.status === 'text_moved') {
    message = 'Line moved';
    variant = 'warn';
  } else if (result.status === 'multiple') {
    return; // the IDE shows its own picker
  } else if (result.status === 'not_found') {
    message = `Not found: ${result.message || target}`;
  } else {
    // error or unknown status
    message = result.message || 'Unknown error';
  }

  document.querySelectorAll('.nav-feedback:not(.nav-feedback-ide)').forEach((n) => n.remove());
  // Named so a test can see that an IDE navigation was attempted at all — the
  // gesture rule is about whether the call fires, which is otherwise invisible
  // on a machine with no IDE listening.
  showToast(message, { variant, sticky: false }).classList.add('nav-feedback');
}

// Design: See docs/dev/maintainer/decisions.md for full rationale. Key points:
//
// 1. APPEND-ONLY PROCESSING
//    - Only process new (unprocessed) rows, never re-process
//    - Never remove decorations (except on resize)
//    - Works because Claude Code output is mostly append-only
//    - Rare in-place changes (progress spinners) may have stale decorations - acceptable
//
// 2. ROW FILTERING
//    - Skip rows at or below cursor (still receiving input)
//    - Skip wrapped rows (processed with their parent to keep patterns intact)
//
// 3. TERMINOLOGY
//    - "Row" = buffer row (fixed width, what xterm.js getLine returns)
//    - "Logical line" = text ending with newline (may span multiple rows)
//    - We use registerDecoration() not ILinkProvider (need proactive underlines)
//
// =============================================================================

// Chooser for ambiguous file-opens: several candidates matched (a duplicate
// filename like README.md, or the cwd/home sweep), so list them and let the
// user pick. A type-to-filter input narrows the list like the session picker —
// case-insensitive, every space-separated term must match — with ↑/↓ + Enter to
// pick, click, or Esc / click-away to dismiss. The focused input is also what
// keeps keystrokes off the terminal: while it holds focus xterm's hidden
// textarea does not, so no capture-phase key-stealing is needed. Same top-center
// placement as the toast family; chrome-grey palette matching the viewer
// selector — app chrome over either backdrop. Resolves to the picked path or null.
function showPathChooser(choices) {
  return new Promise((resolve) => {
    const focusBefore = document.activeElement;
    const panel = document.createElement('div');
    // at-modal-overlay: document-level Esc handlers (viewer-band, md viewer)
    // yield to an open modal.
    panel.className = 'at-modal-overlay';
    panel.style.cssText = `
      position: fixed; top: calc(var(--at-overlay-bottom, 0px) + 16px); left: 50%; transform: translateX(-50%);
      background: #26292e; color: #d0d5db; border: 1px solid #45484e;
      border-radius: 8px; z-index: 9999; box-shadow: 0 8px 28px rgba(0,0,0,.5);
      padding: 6px; width: min(640px, 80vw); box-sizing: border-box;
      font: 12px/1.7 ui-monospace, SFMono-Regular, Menlo, monospace;`;

    const input = document.createElement('input');
    input.type = 'text';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = 'Filter…';
    input.style.cssText = `display: block; width: 100%; box-sizing: border-box;
      margin: 2px 0 6px; padding: 5px 8px; background: #17191d; color: #e6e9ed;
      border: 1px solid #3a3d43; border-radius: 4px; outline: none; font: inherit;`;
    panel.appendChild(input);

    const listEl = document.createElement('div');
    listEl.style.cssText = 'max-height: 46vh; overflow-y: auto;';
    panel.appendChild(listEl);

    // Same-named files share a long directory prefix (the cwd), and that shared
    // head is exactly what a row's end-ellipsis would keep — leaving every row
    // reading identically. Drop the common prefix so the part that DISTINGUISHES
    // the candidates (its subdir) leads the row. Filtering + highlighting run on
    // this display string; the full path is still what the pick resolves to.
    function commonDirPrefix(paths) {
      if (paths.length < 2) return '';
      let pre = paths[0];
      for (const p of paths) {
        let i = 0;
        while (i < pre.length && i < p.length && pre[i] === p[i]) i++;
        pre = pre.slice(0, i);
        if (!pre) break;
      }
      const cut = pre.lastIndexOf('/');
      return cut > 0 ? pre.slice(0, cut + 1) : '';
    }
    const prefix = commonDirPrefix(choices);
    const items = choices.map((full) => ({ full, display: prefix ? full.slice(prefix.length) : full }));

    let filtered = items.slice();
    let selected = 0;
    let rows = [];

    const terms = () => input.value.toLowerCase().split(/\s+/).filter(Boolean);

    // Wrap each term hit in <mark>, building from text nodes (never innerHTML,
    // since paths are untrusted). Overlapping ranges are merged.
    function label(path, ts) {
      const frag = document.createDocumentFragment();
      if (!ts.length) { frag.appendChild(document.createTextNode(path)); return frag; }
      const low = path.toLowerCase();
      const ranges = [];
      for (const t of ts) {
        for (let i = low.indexOf(t); i !== -1; i = low.indexOf(t, i + t.length)) {
          ranges.push([i, i + t.length]);
        }
      }
      ranges.sort((a, b) => a[0] - b[0]);
      let cursor = 0;
      for (const [s, e] of ranges) {
        if (e <= cursor) continue;
        const start = Math.max(s, cursor);
        if (start > cursor) frag.appendChild(document.createTextNode(path.slice(cursor, start)));
        const mark = document.createElement('mark');
        mark.textContent = path.slice(start, e);
        mark.style.cssText = 'background: rgba(255,213,88,.22); color: inherit; border-radius: 2px; padding: 0 1px;';
        frag.appendChild(mark);
        cursor = e;
      }
      if (cursor < path.length) frag.appendChild(document.createTextNode(path.slice(cursor)));
      return frag;
    }
    function applySel() {
      rows.forEach((r, i) => { r.style.background = i === selected ? '#1f3556' : ''; });
      if (rows[selected]) rows[selected].scrollIntoView({ block: 'nearest' });
    }
    function select(i) { selected = i; applySel(); }
    function render() {
      const ts = terms();
      filtered = items.filter((it) => { const low = it.display.toLowerCase(); return ts.every((t) => low.includes(t)); });
      listEl.innerHTML = '';
      rows = filtered.map((it, i) => {
        const row = document.createElement('div');
        row.appendChild(label(it.display, ts));
        row.title = it.full;
        row.style.cssText = `padding: 3px 10px; border-radius: 4px; cursor: pointer;
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis;`;
        row.onmouseenter = () => select(i);
        row.onclick = () => done(it.full);
        listEl.appendChild(row);
        return row;
      });
      if (selected >= rows.length) selected = Math.max(0, rows.length - 1);
      applySel();
    }
    function done(picked) {
      window.removeEventListener('mousedown', onOutside, true);
      panel.remove();
      // Over a view the keyboard goes back to who had it (focusAfterModal).
      if (document.querySelector('.at-fullscreen-surface')) focusAfterModal(focusBefore);
      resolve(picked);
    }
    function onOutside(e) {
      if (!panel.contains(e.target)) done(null);
    }
    input.addEventListener('input', () => { selected = 0; render(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); if (rows.length) select(Math.min(selected + 1, rows.length - 1)); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); if (rows.length) select(Math.max(selected - 1, 0)); }
      else if (e.key === 'Enter') { e.preventDefault(); if (rows.length) done(filtered[selected].full); }
      else if (e.key === 'Escape') { e.preventDefault(); done(null); }
    });
    window.addEventListener('mousedown', onOutside, true);
    document.body.appendChild(panel);
    raise(panel); // over a view that fills the window (top-layer.js)
    render();
    // Defer focus so the click that opened the chooser doesn't blur it.
    setTimeout(() => input.focus(), 0);
  });
}

// Resolve a path with the full everywhere-sweep (cwd hit included) and let the
// user pick. Returns the picked absolute path, or null: { dismissed } when the
// user closed the chooser, { notFound } when the sweep came up empty.
async function chooseAmongAllMatches(filePath, context = {}) {
  const res = await window.pty.resolvePathChoices(filePath, context);
  if (!res || (!res.path && !(res.choices || []).length)) return { notFound: true };
  if (res.path) return { path: res.path };
  const picked = await showPathChooser(res.choices);
  return picked ? { path: picked } : { dismissed: true };
}

// OS-open a path, routing an ambiguous result through the chooser. Dismissing
// the chooser reports { dismissed } so callers neither toast nor fall through
// to the IDE — the user already saw and declined the matches. forceChoose
// (Alt-click) sweeps everywhere up front instead of taking the nearest hit.
async function openResourceChoosing(filePath, { forceChoose = false, folders = [] } = {}) {
  if (forceChoose) {
    const chosen = await chooseAmongAllMatches(filePath, { folders });
    if (chosen.dismissed) return { success: false, dismissed: true };
    if (chosen.notFound) return { success: false, error: 'File not found' };
    return await window.pty.openResource(chosen.path);
  }
  const result = await window.pty.openResource(filePath, { folders });
  if (result && Array.isArray(result.choices) && result.choices.length) {
    const picked = await showPathChooser(result.choices);
    if (!picked) return { success: false, dismissed: true };
    return await window.pty.openResource(picked);
  }
  return result;
}

function buildFileRequest(filePath, line, column, matchText) {
  const request = { type: 'file', path: filePath };
  if (line != null) request.line = line;
  if (column != null) request.column = column;
  if (matchText != null) request.matchText = matchText;
  return request;
}

// Helper function to navigate to a file:line
async function navigateToFileLine(filePath, line, column, { copyResponse = false, matchText, landingKind, modifiers, mentionedFolders } = {}) {
  let navigablePath = normalizeNavigablePath(filePath) || filePath;
  // Folders printed around a terminal click, for the resolvers below; a
  // navigation from elsewhere (a viewer link, the search bar) has none.
  const clickFolders = () => clickContext({ mentionedFolders });
  const lineSuffix = line != null ? `:${line}` : '';
  const columnSuffix = column != null ? `:${column}` : '';
  debug(`Navigating to: ${navigablePath}${lineSuffix}${columnSuffix}`);

  // Alt-click (Option on Mac): sweep cwd AND the whole home folder and let the
  // user pick WHICH file, before deciding WHERE it opens — the picked path then
  // flows through the normal destinations below (md viewer, web viewer, IDE for
  // anchored clicks, OS open), just in absolute form.
  if (!copyResponse && modifiers && modifiers.altKey) {
    const chosen = await chooseAmongAllMatches(navigablePath, clickFolders());
    if (chosen.dismissed) return;
    if (chosen.notFound) {
      showToast(`Couldn't locate ${navigablePath}`);
      return;
    }
    navigablePath = chosen.path;
  }

  if (!copyResponse && isMarkdownDocumentPath(navigablePath)) {
    // A bare name (README.md) can match several files in the tree. Offer a
    // picker instead of silently opening the first `find` hit; a single match
    // resolves straight through. A miss is final: the viewer's read would just
    // re-run the same sweep, so report it now, in the html branch's words.
    // Alt-click has already picked an absolute path by here, so this just
    // confirms it.
    const choice = await window.pty.resolveMarkdownChoices(navigablePath, clickFolders());
    if (choice && Array.isArray(choice.choices)) {
      const picked = await showPathChooser(choice.choices);
      if (!picked) return; // dismissed — the user saw the matches and declined
      navigablePath = picked;
    } else if (choice && choice.path) {
      navigablePath = choice.path;
    } else {
      showToast(`Couldn't locate ${navigablePath}`);
      return;
    }
    if (searchState.isOpen) closeSearchBar({ restoreFocus: false });
    // A review package named as a plain path is still a review: render it,
    // rather than opening the agent's prose stripped of the diff it explains.
    // The scheme is how the agent *announces* one; a click is the user pointing
    // at it, and the destination is the same either way.
    if (isReviewPackagePath(navigablePath)) {
      openUrlFromTerminal(`review://${navigablePath}`, 'review-path', false);
      return;
    }
    // A click on a line of the file (a diff row, a path with its line) is a
    // reader going to that passage: it opens in the three columns, on it,
    // whatever view the document is in. A click on the path alone opens
    // the three columns as well, unless the reader has the document's pages
    // up by hand (markdown-viewer.js, state.layout).
    const opened = await getMarkdownViewer().open({
      filePath: navigablePath,
      line,
      matchText,
      landingKind,
      view: 'column',
    });
    if (opened) { closeWebViewer(); recordViewer('md', navigablePath); }
    // An .md path always means the viewer, never the IDE. A failed open has
    // already said so in a toast, and in the band when no doc was up.
    return;
  }

  // .html paths open in the embedded web viewer (not the IDE). Resolve to a
  // file:// URL the webview can load; Ctrl/Cmd-click → system browser.
  if (isHtmlDocumentPath(navigablePath)) {
    const res = await window.pty.resolveFileUrl(navigablePath, clickFolders());
    if (res && res.success && res.url) {
      openUrlFromTerminal(res.url, 'html-file', !!copyResponse);
    } else {
      // An .html path always means the viewer, never the IDE. If we can't locate
      // the file (e.g. relative path not under the resolved cwd), say so.
      showToast(`Couldn't locate ${navigablePath}`);
    }
    return;
  }

  // Un-anchored clicks (no :line, no match text) prefer the OS over the IDE:
  // folders open in the file explorer (Explorer on Windows, Finder on Mac),
  // files in their default app. The IDE earns a click only when it adds
  // something — landing on a line, a match, or a symbol. When the OS side
  // can't find the path at all, fall through and let the IDE try its own
  // project-relative resolution.
  if (!copyResponse && line == null && matchText == null) {
    const osOpen = await openResourceChoosing(navigablePath);
    if (osOpen && (osOpen.success || osOpen.dismissed)) return;
  }

  const result = await jumpWithPill(
    ideHandoffLabel({ filePath: navigablePath, line }),
    () => window.pty.navigateToFile(navigablePath, line, column, matchText),
  );
  debug('Navigation result:', result);
  if (copyResponse) {
    const request = buildFileRequest(navigablePath, line, column, matchText);
    const { scrollRequest, scrollResponse, ...response } = result;
    const text = JSON.stringify({ request, response, scrollRequest, scrollResponse }, null, 2);
    navigator.clipboard.writeText(text);
    showToast('Response copied to clipboard');
  } else {
    const explicit = explicitJump(modifiers);
    if (result.scrollResponse && (!result.scrollResponse.success || result.scrollResponse.status !== 'ok')) {
      const msg = result.scrollResponse.error || result.scrollResponse.message || 'scroll failed';
      showNavigationFeedback(navigablePath, line, { status: 'unknown_error', message: msg }, { explicit });
    } else {
      showNavigationFeedback(navigablePath, line, result, { explicit });
    }
  }
}

// Helper function to navigate to a symbol
async function navigateToSymbol(symbolName, fileHint = null, { copyResponse = false, modifiers } = {}) {
  debug(`Navigating to symbol: ${symbolName}${fileHint ? ` (hint: ${fileHint})` : ''}`);
  const result = await jumpWithPill(
    ideHandoffLabel({ symbolName }),
    () => window.pty.navigateToSymbol(symbolName, fileHint),
  );
  debug('Symbol result:', result);
  if (copyResponse) {
    const request = { type: 'symbol', name: symbolName };
    if (fileHint) request.fileHint = fileHint;
    const { scrollRequest, scrollResponse, ...response } = result;
    const text = JSON.stringify({ request, response, scrollRequest, scrollResponse }, null, 2);
    navigator.clipboard.writeText(text);
    showToast('Response copied to clipboard');
  } else {
    if (result.scrollResponse && (!result.scrollResponse.success || result.scrollResponse.status !== 'ok')) {
      const msg = result.scrollResponse.error || result.scrollResponse.message || 'scroll failed';
      showNavigationFeedback(symbolName, null, { status: 'unknown_error', message: msg }, { explicit: explicitJump(modifiers) });
    } else {
      showNavigationFeedback(symbolName, null, result, { explicit: explicitJump(modifiers) });
    }
  }
}

// Extract file context from a single line of text.
// Priority: diff headers > file:line patterns > bare file paths.
// Returns the file path string or null.
const _fcHeaderRegex = /(?:Update|Create)\(([^)]+)\)/;
const _fcPythonTB = /File "([^"]+)"/;
const _fcGithubLine = /([a-zA-Z0-9_./…-]+)#L\d+/;
const _fcParenLine = /([a-zA-Z0-9_./…-]+)\(\d+\)/;
const _fcFileLineCol = /([a-zA-Z0-9_./:…-]+):\d+:\d+/;
const _fcFileLine = /([a-zA-Z0-9_./:…-]+):\d+/;
const _fcBareToken = /[a-zA-Z0-9_./…-]+/g;
const _fcVersionLike = /^v?\d+\.\d+/;
const _fcTrailingLineRefBridge = /^\s*(?:,\s*~?\d+(?:\s*-\s*~?\d+)?)*\s*(?:in|of)\s+["'`]?$/i;
const _fcEditStats = /\s\+\d+(?:\s+-\d+)?(?:\s|[│┃|▎]|$)/;

function extractFileContextFromLine(text) {
  // 1. Diff headers
  let m = _fcHeaderRegex.exec(text);
  if (m) {
    const normalized = normalizeNavigablePath(m[1]);
    if (normalized) return normalized;
  }

  // 2. File:line patterns (most specific first)
  m = _fcPythonTB.exec(text);
  if (m) {
    const normalized = normalizeNavigablePath(m[1]);
    if (normalized && isLikelyFilePath(normalized)) return normalized;
  }

  m = _fcGithubLine.exec(text);
  if (m) {
    const normalized = normalizeNavigablePath(m[1]);
    if (normalized && isLikelyFilePath(normalized)) return normalized;
  }

  m = _fcParenLine.exec(text);
  if (m) {
    const normalized = normalizeNavigablePath(m[1]);
    if (normalized && isLikelyFilePath(normalized)) return normalized;
  }

  m = _fcFileLineCol.exec(text);
  if (m) {
    const normalized = normalizeNavigablePath(m[1]);
    if (normalized && isLikelyFilePath(normalized)) return normalized;
  }

  m = _fcFileLine.exec(text);
  if (m) {
    const normalized = normalizeNavigablePath(m[1]);
    if (normalized && isLikelyFilePath(normalized)) return normalized;
  }

  // 3. Bare file paths
  _fcBareToken.lastIndex = 0;
  while ((m = _fcBareToken.exec(text)) !== null) {
    const normalized = normalizeNavigablePath(m[0]);
    if (normalized && !_fcVersionLike.test(normalized) && isLikelyFilePath(normalized)) return normalized;
  }

  return null;
}

// Collect ALL file path candidates from a line with their text spans.
// Returns [{path, start, end}, ...] — used for position-aware resolution.
function extractAllFileContexts(text) {
  const results = [];
  const seenEnds = new Set();

  function add(path, start, end) {
    if (seenEnds.has(end)) return; // higher-priority pattern already claimed this position
    seenEnds.add(end);
    results.push({ path, start, end });
  }

  let m;

  // 1. Diff headers
  for (m of text.matchAll(/(?:Update|Create)\(([^)]+)\)/g)) {
    const start = m.index + m[0].indexOf(m[1]);
    const normalized = normalizeNavigablePath(m[1]);
    if (normalized) add(normalized, start, start + m[1].length);
  }

  // 2. File:line patterns (most specific first)
  for (m of text.matchAll(/File "([^"]+)"/g)) {
    const normalized = normalizeNavigablePath(m[1]);
    if (normalized && isLikelyFilePath(normalized)) {
      const start = m.index + m[0].indexOf(m[1]);
      add(normalized, start, start + m[1].length);
    }
  }

  for (m of text.matchAll(/([a-zA-Z0-9_./…-]+)#L\d+/g)) {
    const normalized = normalizeNavigablePath(m[1]);
    if (normalized && isLikelyFilePath(normalized)) {
      const start = m.index + m[0].indexOf(m[1]);
      add(normalized, start, start + m[1].length);
    }
  }

  for (m of text.matchAll(/([a-zA-Z0-9_./…-]+)\(\d+\)/g)) {
    const normalized = normalizeNavigablePath(m[1]);
    if (normalized && isLikelyFilePath(normalized)) {
      const start = m.index + m[0].indexOf(m[1]);
      add(normalized, start, start + m[1].length);
    }
  }

  for (m of text.matchAll(/([a-zA-Z0-9_./:…-]+):\d+:\d+/g)) {
    const normalized = normalizeNavigablePath(m[1]);
    if (normalized && isLikelyFilePath(normalized)) {
      const start = m.index + m[0].indexOf(m[1]);
      add(normalized, start, start + m[1].length);
    }
  }

  for (m of text.matchAll(/([a-zA-Z0-9_./:…-]+):\d+/g)) {
    const normalized = normalizeNavigablePath(m[1]);
    if (normalized && isLikelyFilePath(normalized)) {
      const start = m.index + m[0].indexOf(m[1]);
      add(normalized, start, start + m[1].length);
    }
  }

  // 3. Bare file paths
  for (m of text.matchAll(/(?:[.\/~…]|[a-zA-Z])[a-zA-Z0-9_.+~\/…-]*/g)) {
    const normalized = normalizeNavigablePath(m[0]);
    if (normalized && !_fcVersionLike.test(normalized) && isLikelyFilePath(normalized)) {
      add(normalized, m.index, m.index + m[0].length);
    }
  }

  return results;
}

function isExplicitDirectoryPath(path) {
  if (!path || !path.includes('/')) return false;
  if (!/^(?:\/|~\/|\.{1,2}\/)/.test(path)) return false;
  return !FILE_EXTENSIONS.test(path);
}

function joinDirectoryAndRelativePath(directory, relativePath) {
  if (!directory || !relativePath) return relativePath || directory;
  if (/^(?:\/|~\/|[a-zA-Z]:[\\/])/.test(relativePath)) return relativePath;
  return `${directory.replace(/[\\/]+$/, '')}/${relativePath.replace(/^[\\/]+/, '')}`;
}

function extractSplitEditDirectory(text) {
  const contexts = extractAllFileContexts(text);
  for (const ctx of contexts) {
    if (isExplicitDirectoryPath(ctx.path)) return ctx.path;
  }
  return null;
}

function extractSplitEditFile(text) {
  if (!_fcEditStats.test(text)) return null;
  const contexts = extractAllFileContexts(text);
  for (const ctx of contexts) {
    if (FILE_EXTENSIONS.test(ctx.path)) return ctx.path;
  }
  return null;
}

function findSplitEditFileContext(buffer, directoryRow) {
  const directoryLine = buffer.getLine(directoryRow);
  if (!directoryLine) return null;

  const directory = extractSplitEditDirectory(directoryLine.translateToString());
  if (!directory) return null;

  for (let r = directoryRow - 1; r >= Math.max(0, directoryRow - 3); r--) {
    const line = buffer.getLine(r);
    if (!line) continue;
    const filePath = extractSplitEditFile(line.translateToString());
    if (filePath) return joinDirectoryAndRelativePath(directory, filePath);
  }

  return null;
}

function findTrailingLineRefFileContext(bufferRow, charOffset) {
  if (charOffset == null) return null;
  const { text } = getRowText(bufferRow);
  if (!text) return null;

  const contexts = extractAllFileContexts(text);
  for (const ctx of contexts) {
    if (ctx.start < charOffset) continue;
    const bridge = text.substring(charOffset, ctx.start);
    if (_fcTrailingLineRefBridge.test(bridge)) return ctx.path;
  }

  return null;
}

function resolveLineRefFileContext(bufferRow, startOffset, endOffset) {
  return findTrailingLineRefFileContext(bufferRow, endOffset)
    || findFileContext(bufferRow, startOffset);
}

// Scan backward from bufferRow to find the nearest file context.
// When charOffset is provided, uses position-aware resolution on the current row.
function findFileContext(bufferRow, charOffset) {
  const buffer = terminal.buffer.active;
  for (let r = bufferRow; r >= Math.max(0, bufferRow - 200); r--) {
    const line = buffer.getLine(r);
    if (!line) continue;
    const text = line.translateToString();
    if (r === bufferRow && charOffset != null) {
      // Position-aware: pick rightmost file path candidate ending before click
      const contexts = extractAllFileContexts(text);
      let best = null;
      for (const ctx of contexts) {
        if (ctx.end <= charOffset && (best === null || ctx.end > best.end)) {
          best = ctx;
        }
      }
      if (best) return best.path;
    } else {
      const splitEditContext = findSplitEditFileContext(buffer, r);
      if (splitEditContext) return splitEditContext;

      const result = extractFileContextFromLine(text);
      if (result) return result;
    }
  }
  return null;
}

// A diff_line match's numbered row, parsed: the row itself, or for a piece of
// a line the CLI wrapped, the numbered row above it.
function diffLineHead(match) {
  if (match.diffHead) return match.diffHead;
  const parsed = parseDiffLineText(match.text, { allowInner: true });
  return parsed && { row: match.bufferRow, ...parsed };
}

// The file a diff line edits, named by the header above the diff's body. The
// scan starts above the body because the body is the file's own text: a path
// in it is content, like the `</strong>` that reads as /strong or a doc's link
// to comment.md.
function diffLineFileContext(match) {
  const head = diffLineHead(match);
  const top = head && diffBodyTop(terminal.buffer.active, head.row);
  return top == null ? null : findFileContext(top);
}

// A row with no number that goes on with the diff line above it is that
// line's target, as its numbered row is.
function diffWrappedRowMatch(row, text) {
  const continued = diffLineContinuedAt(terminal.buffer.active, row);
  if (!continued) return null;
  const pattern = patterns.find((candidate) => candidate.name === 'diff_line');
  return {
    text: text.slice(continued.start, continued.end),
    start: continued.start,
    end: continued.end,
    bufferRow: row,
    diffHead: continued.head,
    patternName: pattern.name,
    action: pattern.action,
    style: pattern.style,
    trimToContent: pattern.trimToContent,
    priority: 'high',
  };
}

// Scan backward (bounded, within the enclosing box) for a Cursor diff header.
// Returns the file path, or null if this row isn't inside a recognizable diff box.
function findCursorDiffHeader(bufferRow) {
  const buffer = terminal.buffer.active;
  for (let r = bufferRow; r >= Math.max(0, bufferRow - 100); r--) {
    const line = buffer.getLine(r);
    if (!line) continue;
    const text = line.translateToString();
    const header = parseCursorDiffHeader(text);
    if (header) return header.path;
    // Stop once we leave the diff body: a non-gutter, non-blank line bounds the
    // scan to the current diff block.
    if (!getCursorDiffContentSpan(text) && text.trim() !== '') return null;
  }
  return null;
}

// For a deletion, look for surviving text in the same hunk. A cut-off preview
// or the edge of the gutter bounds the search.
function cursorDiffNeighbor(bufferRow, direction) {
  const buffer = terminal.buffer.active;
  let row = bufferRow;
  for (let i = 0; i < 100; i++) {
    if (direction < 0 && row === 0) break;
    row = direction > 0 ? getRowText(row).endIndex + 1 : bufferLogicalLineStart(buffer, row - 1);
    if (row >= buffer.length) break;
    const { text } = getRowText(row);
    const parsed = parseCursorDiffRow(text);
    if (!parsed || CURSOR_DIFF_OMISSION.test(parsed.content) || parseCursorDiffHeader(text)) break;
    if (parsed.marker !== '-' && parsed.content) return parsed.content;
  }
  return null;
}

function markdownDiffRowMatch(row, text) {
  const parsed = parseCursorDiffRow(text);
  if (!parsed?.content || CURSOR_DIFF_OMISSION.test(parsed.content)
    || parseDiffLineText(text) || parseCursorDiffHeader(text)) return null;
  const filePath = findCursorDiffHeader(row);
  if (!isMarkdownDocumentPath(filePath)) return null;
  const pattern = patterns.find((candidate) => candidate.name === 'diff_block');
  return {
    text: parsed.content,
    start: parsed.contentStart,
    end: parsed.contentEnd,
    bufferRow: row,
    diffMarker: parsed.marker,
    patternName: pattern.name,
    action: pattern.action,
    style: pattern.style,
    trimToContent: pattern.trimToContent,
    priority: 'high',
  };
}

const LINE_REF_REGEX = /\b(?:[Ll]ines?\s+~?\d+(?:\s*-\s*~?\d+)?(?:,\s*~?\d+(?:\s*-\s*~?\d+)?)*|L~?\d+(?::\s*~?\d+|\s*-\s*~?\d+))/g;

function parseLineRefStartLine(text) {
  const m = /\b(?:[Ll]ines?\s+|L)~?(\d+)/.exec(text);
  return m ? parseInt(m[1], 10) : null;
}

// A path in a git diff header opens as the file it names, without git's a/ or
// b/ side prefix (git-diff-header.js); the whole printed token stays the link.
function gitDiffSideMatch(fullMatch, matchIndex, line) {
  const target = gitDiffSidePath(line, matchIndex, fullMatch);
  if (!target) return null;
  return [{ text: fullMatch, start: matchIndex, end: matchIndex + fullMatch.length, viewerTarget: target }];
}

// Pattern definitions - easy to extend (add new patterns here)
// Patterns are checked in order; more specific patterns should come first
const patterns = [
  {
    name: 'diff_line',
    // Matches diff lines in Claude Code output:
    //   628 +        code...    (addition)
    //   628 -        code...    (deletion)
    //   625          code...    (context)
    //   628 -*prose...          (prose content flush against the marker, e.g. markdown)
    regex: /^(?:\s{2,}\d+(?:\s[+-]\s*|\s{2,})\S.*|\s*[│┃|]\s+.*)$/g,
    filter: (text, line, index) => index === 0 && parseDiffLineText(text) !== null,
    style: 'hover-only',
    trimToContent: true,
    expand(fullMatch, matchIndex) {
      const bordered = getBorderedContentSpan(fullMatch);
      if (!bordered || !parseDiffLineText(bordered.content, { allowInner: true })) return null;
      return [{
        text: bordered.content,
        start: matchIndex + bordered.start,
        end: matchIndex + bordered.end,
      }];
    },
    action: async (match, options) => {
      const head = diffLineHead(match);
      if (!head) return;
      const { lineNum, codeText } = head;
      const marker = head.marker; // '+', '-', or undefined (context)

      const filePath = diffLineFileContext(match);
      if (!filePath) {
        showToast('Could not determine file path');
        return;
      }

      if (marker === '-') {
        const target = diffMinusTarget(terminal.buffer.active, head.row);
        if (target) {
          // A deleted line resolves forward to the surviving line at the deletion
          // point; flag it 'anchor' so the viewer flashes it blue, matching how the
          // live change-diff marks a deletion.
          await navigateToFileLine(filePath, target.lineNum, null, { ...options, matchText: target.codeText, landingKind: 'anchor' });
        } else {
          showToast('Could not find target line for deleted code');
          return;
        }
      } else {
        // '+' → 'exact' (green, an addition); context line → 'neutral'.
        await navigateToFileLine(filePath, lineNum, null, { ...options, matchText: codeText, landingKind: marker === '+' ? 'exact' : 'neutral' });
      }
    },
  },
  {
    name: 'source_line',
    priority: 'low',
    // Matches source code lines — bordered, gutter-marked, or indented:
    //   │ def foo():                        │   (bordered)
    //   │     return bar                    │   (bordered, indented)
    //   ▎+ def foo():                           (Cursor diff gutter; diff_block
    //                                            takes the prose rows, code lands here)
    //       def foo():                          (borderless, 4+ spaces)
    regex: /^(?:\s*[│┃|] |\s*▎| {4,}).+$/g,
    filter: (text, line, index) => {
      if (index !== 0) return false;
      return isLikelySourceLine(text);
    },
    style: 'hover-only',
    trimToContent: true,
    expand(fullMatch, matchIndex) {
      // Narrow to the code itself: past │ borders, the ▎ gutter and its +/-
      // marker, or plain indentation — chrome in matchText would make the
      // file-text search miss every time.
      const span = getSourceRowContentSpan(fullMatch);
      if (!span) return null;
      return [{
        text: span.content,
        start: matchIndex + span.start,
        end: matchIndex + span.end,
      }];
    },
    action: async (match, options) => {
      const codeText = match.text.trim();

      const filePath = findFileContext(match.bufferRow, match.start);
      if (!filePath) {
        showToast('Could not determine file path');
        return;
      }

      await navigateToFileLine(filePath, null, null, { ...options, matchText: codeText });
    },
  },
  {
    name: 'diff_block',
    priority: 'low',
    // Prose/markdown diff lines in a bordered diff box that has no line-number gutter
    // (e.g. Cursor). source_line already handles code; this fills the prose gap. Only
    // decorated when a "<path> +N [-M]" header sits above it in the same box — that gate
    // lives in decorateLogicalRow (it needs the buffer), keeping this pattern text-only.
    regex: /^\s*[│┃|▎]\s?.+$/g,
    filter: (text) => parseCursorDiffBlockLine(text) !== null,
    style: 'hover-only',
    trimToContent: true,
    expand(fullMatch, matchIndex) {
      const parsed = parseCursorDiffBlockLine(fullMatch);
      if (!parsed) return null;
      return [{
        text: fullMatch.substring(parsed.contentStart, parsed.contentEnd),
        start: matchIndex + parsed.contentStart,
        end: matchIndex + parsed.contentEnd,
      }];
    },
    action: async (match, options) => {
      const filePath = findCursorDiffHeader(match.bufferRow);
      if (!filePath) {
        showToast('Could not determine file path');
        return;
      }
      if (match.diffMarker === '-') {
        const matchText = cursorDiffNeighbor(match.bufferRow, 1) || cursorDiffNeighbor(match.bufferRow, -1);
        if (!matchText) {
          showToast('Could not find a surviving line near this deletion');
          return;
        }
        await navigateToFileLine(filePath, null, null, { ...options, matchText, landingKind: 'anchor' });
        return;
      }
      const landingKind = match.diffMarker === '+' ? 'exact' : 'neutral';
      await navigateToFileLine(filePath, null, null, { ...options, matchText: match.text.trim(), landingKind });
    },
  },
  {
    name: 'line_ref',
    // Matches "Line 294", "line 310", "Lines 597-625" in prose
    // Also matches Claude read-range output like "L20:105"
    // Also matches continuation ranges: "line 1-10, 6-9" or "lines 1-10, 20-30, 40-50"
    // Resolves file path via backward scan at click time
    regex: LINE_REF_REGEX,
    style: 'hover-only',
    action: async (match, options) => {
      const lineNum = parseLineRefStartLine(match.text);
      if (lineNum == null) return;
      const filePath = resolveLineRefFileContext(match.bufferRow, match.start, match.end);
      if (!filePath) {
        showToast('Could not determine file path');
        return;
      }
      await navigateToFileLine(filePath, lineNum, null, options);
    },
    expand(fullMatch, matchIndex) {
      const prefixMatch = /^[Ll]ines?\s+/.exec(fullMatch);
      if (!prefixMatch) return null;

      // Extract all numeric ranges from the match
      const afterPrefix = fullMatch.substring(prefixMatch[0].length);
      const groups = afterPrefix.split(/,\s*/);

      if (groups.length <= 1) return null; // single range, use default behavior

      const subMatches = [];
      let searchFrom = prefixMatch[0].length;
      for (const group of groups) {
        const groupStart = fullMatch.indexOf(group, searchFrom);
        const lineNum = parseInt(group, 10);
        subMatches.push({
          text: group,
          start: matchIndex + groupStart,
          end: matchIndex + groupStart + group.length,
          action: async (_match, options) => {
            const filePath = resolveLineRefFileContext(_match.bufferRow, _match.start, _match.end);
            if (!filePath) {
              showToast('Could not determine file path');
              return;
            }
            await navigateToFileLine(filePath, lineNum, null, options);
          },
        });
        searchFrom = groupStart + group.length;
      }
      return subMatches;
    },
  },
  {
    name: 'thread_ref',
    // A document thread's reference (thread-ref.js), which an agent prints
    // when it takes a thread to the terminal: a press shows the thread in
    // its document, beside the terminal.
    regex: new RegExp(THREAD_REF_SOURCE, 'g'),
    action: async (match) => openThreadRef(findThreadRefs(match.text)[0]),
  },
  {
    name: 'url',
    // Shared with the stream capture so a link the terminal underlines is the
    // same link auto-open sees — including the tolerated `review:// /path`.
    regex: new RegExp(VIEWER_URL_SOURCE, 'gi'),
    action: async (match, options = {}) => {
      // A web URL: plain click → system browser, Ctrl/Cmd/Alt → embedded band.
      // A local page: the reverse. The Ctrl+Alt debug chord counts as modified
      // through the modifiers it arrives with.
      const target = match.viewerTarget || match.text;
      openUrlFromTerminal(target, 'visible-url', urlClickWantsExternal(target, options.modifiers));
    },
  },
  {
    name: 'email',
    // A new message in the OS mail app. Not a viewer, so like the other OS
    // handoffs it waits out the double-click interval (terminal-nav-destination.js).
    regex: new RegExp(EMAIL_SOURCE, 'g'),
    action: async (match) => {
      try {
        await window.pty.openURL(`mailto:${encodeURI(match.text)}`);
      } catch {
        showToast('Could not open mail app');
      }
    },
  },
  {
    name: 'wsl_unc_path',
    // WSL files in Windows UNC form: \\wsl.localhost\<distro>\... (or legacy
    // \\wsl$\...). The POSIX patterns below tokenize on backslashes and would
    // only catch the trailing filename, so claim the whole span here and
    // dispatch in POSIX form. Component class excludes Windows-invalid name
    // chars — a UNC path can't contain them, and they'd swallow trailing prose.
    regex: /\\\\wsl(?:\.localhost|\$)\\[^\\\s<>:"|?*]+(?:\\[^\\\s<>:"|?*]+)+/gi,
    action: async (match, options) => openWindowsPathMatch(match, options, wslUncToPosix),
  },
  {
    name: 'windows_drive_path',
    // The Windows side of the same machine: C:\Temp\out\, C:/Temp/out. Same
    // reason as the UNC pattern for claiming the whole span — the POSIX
    // patterns tokenize on backslashes and would keep only the last segment —
    // and `plain_file` misses the forward-slash form too, since its evidence
    // test reads `C:` as an ordinary segment and a two-segment path as prose.
    // A drive letter is one letter, so \b keeps this off `foo:/bar`; the first
    // separator has to touch the colon, which keeps it off `note: /tmp/x`.
    regex: /\b[A-Za-z]:[\\/][^\\/\s<>:"|?*]+(?:[\\/][^\\/\s<>:"|?*]+)*[\\/]?/g,
    action: async (match, options) => openWindowsPathMatch(match, options, windowsDrivePathToPosix),
  },
  {
    name: 'resource_file',
    // Matches file paths ending with resource extensions (images, docs, media, archives, data)
    regex: /(?:[.\/~…]|[a-zA-Z])[a-zA-Z0-9_.+~\/…-]*\.(?:png|jpe?g|gif|svg|ico|webp|bmp|tiff?|pdf|docx?|xlsx?|pptx?|rtf|epub|mp[34]|wav|avi|mov|mkv|flac|ogg|webm|zip|tgz|gz|bz2|xz|rar|7z|zst|csv|tsv|parquet|avro)\b/gi,
    expand: gitDiffSideMatch,
    action: async (match, options = {}) => {
      const mod = options.modifiers || {};
      // A file the band renders (image, video, audio, pdf) opens there; a
      // modifier means the OS instead, and alt still raises the chooser first.
      const context = clickContext(options);
      const target = match.viewerTarget || match.text;
      if (isBandFilePath(target) && !fileWantsOsHandoff(mod)) {
        if (await openFileInViewerBand(target, context)) return;
      }
      const result = await openResourceChoosing(target, { forceChoose: !!mod.altKey, ...context });
      if (result && !result.success && !result.dismissed) {
        showToast(result.error || 'Could not open file');
      }
    },
  },
  {
    name: 'plain_file',
    // Least-specific file matcher. Explicit file+line/matchText navigation should win.
    regex: /(?:[a-zA-Z]:)?(?:[.\/~…]|[a-zA-Z])[a-zA-Z0-9_.+~\/…-]*/g,
    filter: (text, line, index) => {
      const normalized = normalizeNavigablePath(text);
      const rest = line.substring(index + text.length);
      return normalized != null
        && isLikelyFilePath(normalized)
        && !RESOURCE_EXTENSIONS.test(normalized)
        && !hasLeadingLineRefContext(line, index)
        && !/^\(\d/.test(rest);
    },
    expand: gitDiffSideMatch,
    action: async (match, options) => {
      await navigateToFileLine(match.viewerTarget || match.text, null, null, options);
    },
  },
  {
    name: 'qualified_symbol',
    priority: 'low',
    // Matches dot-separated identifiers with 2+ segments:
    // - ClassName.method, ClassName.data_member
    // - module.ClassName.method
    // - package.module.ClassName.attr
    // API resolves from rightmost segment leftward
    regex: /\b[a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)+\b/g,
    // Exclude matches that look like filenames (end with any file extension)
    filter: (text) => !FILE_EXTENSIONS.test(text),
    action: async (match, options) => {
      const fileHint = findFileContext(match.bufferRow, match.start);
      await navigateToSymbol(match.text, fileHint, options);
    },
  },
  {
    name: 'underscore_symbol',
    priority: 'low',
    // Matches identifiers with underscore: _private, my_var, __dunder__
    // Two patterns: _followed_by_stuff OR stuff_with_underscore
    regex: /\b_[a-zA-Z0-9_]+\b|\b[a-zA-Z][a-zA-Z0-9]*_[a-zA-Z0-9_]*\b/g,
    // Reject if this identifier is the stem of a filename (e.g., a_b_c in "a_b_c.py")
    // or a directory component in a file path (e.g., b_b in "a/b_b/c_c/d")
    filter: (matched, line, index) => {
      const rest = line.substring(index + matched.length);
      const extMatch = rest.match(/^(\.[a-zA-Z0-9]+)/);
      if (extMatch && FILE_EXTENSIONS.test(matched + extMatch[1])) return false;
      if (isLikelyPathNotSymbol(line, index, matched.length)) return false;
      return true;
    },
    action: async (match, options) => {
      const fileHint = findFileContext(match.bufferRow, match.start);
      await navigateToSymbol(match.text, fileHint, options);
    },
  },
  {
    name: 'camel_pascal_symbol',
    priority: 'low',
    // camelCase: lowercase start + uppercase transition (myVar, getUserName)
    // PascalCase: uppercase start + lower→upper transition (MyClass, HttpResponse)
    regex: /\b(?:[a-z][a-zA-Z0-9]*[A-Z][a-zA-Z0-9]*|[A-Z][a-zA-Z0-9]*[a-z][a-zA-Z0-9]*[A-Z][a-zA-Z0-9]*)\b/g,
    filter: (matched, line, index) => {
      // Reject very short matches (e.g., "aB") — too noisy
      if (matched.length < 4) return false;
      // Reject if followed by a file extension (e.g., MyClass.js)
      const rest = line.substring(index + matched.length);
      const extMatch = rest.match(/^(\.[a-zA-Z0-9]+)/);
      if (extMatch && FILE_EXTENSIONS.test(matched + extMatch[1])) return false;
      if (isLikelyPathNotSymbol(line, index, matched.length)) return false;
      return true;
    },
    action: async (match, options) => {
      const fileHint = findFileContext(match.bufferRow, match.start);
      await navigateToSymbol(match.text, fileHint, options);
    },
  },

  // -------------------------------------------------------------------------
  // File:Line patterns - ordered from most specific to least specific
  // -------------------------------------------------------------------------

  {
    // Python traceback: File "path/to/file.py", line 42
    name: 'python_traceback',
    regex: /File "([^"]+)", line (\d+)/g,
    action: async (match, options) => {
      const parsed = /File "([^"]+)", line (\d+)/.exec(match.text);
      if (parsed) {
        await navigateToFileLine(parsed[1], parseInt(parsed[2], 10), null, options);
      }
    },
  },
  {
    // GitHub-style line reference: file.js#L42 or file.js#L42-L50
    name: 'github_line',
    regex: /[a-zA-Z0-9_.\/…-]+\.[a-zA-Z]+#L(\d+)(?:-L\d+)?/g,
    action: async (match, options) => {
      const hashIndex = match.text.indexOf('#L');
      const filePath = match.text.substring(0, hashIndex);
      const lineMatch = /#L(\d+)/.exec(match.text);
      if (lineMatch) {
        await navigateToFileLine(filePath, parseInt(lineMatch[1], 10), null, options);
      }
    },
  },
  {
    // File with line and column: file.js:42:15 (TypeScript, ESLint, etc.)
    // Must come before file_line to match the more specific pattern first
    name: 'file_line_col',
    regex: /[a-zA-Z0-9_.\/…-]+\.[a-zA-Z0-9]+:\d+:\d+/g,
    action: async (match, options) => {
      // Split from the end: file:line:col
      const parts = match.text.split(':');
      const col = parseInt(parts.pop(), 10);
      const line = parseInt(parts.pop(), 10);
      const filePath = parts.join(':'); // rejoin in case path had colons
      await navigateToFileLine(filePath, line, col, options);
    },
  },
  {
    // Parentheses style: file.js(42), file.js(42,15), or file.py(100-200, 300-400)
    name: 'paren_line',
    regex: /[a-zA-Z0-9_.\/…-]+\.[a-zA-Z0-9]+\(\d+(?:-\d+)?(?:,\s*\d+(?:-\d+)?)*\)/g,
    action: async (match, options) => {
      const parenIndex = match.text.indexOf('(');
      const filePath = match.text.substring(0, parenIndex);
      const innerMatch = /\((\d+)(?:,\s*(\d+))?\)/.exec(match.text);
      if (innerMatch) {
        const col = innerMatch[2] ? parseInt(innerMatch[2], 10) : null;
        await navigateToFileLine(filePath, parseInt(innerMatch[1], 10), col, options);
      }
    },
    expand(fullMatch, matchIndex) {
      const parenIndex = fullMatch.indexOf('(');
      const filePath = fullMatch.substring(0, parenIndex);
      const inner = fullMatch.substring(parenIndex + 1, fullMatch.length - 1);

      // If no hyphen present, use single-match behavior (preserves line,col)
      if (!inner.includes('-')) {
        return [{
          text: fullMatch,
          start: matchIndex,
          end: matchIndex + fullMatch.length,
          action: async (match, options) => {
            const m = /\((\d+)(?:,\s*(\d+))?\)/.exec(match.text);
            if (m) {
              const col = m[2] ? parseInt(m[2], 10) : null;
              await navigateToFileLine(filePath, parseInt(m[1], 10), col, options);
            }
          },
        }];
      }

      // Multi-reference mode: split by ", " and create one sub-match per group.
      // A group's text is only its range, so each one carries the path as its
      // viewer target: the click rule reads the destination from it, and
      // notes.md(10-20, 30-40) opens the md viewer as notes.md(12) does.
      const groups = inner.split(/,\s*/);
      const subMatches = [];
      let searchFrom = parenIndex + 1; // position within fullMatch after '('
      for (const group of groups) {
        const groupStart = fullMatch.indexOf(group, searchFrom);
        const line = parseInt(group, 10); // first number in e.g. "100-200"
        subMatches.push({
          text: group,
          start: matchIndex + groupStart,
          end: matchIndex + groupStart + group.length,
          viewerTarget: filePath,
          action: async (_match, options) => {
            await navigateToFileLine(filePath, line, null, options);
          },
        });
        searchFrom = groupStart + group.length;
      }
      return subMatches;
    },
  },
  {
    // Comment-prefixed bare line reference: # :344, # :190
    // Common in call trees / documentation where filename is on a prior line
    // Resolves file via backward scan (findFileContext)
    name: 'comment_line_ref',
    regex: /#\s*:~?\d+(?:-~?\d+)?/g,
    filter: (text, line, index) => {
      // Require # preceded by whitespace or start-of-line (avoid URL fragments like foo#:123)
      if (index > 0 && !/\s/.test(line[index - 1])) return false;
      return true;
    },
    action: async (match, options) => {
      const m = /:~?(\d+)/.exec(match.text);
      if (!m) return;
      const lineNum = parseInt(m[1], 10);
      const filePath = findFileContext(match.bufferRow, match.start);
      if (!filePath) {
        showToast('Could not determine file path');
        return;
      }
      await navigateToFileLine(filePath, lineNum, null, options);
    },
  },
  {
    // Basic file:line - most common format
    // Matches: src/main.js:42, ./file.py:10, /absolute/path.rs:100
    // Also handles extensionless files: Makefile:10, Dockerfile:5
    // Requires path to start with letter, dot, or slash (not just digits)
    // Uses negative lookahead (?!:\d) to avoid matching file:line:col (handled above)
    name: 'file_line',
    regex: /(?:[.\/…]|[a-zA-Z])[a-zA-Z0-9_.\/…-]*(?:\.[a-zA-Z0-9]+)?:~?\d+(?:-~?\d+)?(?!:\d)/g,
    action: async (match, options) => {
      const lastColonIndex = match.text.lastIndexOf(':');
      const filePath = match.text.substring(0, lastColonIndex);
      const line = parseInt(match.text.substring(lastColonIndex + 1).replace(/~/g, ''), 10);

      // Skip if filePath looks invalid (e.g., just numbers or too short)
      if (filePath.length < 2 || /^\d+$/.test(filePath)) {
        return;
      }

      await navigateToFileLine(filePath, line, null, options);
    },
  },
];

// Track processed rows - stores text at processing time for content-drift detection
const processedRows = new Map();  // bufferLineIndex -> text at processing time

// Store decorations by starting row (for cleanup on resize)
const decorations = new Map(); // bufferLineIndex -> { marker, decoration, matchKey }[]
const decorationElements = new Map(); // matchKey -> Set<HTMLElement>
const decorationStyles = new Map(); // matchKey -> { fgColor, isHoverOnly }
let altBufferDirty = false;
let decorationProcessScheduled = false;
let hoveredMatchKey = null;
// The link whose plain click is waiting out the double-click interval, as
// { key, ms }: it fills left to right over the wait and is full as it fires.
let pendingMatchMark = null;

// Every fragment of a renderer-wrapped target shares one key, so the whole
// target lights up together, as a soft-wrapped link does across its rows.
function getMatchKey(match) {
  if (match.joinRow != null) return `${match.joinRow}:${match.patternName}:${match.viewerTarget}`;
  return `${match.bufferRow}:${match.start}:${match.end}:${match.patternName}:${match.text}`;
}

function pendingMsFor(matchKey) {
  return pendingMatchMark && pendingMatchMark.key === matchKey ? pendingMatchMark.ms : 0;
}

function setPendingMatch(match, ms) {
  if (match && !document.getElementById('click-pending-style')) {
    const style = document.createElement('style');
    style.id = 'click-pending-style';
    style.textContent = '@keyframes at-click-pending { from { background-size: 0% 100%; } to { background-size: 100% 100%; } }';
    document.head.appendChild(style);
  }
  const previousKey = pendingMatchMark && pendingMatchMark.key;
  pendingMatchMark = match ? { key: getMatchKey(match), ms } : null;
  if (previousKey) updateRenderedMatchStyle(previousKey);
  if (pendingMatchMark) updateRenderedMatchStyle(pendingMatchMark.key);
  if (drawnLink) showDrawnLink(); // a link in the dock's rows shows its wait too
}

function applyDecorationElementStyle(element, { fgColor, isHoverOnly }, isHovered, pendingMs = 0) {
  if (!element) return;
  element.style.borderBottom = isHovered || pendingMs
    ? `1px solid ${fgColor}, 0.7)`
    : (isHoverOnly ? 'none' : `1px dotted ${fgColor}, 0.3)`);
  element.style.backgroundColor = isHovered ? `${fgColor}, 0.08)` : 'transparent';
  element.style.backgroundImage = pendingMs ? `linear-gradient(${fgColor}, 0.22), ${fgColor}, 0.22))` : '';
  element.style.backgroundRepeat = 'no-repeat';
  element.style.animation = pendingMs ? `at-click-pending ${pendingMs}ms linear forwards` : '';
  element.style.pointerEvents = 'none';
  element.style.boxSizing = 'border-box';
}

function rememberDecorationElement(matchKey, element) {
  const previousKey = element._matchKey;
  if (previousKey && previousKey !== matchKey) {
    const previousElements = decorationElements.get(previousKey);
    if (previousElements) {
      previousElements.delete(element);
      if (previousElements.size === 0) decorationElements.delete(previousKey);
    }
  }

  let elements = decorationElements.get(matchKey);
  if (!elements) {
    elements = new Set();
    decorationElements.set(matchKey, elements);
  }
  elements.add(element);
  element._matchKey = matchKey;
}

function releaseDecorationElements(matchKey) {
  const elements = decorationElements.get(matchKey);
  if (elements) {
    for (const element of elements) {
      if (element && element._matchKey === matchKey) {
        delete element._matchKey;
      }
    }
  }
  decorationElements.delete(matchKey);
  decorationStyles.delete(matchKey);
}

function updateRenderedMatchStyle(matchKey) {
  if (!matchKey) return;
  const style = decorationStyles.get(matchKey);
  const elements = decorationElements.get(matchKey);
  if (!style || !elements) return;
  for (const element of elements) {
    applyDecorationElementStyle(element, style, hoveredMatchKey === matchKey, pendingMsFor(matchKey));
  }
}

let hoveredMatchCursor = '';

function setHoveredMatch(match, event) {
  // All navigable targets now respond to a plain click, including hover marks.
  const nextCursor = matchForPress(match, event) ? 'pointer' : '';
  if (screenElement && nextCursor !== hoveredMatchCursor) {
    hoveredMatchCursor = nextCursor;
    screenElement.style.cursor = nextCursor;
  }

  const nextKey = match ? getMatchKey(match) : null;
  if (nextKey === hoveredMatchKey) return;

  const previousKey = hoveredMatchKey;
  hoveredMatchKey = nextKey;

  if (previousKey) updateRenderedMatchStyle(previousKey);
  if (nextKey) updateRenderedMatchStyle(nextKey);
}

// Parse a row for all pattern matches
function parseRow(text) {
  const matches = [];

  for (const pattern of patterns) {
    // Reset regex lastIndex for fresh matching
    pattern.regex.lastIndex = 0;

    for (const match of text.matchAll(pattern.regex)) {
      // Skip if pattern has a filter that rejects this match
      if (pattern.filter && !pattern.filter(match[0], text, match.index)) {
        continue;
      }
      const matchBase = {
        patternName: pattern.name,
        action: pattern.action,
        style: pattern.style,
        trimToContent: pattern.trimToContent,
        priority: pattern.priority || 'high',
      };
      if (pattern.expand) {
        const subMatches = pattern.expand(match[0], match.index, text);
        if (subMatches) {
          for (const sub of subMatches) {
            matches.push({
              text: sub.text,
              start: sub.start,
              end: sub.end,
              ...matchBase,
              viewerTarget: sub.viewerTarget,
              action: sub.action || pattern.action,
            });
          }
          continue;
        }
      }
      {
        matches.push({
          text: match[0],
          start: match.index,
          end: match.index + match[0].length,
          ...matchBase,
        });
      }
    }
  }

  // Resolve overlapping matches with priority awareness:
  // High-priority matches (file:line, URLs, etc.) are placed first,
  // then low-priority matches (source_line, symbols) fill remaining gaps.
  const high = matches.filter(m => m.priority !== 'low');
  const low = matches.filter(m => m.priority === 'low');

  // Sort each group by start position, then by length descending
  const byPos = (a, b) => a.start - b.start || b.end - a.end;
  high.sort(byPos);
  low.sort(byPos);

  // Greedy non-overlapping selection for high-priority matches
  const placed = [];
  for (const match of high) {
    if (placed.length === 0 || match.start >= placed[placed.length - 1].end) {
      placed.push(match);
    }
  }

  // Fit low-priority matches into gaps not claimed by high-priority
  for (const match of low) {
    // Binary-style check: does this match overlap any placed match?
    const overlaps = placed.some(p =>
      match.start < p.end && match.end > p.start
    );
    if (!overlaps) {
      placed.push(match);
    }
  }

  // Re-sort by position for consistent output
  placed.sort(byPos);

  return placed;
}

// Get text content from a buffer row, joining wrapped lines
function getRowText(bufferLineIndex) {
  const logical = readBufferLogicalLine(terminal.buffer.active, bufferLineIndex);
  return logical ? { text: logical.text, endIndex: logical.endRow } : { text: '', endIndex: bufferLineIndex };
}

// Where a decoration pass starts: the logical line holding `row`, backed up to
// the head of any renderer-wrapped target that line continues, so a viewport
// opening on a continuation row still decorates the join whole rather than
// its tail as a misleading standalone `ng.md` target.
function decorationScanStart(buffer, row) {
  return rendererWrappedRunStart(buffer, row);
}

function getMouseBufferPosition(event) {
  // Over a row the dock draws beside the document's column (terminal-dock.js),
  // which is a row of the same buffer.
  const drawn = terminalDock.cellAt(event);
  if (drawn) return { buffer: terminal.buffer.active, bufferRow: drawn.row, col: drawn.col };
  const coords = terminal?._core?._mouseService?.getCoords?.(
    event,
    screenElement,
    terminal.cols,
    terminal.rows,
  );
  if (!coords) return null;

  const [col, row] = coords;
  return {
    buffer: terminal.buffer.active,
    bufferRow: terminal.buffer.active.viewportY + row - 1,
    col: col - 1,
  };
}

function getLogicalLineOffset(buffer, logicalStart, bufferRow, col) {
  let offset = 0;
  for (let row = logicalStart; row < bufferRow; row++) {
    const line = buffer.getLine(row);
    if (!line) break;
    offset += line.translateToString().length;
  }
  return offset + Math.max(0, col);
}

// Prose punctuation hugging a token isn't part of it: "path/to/file.js," should
// paste as the path, "word" without its quotes. Trailing sentence punctuation
// always goes; brackets/quotes only when their partner isn't inside the token,
// so "func()" and "[tag]" stay whole. Leading dots are kept (./scripts, .env).
const TOKEN_CLOSERS = { ')': '(', ']': '[', '}': '{', '>': '<' };
const TOKEN_OPENERS = { '(': ')', '[': ']', '{': '}', '<': '>' };
function trimTokenEdges(token) {
  let w = String(token || '');
  for (;;) {
    const last = w[w.length - 1];
    if (!last) break;
    if ('.,;:!?\'"`'.includes(last)) { w = w.slice(0, -1); continue; }
    if (TOKEN_CLOSERS[last] && !w.includes(TOKEN_CLOSERS[last])) { w = w.slice(0, -1); continue; }
    break;
  }
  for (;;) {
    const first = w[0];
    if (!first) break;
    if ('\'"`'.includes(first)) { w = w.slice(1); continue; }
    if (TOKEN_OPENERS[first] && !w.includes(TOKEN_OPENERS[first])) { w = w.slice(1); continue; }
    break;
  }
  return w;
}

// The "long" word under the mouse: the whitespace-delimited token on the
// logical (unwrapped) line, edge punctuation trimmed. '' when the mouse is on
// whitespace or off the text.
function getWordAtMouseEvent(event) {
  const position = getMouseBufferPosition(event);
  if (!position) return '';
  const { buffer, bufferRow, col } = position;
  const logicalStart = bufferLogicalLineStart(buffer, bufferRow);
  const { text } = getRowText(logicalStart);
  if (!text) return '';
  const offset = getLogicalLineOffset(buffer, logicalStart, bufferRow, col);
  if (offset >= text.length || /\s/.test(text[offset])) return '';
  let start = offset;
  let end = offset;
  while (start > 0 && !/\s/.test(text[start - 1])) start -= 1;
  while (end < text.length && !/\s/.test(text[end])) end += 1;
  return trimTokenEdges(text.slice(start, end));
}

// A fragment answers as the pattern that would claim its target printed
// whole: a review link as a url, a file the band renders or the OS opens as a
// resource, and any other path as a plain file, or as a file line when
// printed with one, which navigateToFileLine sends to its viewer or editor at
// that line.
function rendererWrappedTargetSegmentMatch(analysis, segment) {
  const { kind, key } = analysis.entry;
  const { line } = analysis;
  const patternName = kind === 'review' ? 'url'
    : isBandFilePath(key) || RESOURCE_EXTENSIONS.test(key) ? 'resource_file'
    : line != null ? 'file_line' : 'plain_file';
  const pattern = patterns.find((candidate) => candidate.name === patternName);
  if (!pattern) return null;
  return {
    text: segment.text,
    viewerTarget: key,
    joinRow: analysis.headRow,
    start: segment.start,
    end: segment.end,
    bufferRow: segment.row,
    patternName,
    // file_line reads the path and line off its text, which here is a fragment.
    action: patternName === 'file_line'
      ? (_match, options) => navigateToFileLine(key, line, null, options)
      : pattern.action,
    style: pattern.style,
    trimToContent: pattern.trimToContent,
    priority: pattern.priority || 'high',
  };
}

function overlapsSpan(match, spans) {
  return spans.some((span) => match.start < span.end && match.end > span.start);
}

// Text pasted mid-prompt needs a separator: when the character just left of
// the cursor is non-space (a half-typed argument), prepend a space. A fresh
// prompt ends in space ("$ ", "> "), so nothing is added there.
function pastedTextNeedsLeadingSpace() {
  const buffer = terminal.buffer.active;
  if (buffer.cursorX <= 0) return false;
  const line = buffer.getLine(buffer.baseY + buffer.cursorY);
  if (!line) return false;
  return /\S$/.test(line.translateToString(false, 0, buffer.cursorX));
}

// A content line's destination lives above it in the buffer — the Edited
// header over a diff box, the enclosing file of a source row — so whether its
// plain click opens in-app can't be read off the match text. Resolve the same
// context the click action would use and stamp it on the match for the
// press/hover logic (opensImmediately). Memoized: this runs on every mousemove, and
// the resolution is a backward buffer scan. The match text is part of the key
// so a scrollback trim that shifts absolute rows re-resolves instead of
// serving another line's context.
const contextPathCache = new Map();
const CONTEXT_PATH_CACHE_MAX = 200;

function stampContextPath(match) {
  if (!CONTEXT_PATH_PATTERNS.has(match.patternName)) return match;
  const key = `${match.bufferRow}:${match.start}:${match.patternName}:${match.text}`;
  if (contextPathCache.has(key)) {
    match.contextPath = contextPathCache.get(key);
    return match;
  }
  const contextPath = decorationNavigationContext(match);
  if (contextPathCache.size >= CONTEXT_PATH_CACHE_MAX) contextPathCache.clear();
  contextPathCache.set(key, contextPath);
  match.contextPath = contextPath;
  return match;
}

function getClickableMatchAtMouseEvent(event) {
  const position = getMouseBufferPosition(event);
  if (!position) return null;

  const { buffer, bufferRow, col } = position;
  const logicalStart = bufferLogicalLineStart(buffer, bufferRow);

  // A renderer-wrapped target answers for all its fragments once the joined
  // file is confirmed, and holds them back while that check is in flight. A
  // join that names no file leaves its fragments to the ordinary matchers.
  const claimed = [];
  for (const analysis of rendererWrappedTargetsAt(buffer, logicalStart)) {
    const { status } = ensureRendererWrappedViewerValidation(analysis.entry);
    if (status === 'invalid') continue;
    const segment = analysis.segments.find((candidate) => (
      candidate.row === bufferRow && col >= candidate.start && col < candidate.end
    ));
    if (segment) return status === 'valid' ? rendererWrappedTargetSegmentMatch(analysis, segment) : null;
    claimed.push(...analysis.spans.filter((span) => span.row === logicalStart));
  }

  // Stitched image-attachment paths span rows and are invisible to parseRow;
  // resolve them first so a click anywhere on the path opens the whole file.
  const imageMatch = imageAttachmentMatchAt(buffer, bufferRow, col);
  if (imageMatch) return imageMatch;

  const { text } = getRowText(logicalStart);
  if (!text) return null;

  const charOffset = getLogicalLineOffset(buffer, logicalStart, bufferRow, col);
  for (const match of logicalLineMatches(logicalStart, text, claimed)) {
    if (charOffset >= match.start && charOffset < match.end) {
      return stampContextPath(match);
    }
  }

  return null;
}

// The decorations for a match, one per physical row it covers. A match on a
// line xterm soft-wraps runs on past the row it starts on; each row's piece is
// marked, and under the match's one key they light up together.
function createDecorations(bufferLineIndex, match) {
  const buffer = terminal.buffer.active;

  // Calculate which screen row and column the match starts at
  let remainingOffset = match.start;
  let currentRow = bufferLineIndex;
  let col = 0;

  while (remainingOffset > 0) {
    const line = buffer.getLine(currentRow);
    if (!line) break;

    const lineLength = line.translateToString().length;
    if (remainingOffset < lineLength) {
      col = remainingOffset;
      break;
    }
    remainingOffset -= lineLength;
    currentRow++;
  }

  const entries = [];
  for (let remaining = match.text.length; remaining > 0; currentRow++, col = 0) {
    const line = buffer.getLine(currentRow);
    const width = Math.min(remaining, (line ? line.translateToString().length : terminal.cols) - col);
    if (width > 0) {
      const entry = createRowDecoration(currentRow, col, width, match);
      if (entry) entries.push(entry);
    }
    remaining -= Math.max(width, 0);
    if (!buffer.getLine(currentRow + 1)?.isWrapped) break;
  }
  return entries;
}

// The decoration for the piece of `match` that `width` cells from `col` on
// `currentRow` show.
function createRowDecoration(currentRow, col, width, match) {
  const buffer = terminal.buffer.active;
  let adjustedCol = col;
  let adjustedWidth = width;

  if (match.trimToContent) {
    const trimLine = buffer.getLine(currentRow);
    if (trimLine) {
      const matchEnd = col + adjustedWidth;

      // Helper: is this cell meaningful (non-blank or colored)?
      const isMeaningful = (cell) => {
        if (!cell) return false;
        if (cell.getChars().trim() !== '') return true;
        if (!cell.isFgDefault() || !cell.isBgDefault()) return true;
        return false;
      };

      // Scan left→right for first meaningful cell
      let firstContent = matchEnd;
      for (let c = col; c < matchEnd; c++) {
        if (isMeaningful(trimLine.getCell(c))) { firstContent = c; break; }
      }

      // Scan right→left for last meaningful cell
      let lastContent = firstContent;
      for (let c = matchEnd - 1; c >= firstContent; c--) {
        if (isMeaningful(trimLine.getCell(c))) { lastContent = c; break; }
      }

      if (firstContent < matchEnd) {
        adjustedCol = firstContent;
        adjustedWidth = lastContent - firstContent + 1;
      }
    }
  }

  // Create marker at the row
  const marker = terminal.registerMarker(currentRow - buffer.baseY - buffer.cursorY);

  if (!marker) {
    console.warn('Failed to create marker at row', currentRow);
    return null;
  }

  const decoration = terminal.registerDecoration({
    marker,
    x: adjustedCol,
    width: adjustedWidth,
    layer: 'top',
  });

  if (!decoration) {
    console.warn('Failed to create decoration');
    marker.dispose();
    return null;
  }

  const matchKey = getMatchKey(match);

  // Read the visual text color from the terminal buffer cell
  const line = buffer.getLine(currentRow);
  let fgColor = 'rgba(212, 212, 212';  // fallback to theme foreground #d4d4d4
  // ANSI-16 palette matching the theme (lines 10-31)
  const ansi16 = [
    '30, 30, 30',     '244, 71, 71',    '106, 153, 85',   '220, 220, 170',
    '86, 156, 214',   '197, 134, 192',  '78, 201, 176',    '212, 212, 212',
    '128, 128, 128',  '244, 71, 71',    '106, 153, 85',    '220, 220, 170',
    '86, 156, 214',   '197, 134, 192',  '78, 201, 176',    '255, 255, 255',
  ];
  if (line) {
    const cell = line.getCell(adjustedCol);
    if (cell) {
      // When inverse (SGR 7) is active, the renderer swaps fg/bg visually.
      // So the visual text color comes from the logical bg, not fg.
      const inverse = cell.isInverse();
      const colorVal = inverse ? cell.getBgColor() : cell.getFgColor();
      const isRGB    = inverse ? cell.isBgRGB()    : cell.isFgRGB();
      const isPal    = inverse ? cell.isBgPalette() : cell.isFgPalette();
      const isDef    = inverse ? cell.isBgDefault() : cell.isFgDefault();

      if (isRGB) {
        const r = (colorVal >> 16) & 0xFF;
        const g = (colorVal >> 8) & 0xFF;
        const b = colorVal & 0xFF;
        fgColor = `rgba(${r}, ${g}, ${b}`;
      } else if (isPal) {
        let idx = colorVal;
        // Bold text with palette 0-7 is rendered as bright 8-15
        if (cell.isBold() && idx < 8) {
          idx += 8;
        }
        if (idx < 16) {
          fgColor = `rgba(${ansi16[idx]}`;
        }
      } else if (isDef) {
        // Default color: inverse swaps, so default-bg → theme bg as text color
        fgColor = inverse ? 'rgba(30, 30, 30' : 'rgba(212, 212, 212';
      }
    }
  }

  // Handle rendering and click
  // Note: Decoration elements are overlays, they don't contain the text.
  // We use border-bottom for underline effect, matching the text's foreground color.
  decoration.onRender((element) => {
    // xterm hides all decorations in the alternate buffer, so restore visibility
    // only for rows that are actually visible there. In the normal buffer we must
    // preserve xterm's own off-screen hiding behavior to avoid ghost underlines.
    const viewportLine = marker.line - terminal.buffer.active.viewportY;
    if (isAlternateBufferActive() && viewportLine >= 0 && viewportLine < terminal.rows) {
      element.style.display = 'block';
    }
    // Preserve the quiet resting appearance of IDE/OS targets. Their underline
    // on hover now promises a delayed plain click; immediate links stay marked.
    const isHoverOnly = match.style === 'hover-only' || !opensImmediately(match);
    decorationStyles.set(matchKey, { fgColor, isHoverOnly });
    rememberDecorationElement(matchKey, element);
    applyDecorationElementStyle(element, { fgColor, isHoverOnly }, hoveredMatchKey === matchKey, pendingMsFor(matchKey));

    debug('Decoration rendered:', match.text, 'at col', adjustedCol, 'width', adjustedWidth);
  });

  debug('Created decoration for:', match.text, 'at row', currentRow, 'col', adjustedCol, 'width', adjustedWidth);
  return { marker, decoration, matchKey };
}

function disposeDecorationsForRow(row) {
  const rowDecorations = decorations.get(row);
  if (!rowDecorations) return;
  for (const entry of rowDecorations) {
    entry.decoration.dispose();
    entry.marker.dispose();
    releaseDecorationElements(entry.matchKey);
  }
  decorations.delete(row);
}

function clearStoredRow(row, buffer = terminal.buffer.active) {
  disposeDecorationsForRow(row);
  processedRows.delete(row);

  let nextRow = row + 1;
  while (processedRows.has(nextRow)) {
    const nextLine = buffer.getLine(nextRow);
    if (!nextLine || !nextLine.isWrapped) break;
    disposeDecorationsForRow(nextRow);
    processedRows.delete(nextRow);
    nextRow++;
  }
}

// Draw the underline over each on-screen segment of a stitched image attachment
// beginning at `row`. Returns the last row of the span, or -1 when `row` is not
// an attachment head. Idempotent: an unchanged, already-decorated span is left
// as-is. Clicks are resolved independently by imageAttachmentMatchAt, so these
// decorations are purely the visual affordance.
function decorateImageAttachmentRow(buffer, row) {
  const analysis = analyzeImageAttachment(buffer, row);
  if (!analysis) return -1;

  const headLine = buffer.getLine(row);
  const headRaw = headLine ? headLine.translateToString() : '';
  if (processedRows.get(row) === headRaw && decorations.has(row)) {
    return analysis.endRow; // already decorated and unchanged
  }

  clearStoredRow(row, buffer);
  const rowDecorations = [];
  for (const seg of analysis.segments) {
    try {
      rowDecorations.push(...createDecorations(seg.row, imageAttachmentSegmentMatch(analysis, seg)));
    } catch (e) {
      console.error('[decor] Failed image attachment decoration:', e.message);
    }
  }
  if (rowDecorations.length > 0) decorations.set(row, rowDecorations);
  for (let i = row; i <= analysis.endRow; i++) {
    const line = buffer.getLine(i);
    processedRows.set(i, line ? line.translateToString() : '');
  }
  return analysis.endRow;
}

// Decorate the run of logical lines that renderer-wrapped targets join, from
// `row` on (a continuation row may itself begin the next target): one coherent
// affordance over every fragment of each confirmed target, and the ordinary
// matches everywhere else on those lines. A target still being checked holds
// its fragments back; one that names no file leaves them to the ordinary
// matchers. The click resolver independently rebuilds the same matches, so a
// decoration remains visual-only just like image attachments. Returns the
// run's last row, or -1 when `row` begins no wrapped target.
function decorateRendererWrappedTargetRow(buffer, row) {
  const joins = [];
  for (let analysis = analyzeRendererWrappedTarget(buffer, row); analysis;
    analysis = analyzeRendererWrappedTarget(buffer, analysis.tailRow)) {
    joins.push({ analysis, validation: ensureRendererWrappedViewerValidation(analysis.entry) });
  }
  if (!joins.length) return -1;
  const endRow = joins[joins.length - 1].analysis.endRow;
  const signature = joins
    .map(({ analysis, validation }) => `${analysis.signature}\0${validation.status}`)
    .join('\0');
  const anyValid = joins.some(({ validation }) => validation.status === 'valid');
  if (processedRows.get(row) === signature && (!anyValid || decorations.has(row))) {
    return endRow;
  }

  for (let physicalRow = row; physicalRow <= endRow; physicalRow++) {
    clearStoredRow(physicalRow, buffer);
  }
  const claimed = joins
    .filter(({ validation }) => validation.status !== 'invalid')
    .flatMap(({ analysis }) => analysis.spans);
  // Each join after the first begins on the line the one before it ends on.
  const lines = joins.flatMap(({ analysis }, index) => (index ? analysis.lines.slice(1) : analysis.lines));
  const rowDecorations = [];
  for (const line of lines) {
    const lineClaims = claimed.filter((span) => span.row === line.startRow);
    rowDecorations.push(...logicalLineDecorations(line.startRow, line.text, lineClaims));
  }
  for (const { analysis, validation } of joins) {
    if (validation.status !== 'valid') continue;
    for (const segment of analysis.segments) {
      const match = rendererWrappedTargetSegmentMatch(analysis, segment);
      if (!match) continue;
      try {
        rowDecorations.push(...createDecorations(segment.row, match));
      } catch (error) {
        console.error('[decor] Failed renderer-wrapped target decoration:', error.message);
      }
    }
  }
  if (rowDecorations.length > 0) decorations.set(row, rowDecorations);
  for (let physicalRow = row; physicalRow <= endRow; physicalRow++) {
    processedRows.set(physicalRow, signature);
  }
  return endRow;
}

// The matches on one logical line, except those that overlap a `claimed` span
// (offsets into `text`). The rows above identify wrapped pieces of numbered
// diffs and unnumbered Markdown diff rows, even when they contain file links.
function logicalLineMatches(row, text, claimed = []) {
  let diff = diffWrappedRowMatch(row, text) || markdownDiffRowMatch(row, text);
  if (diff && overlapsSpan(diff, claimed)) diff = null;
  const spans = diff ? [...claimed, diff] : claimed;
  const matches = parseRow(text).filter((match) => !overlapsSpan(match, spans));
  for (const match of matches) match.bufferRow = row;
  return diff ? [diff, ...matches] : matches;
}

// Decorations for the matches on one logical line.
function logicalLineDecorations(row, text, claimed = []) {
  const matches = logicalLineMatches(row, text, claimed);
  if (matches.length > 0) {
    debug(`  Found ${matches.length} matches:`, matches.map((m) => m.text));
  }

  const rowDecorations = [];
  for (const match of matches) {
    // diff_block lines are only real when a diff header sits above them in the same
    // box; gate here (needs the buffer) so non-diff "│ - bullet" boxes aren't decorated.
    if (match.patternName === 'diff_block' && !findCursorDiffHeader(match.bufferRow)) continue;
    try {
      rowDecorations.push(...createDecorations(row, match));
    } catch (e) {
      console.error('[decor] Failed to create decoration:', e.message);
    }
  }
  return rowDecorations;
}

function decorateLogicalRow(row, text, endIndex) {
  debug(`Row ${row}: "${text.substring(0, 50)}${text.length > 50 ? '...' : ''}"`);

  const rowDecorations = logicalLineDecorations(row, text);
  if (rowDecorations.length > 0) {
    decorations.set(row, rowDecorations);
  }

  for (let i = row; i <= endIndex; i++) {
    processedRows.set(i, text);
  }
}

function rebuildAlternateViewportDecorations(buffer, viewportStart, viewportEnd) {
  let row = decorationScanStart(buffer, viewportStart);
  let processedCount = 0;

  while (row < viewportEnd) {
    const line = buffer.getLine(row);
    if (!line) {
      row++;
      continue;
    }
    if (line.isWrapped) {
      processedRows.set(row, '');
      row++;
      continue;
    }

    const rendererWrappedEnd = decorateRendererWrappedTargetRow(buffer, row);
    if (rendererWrappedEnd >= 0) {
      processedCount++;
      row = rendererWrappedEnd + 1;
      continue;
    }

    const imageEnd = decorateImageAttachmentRow(buffer, row);
    if (imageEnd >= 0) {
      processedCount++;
      row = imageEnd + 1;
      continue;
    }

    const { text, endIndex } = getRowText(row);
    const storedText = processedRows.get(row);
    if (storedText !== text) {
      clearStoredRow(row, buffer);
      decorateLogicalRow(row, text, endIndex);
      processedCount++;
    }
    row = endIndex + 1;
  }

  altBufferDirty = false;
  if (processedCount > 0) {
    debug(`Processed ${processedCount} alternate-buffer rows`);
  }
}

// Main decoration loop - runs every 500ms
// Only processes rows that are:
//   - In the visible viewport
//   - Above the cursor (rows at/below cursor may still be receiving input)
//   - Not already processed (append-only strategy)
function processVisibleRowsNow() {
  const buffer = terminal.buffer.active;
  const viewportStart = buffer.viewportY;
  const viewportEnd = Math.min(buffer.length, viewportStart + terminal.rows);
  const profile = {
    mode: buffer.type,
    viewportRows: Math.max(0, viewportEnd - viewportStart),
    visited: 0,
    processed: 0,
    wrappedChecks: 0,
    wrappedHits: 0,
    wrappedMs: 0,
    existingMs: 0,
    imageMs: 0,
    logicalMs: 0,
    sweepMs: 0,
    alternateMs: 0,
  };

  if (buffer.type === 'alternate') {
    if (!altBufferDirty) return profile;
    debug(`Processing alternate buffer: viewport=${viewportStart}-${viewportEnd}`);
    const alternateStartedAt = performance.now();
    rebuildAlternateViewportDecorations(buffer, viewportStart, viewportEnd);
    profile.alternateMs = performance.now() - alternateStartedAt;
    return profile;
  }

  // Cursor position in absolute buffer coordinates
  // Rows at or below this are potentially still being written to
  const cursorRow = buffer.baseY + buffer.cursorY;

  debug(`Processing: viewport=${viewportStart}-${viewportEnd}, cursorRow=${cursorRow}, baseY=${buffer.baseY}, cursorY=${buffer.cursorY}`);

  let row = decorationScanStart(buffer, viewportStart);
  let processedCount = 0;

  // A renderer-wrapped target is structurally complete (the continuation
  // finishes in a file extension) and validated against the filesystem, so
  // it is safe to recognize anywhere in the viewport. TUI redraws can park the
  // cursor in the middle of otherwise stable output; applying the generic
  // row-at/below-cursor rule here would decorate only the first fragment. The
  // other matches on the joined lines come along: a later write to any of them
  // changes the run's signature, which redecorates it.
  const rendererWrappedHeads = new Set();

  while (row < viewportEnd) {
    profile.visited++;
    profile.wrappedChecks++;
    const wrappedStartedAt = performance.now();
    const rendererWrappedEnd = decorateRendererWrappedTargetRow(buffer, row);
    profile.wrappedMs += performance.now() - wrappedStartedAt;
    if (rendererWrappedEnd >= 0) {
      profile.wrappedHits++;
      profile.processed++;
      rendererWrappedHeads.add(row);
      processedCount++;
      row = rendererWrappedEnd + 1;
      continue;
    }

    // Ordinary patterns still wait until their logical row is above the cursor,
    // because a shell prompt or streaming line may only be partially written.
    if (row >= cursorRow) {
      const { endIndex } = getRowText(row);
      row = endIndex + 1;
      continue;
    }

    // Skip if already processed — but check for content drift
    if (processedRows.has(row)) {
      const existingStartedAt = performance.now();
      const { text: currentText } = getRowText(row);
      profile.existingMs += performance.now() - existingStartedAt;
      if (currentText === processedRows.get(row)) {
        row++;
        continue;  // Same content, skip
      }
      // Content changed — dispose old decorations and re-process
      debug(`Row ${row} content changed, re-processing`);
      clearStoredRow(row, buffer);
      // Fall through to normal processing below
    }

    // Skip wrapped lines (they're processed with their parent)
    const line = buffer.getLine(row);
    if (!line) {
      row++;
      continue;
    }
    if (line.isWrapped) {
      processedRows.set(row, '');  // wrapped rows: sentinel value
      row++;
      continue;
    }

    // Claude Code image attachments span rows by hanging indent, not xterm wrap;
    // stitch and decorate them as one span before the generic per-row matchers.
    const imageStartedAt = performance.now();
    const imageEnd = decorateImageAttachmentRow(buffer, row);
    profile.imageMs += performance.now() - imageStartedAt;
    if (imageEnd >= 0) {
      profile.processed++;
      processedCount++;
      row = imageEnd + 1;
      continue;
    }

    // Get full text (including wrapped continuations)
    const { text, endIndex } = getRowText(row);
    const logicalStartedAt = performance.now();
    decorateLogicalRow(row, text, endIndex);
    profile.logicalMs += performance.now() - logicalStartedAt;
    profile.processed++;
    processedCount++;
    row = endIndex + 1;
  }

  // Sweep: dispose stale decorations on in-viewport rows at/below cursor
  // (the range the main loop skips). Dispose-only — no new decorations.
  const sweepStartedAt = performance.now();
  for (let sRow = Math.max(viewportStart, cursorRow); sRow < viewportEnd; sRow++) {
    if (!decorations.has(sRow)) continue;
    if (rendererWrappedHeads.has(sRow)) continue;

    const { text: currentText } = getRowText(sRow);
    const storedText = processedRows.get(sRow);
    if (currentText === storedText) continue;

    debug(`Stale sweep: row ${sRow} content changed, disposing`);
    clearStoredRow(sRow, buffer);
  }
  profile.sweepMs = performance.now() - sweepStartedAt;

  if (processedCount > 0) {
    debug(`Processed ${processedCount} new rows`);
  }
  return profile;
}

function processVisibleRows() {
  const startedAt = performance.now();
  let profile = null;
  try {
    profile = processVisibleRowsNow();
    return profile;
  } finally {
    const elapsedMs = performance.now() - startedAt;
    if (elapsedMs >= 100) {
      let bufferType = 'unknown';
      let bufferLength = -1;
      try {
        bufferType = terminal.buffer.active.type;
        bufferLength = terminal.buffer.active.length;
      } catch {}
      reportRendererDiagnostic('decorations slow-pass=' + Math.round(elapsedMs) +
        'ms buffer=' + bufferType + ' bufferRows=' + bufferLength +
        ' trackedRows=' + processedRows.size + ' decorations=' + decorations.size +
        (profile
          ? ' viewportRows=' + profile.viewportRows +
            ' visited=' + profile.visited + ' processed=' + profile.processed +
            ' wrapped=' + Math.round(profile.wrappedMs) + 'ms/' + profile.wrappedChecks +
            '/' + profile.wrappedHits +
            ' existing=' + Math.round(profile.existingMs) + 'ms' +
            ' image=' + Math.round(profile.imageMs) + 'ms' +
            ' logical=' + Math.round(profile.logicalMs) + 'ms' +
            ' sweep=' + Math.round(profile.sweepMs) + 'ms' +
            ' alternate=' + Math.round(profile.alternateMs) + 'ms'
          : ' profile=unavailable'));
    }
  }
}

// Clear all decorations (used on resize)
function clearAllDecorations() {
  for (const [, entries] of decorations) {
    for (const entry of entries) {
      entry.decoration.dispose();
      entry.marker.dispose();
      releaseDecorationElements(entry.matchKey);
    }
  }
  decorations.clear();
  processedRows.clear();
  contextPathCache.clear();
}

function scheduleDecorationProcessing() {
  if (decorationProcessScheduled) return;
  decorationProcessScheduled = true;
  requestAnimationFrame(() => {
    decorationProcessScheduled = false;
    processVisibleRows();
  });
}

terminal.buffer.onBufferChange((buffer) => {
  clearAllDecorations();
  altBufferDirty = buffer.type === 'alternate';

  if (searchState.isOpen && searchState.scope === 'terminal') {
    if (searchState.query) {
      void runSearch(searchState.query);
    } else {
      clearSearchDecorations();
      updateSearchCount();
    }
  }

  scheduleDecorationProcessing();
});

terminal.onWriteParsed(() => {
  if (terminalWritePendingAt) {
    const elapsedMs = performance.now() - terminalWritePendingAt;
    const chars = terminalWritePendingChars;
    terminalWritePendingAt = 0;
    terminalWritePendingChars = 0;
    if (elapsedMs >= 500) {
      reportRendererDiagnostic('terminal write-parsed=' + Math.round(elapsedMs) +
        'ms chars=' + chars + ' outputFrozen=' + terminalOutputFrozen);
    }
  }
  if (!isAlternateBufferActive()) return;
  altBufferDirty = true;
  scheduleDecorationProcessing();
  scheduleAltScreenSearchRefresh();
});

terminal.onScroll(() => {
  // The live mark only paints the rows on screen, so scrolling is what brings
  // the rest of a long selection into view.
  scheduleLiveTerminalMarkSync();
  scheduleTerminalSelectionCommentHint();
  if (!isAlternateBufferActive()) return;
  altBufferDirty = true;
  scheduleDecorationProcessing();
  scheduleAltScreenSearchRefresh();
});

// Handle resize: clear and reprocess
let searchResizeTimer = null;
window.addEventListener('resize', () => {
  scheduleTerminalSelectionCommentHint();
  clearAllDecorations();
  altBufferDirty = isAlternateBufferActive();
  scheduleDecorationProcessing();
  // Re-run search after resize settles (decorations shift with new column layout)
  if (searchState.isOpen && searchState.scope === 'terminal' && searchState.query) {
    clearSearchDecorations();
    clearTimeout(searchResizeTimer);
    searchResizeTimer = setTimeout(() => {
      void runSearch(searchState.query);
    }, 200);
  }
});

// A viewer band opening, rolling up, or resizing sweeps its bottom edge across
// terminal rows, so every overlay anchored to a row has to re-decide whether its
// row is still on screen (getTerminalRowTop treats a covered row as off-screen).
// Ride the band's height transition frame by frame instead of sampling once at
// the class change: the edge is still animating then, so a single read would
// strand the pill over the opening band and flash it back over the closing one.
const VIEWER_BAND_TRANSITION_MS = 320; // the band's height transition, plus a beat
let viewerBandFollowFrame = null;
let viewerBandFollowUntil = 0;
document.addEventListener('viewer-band-geometry', () => {
  viewerBandFollowUntil = Date.now() + VIEWER_BAND_TRANSITION_MS;
  if (viewerBandFollowFrame) return;
  const step = () => {
    // Direct, not the debounced schedule: the debounce exists to keep the pill
    // from flickering up mid-drag, and re-triggering it every frame would defer
    // the pill until after the transition. Uncovering a live selection re-arms
    // the pill here — covering it disarmed the snapshot, since a pill that can't
    // be seen must not still own the next printable key.
    showTerminalSelectionCommentHint();
    viewerBandFollowFrame = Date.now() < viewerBandFollowUntil ? requestAnimationFrame(step) : null;
  };
  viewerBandFollowFrame = requestAnimationFrame(step);
});

// Start decoration loop
const DECORATION_INTERVAL = 500; // ms
setInterval(processVisibleRows, DECORATION_INTERVAL);

// Run once immediately after a short delay (let terminal initialize)
setTimeout(processVisibleRows, 100);

// Agent-working signal: an open viewer band covers the live terminal tail, so a
// streaming reply is otherwise invisible. Mark body.agent-working while output is
// live (the AI CLI's own spinner keeps PTY output flowing through thinking, so
// this spans the whole turn and quiets at the prompt) AND a viewer is on-screen.
// The md viewer keys its low-profile "being worked on" pulse on the open comments
// awaiting a reply off this class, so it shows only when work is actually happening.
const AGENT_WORKING_WINDOW_MS = 2000;
setInterval(() => {
  const viewerOnScreen = !!document.querySelector('.vb-shell.open');
  const outputLive = Date.now() - lastTerminalOutputAt <= AGENT_WORKING_WINDOW_MS;
  document.body.classList.toggle('agent-working', viewerOnScreen && outputLive);
}, 300);
