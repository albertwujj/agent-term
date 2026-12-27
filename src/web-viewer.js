// Embedded web page viewer — hosts a remote page (or a local review .html)
// inside a <webview>, opened by plain-clicking a URL in terminal output. The
// chrome (band shell, bar, hide/show/close, sizing, hue) is the shared
// viewer-band; this only provides the webview content + nav buttons. There is no
// commenting here — the review overlay lives in the webview preload
// (web-viewer-preload.js), which runs inside the guest page and talks to main.
//
// Navigation is intentionally minimal — back / forward / reload / close, no
// address bar — because the URL arrives from the terminal, not typed.
// Requires webviewTag:true on the host BrowserWindow (set in main.js).
//
// A review has a second view: the page in the middle of three columns, the
// terminal either side (web-column-view.js). It is the reader's view of
// reviews from when it is asked for until the band's page is asked for
// again: the band comes back in it, and the next review opens in it.

const { SHOWN_MS, createViewerBand } = require('./viewer-band');
const { bandViewableKind } = require('./band-viewable');
const { copyImageToClipboard } = require('./image-clipboard');
const { createUnseenTracker } = require('./viewer-updates');
const { isFindShortcut } = require('./search-shortcut');
const { createWebColumnView } = require('./web-column-view');
const { VIEW_NAMES, signViewButton } = require('./full-view');
const { countsOnTerminal, createPaused, createWaiting, unsentCount } = require('./waiting-bar');

function normalizeHttpUrl(raw) {
  if (typeof raw !== 'string') return null;
  try {
    const url = new URL(raw.trim());
    // http(s) for remote pages; file: for local pages (e.g. review HTML).
    if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'file:') return null;
    return url.href;
  } catch {
    return null;
  }
}

function ensureWebStyles() {
  if (document.getElementById('web-viewer-style')) return;
  const style = document.createElement('style');
  style.id = 'web-viewer-style';
  // The webview fills the band's content slot. White backstop so a loading page
  // doesn't flash the band's dark shell.
  style.textContent = `
    .web-viewer-view { width: 100%; height: 100%; border: 0; background: #dadde1; }
    .web-find { position: absolute; top: 8px; right: 16px; z-index: 10; display: none;
      align-items: center; gap: 6px; background: #fff; border: 1px solid #d1d9e0;
      border-radius: 8px; padding: 5px 8px; box-shadow: 0 4px 14px rgba(31,35,40,.18);
      font: 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    .web-find input { border: 0; outline: 0; font: inherit; width: 170px; background: transparent; color: #1f2328; }
    .web-find-count { color: #6e7781; min-width: 46px; text-align: right; font-variant-numeric: tabular-nums; }
    .web-find button { border: 0; background: #f6f8fa; color: #1f2328; border-radius: 5px;
      cursor: pointer; font: inherit; padding: 2px 7px; line-height: 1; }
    .web-find button:hover { background: #eef1f4; }
  `;
  document.head.appendChild(style);
}

// terminalDock: the shell's terminal, to show either side of a review
// (terminal-dock.js). terminalComments: what the view's bar says of that
// terminal and does for it (renderer.js, terminalForViews). waitingChanged():
// what waits in the review is something else now.
// closeSearch: closes the window's search bar, which a view over the window
// has inside it.
function createWebViewer({
  onOpen, onClose, onDeviceAuthBlock, onShortcut, getTerminalGrid, getPreloadUrl, focusTerminal, platform,
  terminalDock, terminalComments, terminalRefs, closeSearch, openDoc, waitingChanged = () => {},
} = {}) {
  let view = null;
  let viewPreloadKind = null;
  let columnBtn = null;
  // The reader's view of reviews: the band's page, or the three columns.
  let reviewLayout = 'column';
  let backBtn = null;
  let fwdBtn = null;
  let imageCopy = null;
  // A review page's key guide (setHint): what its next key does.
  let hintEl = null;
  let imageCopyUrl = '';
  let navReady = false;
  // A close (or a page taking the view) bumps these: a destroy or a
  // navigation still waiting on the page's rest (restPage) is dropped.
  let destroySeq = 0;
  let navSeq = 0;
  let entryUrl = null;       // the url passed to open() — what we route to the browser on a block
  let blockedFired = false;  // fire onDeviceAuthBlock at most once per open()
  // A <webview> is a separate document host CSS can't reach, so its page renders the OS-native
  // scrollbar — the classic wide bar on Windows, while the host's terminal/md panes are styled
  // thin. Inject a matching slim scrollbar into the guest on each load so the viewer is
  // consistent across platforms. Cosmetic only; a neutral translucent thumb reads on light/dark.
  const GUEST_SCROLLBAR_CSS =
    '::-webkit-scrollbar{width:11px;height:11px}' +
    '::-webkit-scrollbar-track{background:transparent}' +
    '::-webkit-scrollbar-thumb{background:rgba(128,128,128,.45);border-radius:7px;border:2px solid transparent;background-clip:content-box}' +
    '::-webkit-scrollbar-thumb:hover{background:rgba(128,128,128,.7);background-clip:content-box}' +
    '::-webkit-scrollbar-corner{background:transparent}';

  // The web/review viewer takes the major share (62vh), leaving the terminal's
  // live tail below. Close GC's the webview after the fade (the persistent
  // partition keeps the login; reopening builds a fresh page).
  const band = createViewerBand({
    name: 'web',
    share: 'major',
    bg: '#16181c',
    minHeight: 280,
    closeTitle: 'Close (free memory)',
    getTerminalGrid,
    focusTerminal,
    // Main reads an open review every 2s, and a re-render runs inside a read.
    settleMs: 2500,
    onAgentContent: landOnAgentContent,
    // In the three columns the terminal is on the screen with the page, and
    // Esc there is the CLI's, or its comment's, or its search's.
    keepsEsc: (event) => terminalsKey(event),
    // What the bar's hint calls a reveal's view and the band's own page:
    // a review has the three columns, another page its full size alone.
    viewNames: () => (isReview() && column.can() ? { first: 'three columns', pages: 'two columns' } : null),
    // Shown again (the chord, a press on the handle, the agent's content):
    // a review in the three columns, where it is worked on. The agent's
    // content leaves the keyboard where the user has it. Shown for the
    // band's page, by hand (the modifier, the size chord), it is the page,
    // the reader's until the band next rolls up (reviewLayout).
    onShow: ({ byAgent = false, keepKeyboard = false, pages = false } = {}) => {
      if (pages) { reviewLayout = 'pages'; return; }
      resumeColumn({ keepKeyboard: byAgent || keepKeyboard });
    },
    // Rolling up hides the page, so its find bar — absolutely positioned over the
    // band — must not stay floating over the collapsed strip. The three
    // columns are left with it, to come back to (onShow).
    onHide: () => { closeFind(); leaveColumn(); reviewLayout = 'column'; },
    onClose: () => {
      // Another viewer may be taking the band, and the terminal with it.
      leaveColumn({ follows: true });
      reviewLayout = 'column';
      unseen.reset();
      closeFind();
      setImageCopyUrl('');
      navSeq += 1;
      // The page goes after the fade, and after what is open in it has
      // rested in the review's store.
      const seq = ++destroySeq;
      Promise.all([restPage(), new Promise((resolve) => setTimeout(resolve, 200))])
        .then(() => { if (seq === destroySeq) destroyView(); });
      if (typeof onClose === 'function') onClose();
    },
  });
  const unseen = createUnseenTracker((on) => band.setUnseen(on));
  let updateReview = null;
  function askUpdateVisibility() {
    if (!view) return;
    try { view.send('rv-check-updates'); } catch {}
  }
  document.addEventListener('viewer-band-geometry', (e) => {
    if (e.detail.name === 'web') askUpdateVisibility();
  });
  document.addEventListener('visibilitychange', askUpdateVisibility);
  window.addEventListener('focus', askUpdateVisibility);

  function refreshNav() {
    if (!view) return;
    try {
      backBtn.disabled = !view.canGoBack();
      fwdBtn.disabled = !view.canGoForward();
    } catch {}
  }

  function safeUrl() {
    try { return view.getURL() || ''; } catch { return ''; }
  }

  function setImageCopyUrl(url) {
    const next = url.startsWith('file:') && bandViewableKind(url) === 'image' ? url : '';
    if (next === imageCopyUrl) return;
    imageCopyUrl = next;
    imageCopy.reset();
    imageCopy.button.hidden = !next;
  }

  // Device-compliance / Conditional Access dead-ends — where the IdP demands a managed,
  // compliant, or registered device — can't be satisfied here: the webview has no Windows
  // device-auth broker (unlike Edge). When an SSO redirect lands on one, hand the ORIGINAL
  // clicked url back so the host can route it to the system browser and tear this down.
  //
  // IdP-agnostic on purpose, but it must PRESERVE the one-time in-viewer login:
  // fire only on (1) an auth/SSO host — so content pages that merely mention these terms
  // aren't scraped — AND (2) a hard device-wall signature, never a plain login form (which the
  // viewer can complete, its cookie persisting). The signal is in the page body, not the URL
  // (Entra: "AADSTS53000" / "Error Code: 53000"; others phrase it). \b guards 6-digit codes.
  const AUTH_HOST_RE = /(^|[.-])(login|signin|sso|auth|adfs|idp|sts|accounts?|oauth|openid)([.-]|$)|microsoftonline|\bokta\b|onelogin|pingidentity|auth0|duosecurity|secureauth/i;
  const DEVICE_BLOCK_RE = /(?:AADSTS|error\s*code[:\s]\s*)5300[01]\b|conditional access|compliant device|managed device|registered device|device (?:is ?n.t|is not|must be|needs to be)[^.]{0,24}(?:registered|compliant|managed|enrolled|trusted)|enroll[a-z]*[^.]{0,16}device|beyondcorp|untrusted device/i;
  function checkDeviceAuthBlock() {
    if (blockedFired || !view || typeof onDeviceAuthBlock !== 'function') return;
    let host = '';
    try { host = new URL(safeUrl()).host; } catch { return; }
    if (!AUTH_HOST_RE.test(host)) return;
    view.executeJavaScript('(document.body && document.body.innerText || "").slice(0, 40000)').then((text) => {
      if (blockedFired || typeof text !== 'string' || !DEVICE_BLOCK_RE.test(text)) return;
      blockedFired = true;
      onDeviceAuthBlock(entryUrl);
    }).catch(() => {});
  }

  // Self-review pages get their comment overlay from the webview preload, which
  // reads/writes the store itself. The host only nudges it to re-read (e.g. after
  // the agent wrote replies to disk). No-op until the guest's preload is live.
  function pingReviewRefresh() {
    if (!view) return;
    try { view.send('rv-refresh'); } catch {}
  }

  // Mirror the host's agent-working state (the body class the renderer drives
  // off PTY activity) into the guest, where the overlay pulses its awaiting
  // rows — the guest can't see the host DOM. Sent on change and on each load
  // (a fresh guest starts without the class).
  let lastWorkingSent = null;
  function pushWorkingState(force) {
    if (!view) return;
    const on = document.body.classList.contains('agent-working');
    if (!force && on === lastWorkingSent) return;
    lastWorkingSent = on;
    try { view.send('rv-working', on); } catch {}
  }
  const workingObserver = new MutationObserver(() => pushWorkingState(false));
  workingObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });

  // What the window knows of its terminal, for a thread's row that leads
  // there (renderer.js, terminalPassages): the page cannot see the terminal,
  // and says by this whether the passage is still to come. Sent when it
  // changes and on each load.
  function pushTerminalPassages() {
    if (!view || !terminalRefs || typeof terminalRefs.passages !== 'function') return;
    try { view.send('rv-passages', terminalRefs.passages()); } catch {}
  }

  function ensureNavButtons() {
    if (navReady) return;
    backBtn = band.makeBtn('◀', 'Back', () => { try { view && view.goBack(); } catch {} });
    fwdBtn = band.makeBtn('▶', 'Forward', () => { try { view && view.goForward(); } catch {} });
    // Hard reload: the user reaches for ⟳ when the page looks wrong, and the wrongness can
    // live in the partition's disk cache (e.g. an index page cached under its original
    // application/xhtml+xml content-type — see normalizeViewerContentType in main.js). A
    // cache-bypassing refetch replaces the poisoned entry while cookies (the login) survive.
    const reloadBtn = band.makeBtn('⟳', 'Reload', () => { try { view && view.reloadIgnoringCache(); } catch {} });
    const urlCopy = band.makeCopyBtn('', 'Copy URL', () => {
      const url = safeUrl();
      return url ? navigator.clipboard.writeText(url) : false;
    });
    band.barLeft.append(backBtn, fwdBtn, reloadBtn, urlCopy.button);
    band.bar.addEventListener('contextmenu', (e) => { e.preventDefault(); urlCopy.copy(); });

    imageCopy = band.makeCopyBtn('image', 'Copy image', () => {
      const image = new Image();
      image.src = imageCopyUrl;
      return copyImageToClipboard(image);
    });
    imageCopy.button.hidden = true;
    hintEl = document.createElement('span');
    hintEl.className = 'md-bar-hint';
    // What waits in a review to be sent, as in the three columns' bar.
    const barButton = (className, title, onClick) => {
      const btn = band.makeBtn('', title, onClick);
      btn.classList.add(...className.split(' '));
      return btn;
    };
    pausedInBand = createPaused({ button: barButton, onResume: resumeTerminal });
    waitingInBand = createWaiting({
      button: barButton,
      classes: { group: 'vb-waiting' },
      onNext: () => stepWaiting(),
      onSend: (options) => { sendFromBar(options); },
      onDiscard: () => discardWaiting(),
      discards: () => discardCount(),
    });
    countInBand();
    band.barRight.append(hintEl, pausedInBand.el, waitingInBand.el, imageCopy.button);
    // A review's other view (web-column-view.js); shown for a review only.
    columnBtn = signViewButton(band.makeBtn('',
      `${VIEW_NAMES.column}: the review in one column, with the terminal on both sides (or double-click beside a block)`,
      () => { enterColumn(); }), 'column');
    columnBtn.classList.add('web-three-columns');
    columnBtn.hidden = true;
    band.barRight.appendChild(columnBtn);
    navReady = true;
  }

  // ---- the three columns (web-column-view.js) ----
  const column = createWebColumnView({
    host: () => band.content,
    view: () => view,
    terminal: terminalDock || null,
    terminalState: () => (terminalComments && typeof terminalComments.state === 'function' ? terminalComments.state() : null),
    onPages: () => showPages(),
    // A press on the view's bar off its buttons (full-view.js,
    // bindViewBar). A click is out to the terminal alone: the band rolls
    // up, with the columns to come back to (onHide, onShow). With the
    // modifier it is the split: the band's page over the terminal.
    onBar: (event) => {
      band.stepped();
      if (event && (event.metaKey || event.ctrlKey)) showPages({ split: true });
      else band.hide();
    },
    // The page opens its outline over itself (tools/review.py, setNav), and
    // has the keyboard for it.
    onOutline: () => {
      try {
        if (view) view.executeJavaScript("typeof setNav === 'function' && (setNav(document.body.classList.contains('nav-over') ? 'hidden' : 'shown'), true)").catch(() => {});
      } catch {}
      focusPage();
    },
    onNext: () => stepWaiting(),
    onSend: (options) => { sendFromBar(options); },
    onDiscard: () => discardWaiting(),
    discards: () => discardCount(),
    onResume: () => resumeTerminal(),
  });
  const isReview = () => !!view && viewPreloadKind === 'review';

  // What the review's next key does, as its page says ('rv-hint'): in the
  // band's bar, where a document's key guide is (markdown-viewer.js,
  // showHint), and in the three columns' bar while they are up. A page
  // navigated away from takes its guide with it.
  function setHint(text) {
    const hint = typeof text === 'string' ? text : '';
    if (hintEl) {
      hintEl.textContent = hint;
      hintEl.classList.toggle('on', !!hint);
    }
    column.setHint(hint);
  }

  // A key typed in the terminal beside the page is the terminal's, and so is
  // one typed in the composer of a comment on it or in the window's search
  // bar, which beside the page is the terminal's (markdown-viewer.js skips
  // the same, beside a document): its Esc closes what it is in, or is the
  // CLI's, and is not the viewer's.
  function terminalsKey(event) {
    const target = event && event.target;
    if (terminalDock && terminalDock.owns(target)) return true;
    return !!(target && target.closest && target.closest('.terminal-comment-bubble, #search-bar'));
  }

  // What waits in the review, as its page says ('rv-pending'): the threads no
  // Send has taken, by kind, and how many of
  // those can be taken back. The bar counts them, in the three columns with the
  // comments waiting on the terminal beside the page, as a document's does.
  const PAGE_COUNTS = ['confirmed', 'comments', 'edits', 'replies', 'can', 'writing'];
  const pageCounts = (said) => Object.fromEntries(PAGE_COUNTS.map((kind) => [kind, Math.max(0, Math.floor(Number(said && said[kind]) || 0))]));
  let pendingInPage = pageCounts(null);
  let pendingOf = ''; // the page that said so
  let waitingInBand = null;
  let pausedInBand = null;
  function resumeTerminal() { if (terminalComments && typeof terminalComments.resume === 'function') terminalComments.resume(); }
  const pageOf = (url) => String(url || '').replace(/[?#].*$/, '');
  function setPendingInPage(said) {
    pendingInPage = pageCounts(said);
    pendingOf = said ? pageOf(safeUrl()) : '';
    column.setPending(pendingInPage);
    countInBand();
    if (said) tellBeside();
    waitingChanged();
  }
  const terminalState = () => (terminalComments && terminalComments.state()) || {};
  function countInBand() {
    if (pausedInBand) pausedInBand.set(terminalState());
    if (waitingInBand) waitingInBand.set({ ...pendingInPage, ...countsOnTerminal(terminalState()) }, { can: pendingInPage.can + terminalWaiting() });
  }
  const countsWaiting = () => isReview() && band.isOpen();
  // As the window has it for the bars of other places (renderer.js). What the
  // agent had in an earlier session, and could be sent again, waits only with
  // something it has not had: by itself it would be counted there for good.
  function waitingHere() {
    const { can, writing } = pendingInPage;
    if (!isReview() || !(can + writing)) return { count: 0, can: 0, name: '' };
    return { count: unsentCount(pendingInPage) + writing, can: can + writing, name: 'the review' };
  }
  // The page's Send buttons count the comments waiting on the terminal, which
  // go with them.
  let toldBeside = 0;
  function tellBeside() {
    const n = countsWaiting() ? terminalWaiting() : 0;
    if (n === toldBeside) return;
    toldBeside = n;
    try { view.send('rv-beside', n); } catch {}
  }
  function discardCount() {
    return pendingInPage.can + pendingInPage.writing + terminalWaiting();
  }
  function discardWaiting({ alone = false } = {}) {
    try { view.send('rv-discard-all'); } catch {}
    if (!alone && terminalComments) terminalComments.discard();
  }
  const terminalWaiting = () => terminalState().comments || 0;
  // The count's press: through what waits in the page, in its order, and
  // then through the comments waiting on the terminal, round and round
  // (markdown-viewer.js, stepWaiting). The page shows its next one and says
  // how many come after it ('rv-stepped').
  let terminalLeft = 0;
  function stepTerminal() {
    if (!(terminalLeft > 0)) terminalLeft = terminalWaiting();
    terminalLeft -= 1;
    const uncovering = !column.isOn() && band.isFull();
    if (uncovering) band.pagesSplit();
    terminalComments.next({ uncovering });
  }
  function nextWaiting() {
    band.show();
    setTimeout(stepWaiting, SHOWN_MS);
  }
  function stepWaiting() {
    const canStep = terminalWaiting() > 0 && typeof terminalComments.next === 'function';
    if (canStep && terminalLeft > 0) { stepTerminal(); return; }
    const inPage = unsentCount(pendingInPage);
    if (!inPage || !view) { if (canStep) stepTerminal(); return; }
    try { view.send('rv-step-waiting'); } catch {}
  }
  function steppedInPage(left) {
    const canStep = terminalWaiting() > 0 && typeof terminalComments.next === 'function';
    if (!canStep) return;
    if (left < 0) stepTerminal();
    else if (left === 0) terminalLeft = terminalWaiting();
  }
  // A Send takes everything a Send can, wherever it is pressed, as with a
  // document: the page's unsent threads and the comments waiting on the
  // terminal, in one message. The page sends; every Send of its asks for the
  // terminal's part first ('rv-want-lead'), puts it before the review's
  // pointer (main, rv-send-to-agent), and says how it went: 'rv-sent' or
  // 'rv-to-prompt' takes the comments off the terminal, 'rv-send-failed'
  // leaves them waiting.
  let leadSent = null;
  let sendWaits = []; // { acked, done(outcome) }: Sends asked of the page (sendWaiting)
  function giveLead(token) {
    let taken = null;
    if (isReview() && terminalComments) {
      try { taken = terminalComments.take(); } catch { taken = null; }
    }
    leadSent = taken && taken.lead ? taken : null;
    const { lead = '', said = '', inPanel = false, ofPanel = false } = taken || {};
    try { view.send('rv-lead', { token, lead, said, inPanel, ofPanel }); } catch { leadSent = null; }
  }
  function pageSent(detail, outcome) {
    const taken = leadSent;
    leadSent = null;
    if (outcome === 'sent' && detail && detail.lead && taken && typeof taken.done === 'function') taken.done();
    const waits = sendWaits;
    sendWaits = [];
    for (const wait of waits) wait.done(outcome);
  }
  // The page's Send all, from outside it (the bar, the terminal's composer
  // beside the page): 'sent', 'failed', or 'nothing' when the page had
  // nothing to send, which is also the answer of a page that does not say
  // at once that it sends (one loading again, say). The page is asked each
  // time, since words may be in its composer that no count has.
  const SEND_ACK_MS = 1500;
  const SEND_WAIT_MS = 120000; // a dialog may ask first (a runbook not found)
  function sendWaiting({ toPrompt = false } = {}) {
    if (!isReview()) return Promise.resolve('nothing');
    return new Promise((resolve) => {
      let settled = false;
      const wait = { acked: false, done: null };
      const ackTimer = setTimeout(() => { if (!wait.acked) wait.done('nothing'); }, SEND_ACK_MS);
      const endTimer = setTimeout(() => wait.done('failed'), SEND_WAIT_MS);
      wait.done = (outcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(ackTimer);
        clearTimeout(endTimer);
        sendWaits = sendWaits.filter((w) => w !== wait);
        resolve(outcome);
      };
      sendWaits.push(wait);
      try { view.send('rv-send-all', { toPrompt }); } catch { wait.done('nothing'); }
    });
  }
  function sendFromBar({ toPrompt = false } = {}) {
    return sendWaiting({ toPrompt }).then((outcome) => {
      if (outcome === 'nothing' && terminalWaiting() > 0 && typeof terminalComments.send === 'function') return terminalComments.send({ toPrompt });
    });
  }
  function syncColumnButton() {
    if (columnBtn) columnBtn.hidden = !(isReview() && column.can());
  }
  function focusPage() {
    try { if (view && band.isOpen()) view.focus(); } catch {}
  }
  // The page is about to be given another width, and lays itself out again
  // for it: what the reader has at the top of it is put back there. Asked of
  // the page before the change; it does the rest at its own resize.
  const KEEP_PLACE = `(() => {
    if (!(scrollY > 0)) return false;
    let kept = null;
    for (const el of document.querySelectorAll('main :is(h1,h2,h3,h4,p,li,pre,td.code)')) {
      const r = el.getBoundingClientRect();
      if (r.height > 0 && r.bottom > 8) { kept = { el, top: r.top }; break; }
    }
    if (!kept) return false;
    const put = () => {
      // A place given meanwhile (a thread shown, a block double-clicked
      // beside: web-viewer-preload.js) is the place now.
      if (Date.now() - Number(document.documentElement.dataset.rvPlaceGiven || 0) < 2000) return;
      let el = kept.el;
      // An unchanged line is written once in a diff of one column.
      if (!el.getBoundingClientRect().height && el.parentElement) {
        el = el.parentElement.querySelector('td.code[data-side="new"]') || el;
      }
      const r = el.getBoundingClientRect();
      if (r.height > 0) scrollBy(0, r.top - kept.top);
    };
    const onResize = () => requestAnimationFrame(put);
    addEventListener('resize', onResize);
    setTimeout(() => removeEventListener('resize', onResize), 1500);
    return true;
  })()`;
  function keepPlace() {
    let asked = null;
    try { asked = view ? view.executeJavaScript(KEEP_PLACE) : null; } catch {}
    const waited = new Promise((resolve) => setTimeout(resolve, 250));
    return Promise.race([Promise.resolve(asked).catch(() => false), waited]);
  }
  let entering = null;
  // keepKeyboard: the columns came up for the agent's content, and the
  // keyboard is where the user left it.
  function enterColumn({ keepKeyboard = false } = {}) {
    if (column.isOn() || entering) return true;
    if (!band.isOpen() || !isReview() || !column.can()) return false;
    reviewLayout = 'column';
    closeFind();
    const target = view;
    entering = keepPlace().then(() => {
      entering = null;
      if (view !== target || !band.isOpen() || reviewLayout !== 'column') return false;
      if (!column.enter()) return false;
      column.setTitle(band.titleEl ? band.titleEl.textContent : '');
      // The bar counts what waits in the page: asked again, in case the
      // page has not said since it was drawn.
      try { view.send('rv-report-pending'); } catch {}
      if (!keepKeyboard) focusPage();
      return true;
    });
    return true;
  }
  // A double click on the page's ground beside a block ('rv-column-at'):
  // the three columns with the block in their middle, as beside a
  // document's text (markdown-viewer.js, blockBeside); in them it comes to
  // the middle. The page holds the block and puts it there when told.
  function columnAt() {
    if (column.isOn()) {
      try { view.send('rv-centre', { smooth: true }); } catch {}
      return;
    }
    if (!enterColumn() || !entering) return;
    const target = view;
    entering.then((on) => {
      if (!on || view !== target || !column.isOn()) return;
      try { view.send('rv-centre', { smooth: false }); } catch {}
    });
  }
  function resumeColumn(options) {
    if (reviewLayout !== 'column') return false;
    return enterColumn(options);
  }
  // The band's page from the three columns: at full (their button to it),
  // or at the split, over the terminal (split: the modifier on their bar,
  // the size chord). It is the reader's view of the review from here on,
  // until the band next rolls up or the columns are asked for again. The
  // page is asked to keep its place before it is given the band's width.
  function showPages({ split = false } = {}) {
    if (!column.isOn()) return false;
    reviewLayout = 'pages';
    keepPlace().then(() => {
      if (reviewLayout !== 'pages') return;
      leaveColumn({ kept: true });
      if (split) band.pagesSplit();
      else band.pagesFull();
      focusPage();
    });
    return true;
  }
  // kept: the page has been asked to keep its place (keepPlace). Where the
  // view is left at once (the band rolls up or closes) it is asked on the
  // way, which is in time more often than not.
  function leaveColumn({ follows = false, kept = false } = {}) {
    if (!column.isOn()) return false;
    // The window's search of the terminal is inside the view.
    try { if (typeof closeSearch === 'function') closeSearch(); } catch {}
    closeFind();
    if (!kept) { try { if (view) view.executeJavaScript(KEEP_PLACE).catch(() => {}); } catch {} }
    return column.leave({ follows });
  }
  function setTitle(text) {
    band.setTitle(text);
    column.setTitle(text);
  }

  function ensureView(preloadKind) {
    // Preloads are fixed at guest creation. Crossing between an ordinary page
    // and an AgentTerm review therefore gets a fresh WebContents instead of
    // leaving privileged review code resident across the navigation.
    if (view && viewPreloadKind !== preloadKind) destroyView();
    if (view) return;
    band.mount();
    ensureWebStyles();
    ensureNavButtons();
    view = document.createElement('webview');
    viewPreloadKind = preloadKind;
    view.className = 'web-viewer-view';
    const preloadUrl = typeof getPreloadUrl === 'function'
      ? getPreloadUrl(preloadKind)
      : null;
    if (preloadUrl) view.setAttribute('preload', preloadUrl);
    // Persistent partition → clear an SSO wall once; cookies survive teardown.
    // Every window is its own Electron process on the one shared userData
    // profile, and the cookie store (SQLite) is read and written live by all of
    // them, so a login in one window holds in the others. Chromium's LevelDB
    // stores lock to the first process that opens them instead, so every later
    // window logs `service_worker_storage.cc ... Failed to delete the database:
    // Database IO error` at startup, once for the default session and once for
    // this partition. That is harmless: AgentTerm uses none of those stores,
    // and a site in the viewer only loses its service worker. A per-window
    // storage path would silence it and cost the shared login.
    view.setAttribute('partition', 'persist:webviewer');
    // Keep allowpopups: it's what routes a target=_blank / window.open through
    // main's window-open handler, which denies the window and sends the URL to the
    // system browser. Without it Chromium blocks the popup before that handler
    // runs, and the click dies silently.
    view.setAttribute('allowpopups', '');

    view.addEventListener('did-navigate', (e) => {
      setHint('');
      toldBeside = 0; // another page, or this one again
      if (pendingOf && pageOf(e.url) !== pendingOf) setPendingInPage(null);
      setTitle(e.url);
      setImageCopyUrl(e.url);
      refreshNav();
    });
    view.addEventListener('did-navigate-in-page', (e) => {
      if (e.isMainFrame) setImageCopyUrl(e.url);
      refreshNav();
    });
    view.addEventListener('page-title-updated', (e) => {
      setTitle(e.title ? `${e.title} — ${safeUrl()}` : safeUrl());
    });
    view.addEventListener('dom-ready', () => {
      refreshNav();
      try { view.insertCSS(GUEST_SCROLLBAR_CSS).catch(() => {}); } catch {}
      pushWorkingState(true);
      pushTerminalPassages();
      column.pageLoaded();
      sendShownThread();
      sendReturnPlace();
    });
    // In-page find results → update the count.
    view.addEventListener('found-in-page', (e) => {
      if (!findCount) return;
      const r = (e && e.result) || {};
      findCount.textContent = r.matches ? `${r.activeMatchOrdinal}/${r.matches}` : 'No results';
    });
    // Cmd/Ctrl+F inside the guest page is forwarded here (the guest is focused, so
    // the host's xterm key handler never sees it) → open the find bar. Only while
    // the page is on screen — never over a collapsed strip.
    view.addEventListener('ipc-message', (e) => {
      if (e.channel === 'viewer-diagnostic' && window.pty &&
          typeof window.pty.reportDiagnostic === 'function') {
        const message = e.args && e.args[0];
        if (typeof message === 'string') window.pty.reportDiagnostic('webview ' + message);
      }
      if (e.channel === 'rv-find' && band.isOpen()) openFind();
      if (e.channel === 'rv-rested') pageRested(e.args && e.args[0]);
      if (e.channel === 'rv-column-at' && band.isOpen() && isReview()) columnAt();
      if (e.channel === 'rv-hint') setHint(isReview() ? e.args && e.args[0] : '');
      // A thread's row asks for its reference in the terminal; the page is
      // told whether it was there, and says so when it is not. From the
      // band's page the three columns open on the thread for it.
      if (e.channel === 'rv-reveal-ref') {
        const number = e.args && e.args[0];
        const threadId = e.args && e.args[1];
        const toColumns = () => !column.isOn() && !!threadId && showThread(threadId) && (column.isOn() || !!entering);
        let found = false;
        try { found = !!(terminalRefs && typeof terminalRefs.reveal === 'function' && terminalRefs.reveal(number, { toColumns })); } catch {}
        try { view.send('rv-reveal-result', { number, found }); } catch {}
      }
      if (e.channel === 'rv-thread-shown' && shownThread === (e.args && e.args[0])) shownThread = null;
      // A card's document, its name and lines one link (web-viewer-
      // preload.js, bindDocLinks): the renderer opens it.
      if (e.channel === 'rv-open-doc' && isReview() && typeof openDoc === 'function') {
        const request = (e.args && e.args[0]) || {};
        const url = entryUrl;
        Promise.resolve(openDoc(request)).then((opened) => {
          if (opened && request.card) returnPlace = { url, card: request.card, at: request.at };
        }).catch(() => {});
      }
      // Esc in the page with nothing of the page's open (the review overlay's
      // bindEscape): the find bar closes first, then the view goes as on a
      // document: the three columns for the terminal alone, the band's page
      // rolled up. Both come back as they were.
      if (e.channel === 'rv-escape' && band.isOpen()) {
        if (findBar && findBar.style.display !== 'none') closeFind();
        else band.hide();
      }
      if (e.channel === 'viewer-shortcut' && typeof onShortcut === 'function') {
        const action = e.args && e.args[0];
        if (action === 'selector' || action === 'toggle' || action === 'size') onShortcut(action);
      }
      // A review Send (every one is a Send all) hands the turn to the agent
      // and leaves the band where it is: the user may be reading on
      // (viewer-band.js). To prompt rolls the band up through main's
      // 'to-prompt'.
      if (e.channel === 'rv-sent') band.userSent();
      // A Send in the page, and how it went (giveLead, pageSent).
      if (e.channel === 'rv-want-lead') giveLead(e.args && e.args[0]);
      if (e.channel === 'rv-sent' || e.channel === 'rv-to-prompt') pageSent(e.args && e.args[0], 'sent');
      if (e.channel === 'rv-send-started') for (const wait of sendWaits) wait.acked = true;
      if (e.channel === 'rv-send-failed') pageSent(null, e.args && e.args[0] && e.args[0].nothing ? 'nothing' : 'failed');
      if (e.channel === 'rv-pending') setPendingInPage(e.args && e.args[0]);
      // The reader in the page: what the terminal's sides show goes faint.
      // The reader has the page (a press, a wheel or a key in it): the card
      // given back is theirs to leave.
      if (e.channel === 'rv-return-left') returnPlace = null;
      if (e.channel === 'rv-press') pagePressed = true;
      if (e.channel === 'rv-input' && terminalRefs && typeof terminalRefs.pageInput === 'function') {
        try { terminalRefs.pageInput(); } catch {}
      }
      if (e.channel === 'rv-stepped') steppedInPage(Number(e.args && e.args[0]));
      // Writing in the page (a comment, a reply, the commit message): the
      // agent's content waits until the user stops (viewer-band.js).
      if (e.channel === 'rv-writing') band.setWriting(e.args && e.args[0]);
      if (e.channel === 'rv-updates' && (band.isOpen() || band.isHidden())) {
        const report = e.args && e.args[0];
        if (!report || typeof report.review !== 'string' || !Array.isArray(report.items)) return;
        if (updateReview !== report.review) { unseen.reset(); updateReview = report.review; }
        const canSee = band.isOpen() && document.visibilityState !== 'hidden';
        const changed = unseen.update(report.scope, report.items, canSee,
          { deletions: report.scope === 'content' });
        if (changed) band.flash();
      }
    });
    // Each finished load on a Microsoft login host is checked for a device-compliance block.
    view.addEventListener('did-finish-load', checkDeviceAuthBlock);

    band.content.appendChild(view);
  }

  // --- in-page find (Cmd+F) — the web viewer's own find, since the terminal/md
  // search scopes don't cover the webview and the guest swallows the keystroke. ---
  let findBar = null, findInput = null, findCount = null, findQuery = '';
  function ensureFindBar() {
    if (findBar || !band.content) return;
    findBar = document.createElement('div');
    findBar.className = 'web-find';
    findInput = document.createElement('input');
    findInput.type = 'text';
    findInput.placeholder = 'Find in page';
    findInput.spellcheck = false;
    findCount = document.createElement('span');
    findCount.className = 'web-find-count';
    const mk = (label, title, fn) => {
      const b = document.createElement('button');
      b.textContent = label; b.title = title;
      b.addEventListener('mousedown', (ev) => ev.preventDefault()); // keep input focus
      b.addEventListener('click', fn);
      return b;
    };
    findBar.append(findInput, findCount,
      mk('‹', 'Previous (Shift+Enter)', () => step(false)),
      mk('›', 'Next (Enter)', () => step(true)),
      mk('✕', 'Close', closeFind));
    findInput.addEventListener('input', () => doFind(findInput.value));
    findInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); step(!e.shiftKey); }
      else if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
      else if ((e.metaKey || e.ctrlKey) && (e.key === 'f' || e.key === 'F')) { e.preventDefault(); findInput.select(); }
    });
    // In the content, which is what a view over the window is made of.
    band.content.appendChild(findBar);
  }
  function openFind() {
    ensureFindBar();
    if (!findBar) return;
    findBar.style.display = 'flex';
    findInput.focus(); findInput.select();
    if (findInput.value) doFind(findInput.value);
  }
  // keepKeyboard: closed from the terminal beside the page, which keeps it.
  function closeFind({ keepKeyboard = false } = {}) {
    if (!findBar || findBar.style.display === 'none') return;
    findBar.style.display = 'none';
    findQuery = '';
    if (findCount) findCount.textContent = '';
    try { if (view) view.stopFindInPage('clearSelection'); } catch {}
    // Hand focus back to the page only while it's on screen — closing the bar as
    // the band rolls up (or closes) must not focus the hidden guest.
    if (keepKeyboard) return;
    try { if (view && band.isOpen()) view.focus(); } catch {}
  }
  function doFind(q) {
    findQuery = q;
    if (!q) { try { if (view) view.stopFindInPage('clearSelection'); } catch {} if (findCount) findCount.textContent = ''; return; }
    try { if (view) view.findInPage(q); } catch {}
  }
  function step(forward) {
    if (!findQuery || !view) return;
    try { view.findInPage(findQuery, { findNext: true, forward: forward }); } catch {}
  }
  // Esc closes the find bar first, beating the band's Esc-to-hide: a window-capture
  // listener fires before the band's document-capture one.
  window.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || !findBar || findBar.style.display === 'none') return;
    // From the terminal too, as an open search beside a document closes
    // first; not from what the terminal has open over it, which Esc closes.
    if (e.target && e.target.closest && e.target.closest('.terminal-comment-bubble, #search-bar')) return;
    e.preventDefault();
    if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
    closeFind({ keepKeyboard: !!(terminalDock && terminalDock.owns(e.target)) });
  }, true);
  // Cmd/Ctrl+F while the viewer is open opens find here too — mirroring the md
  // viewer, so it works when a host element (the terminal) is focused, not only
  // when the webview is (that case is the guest preload forwarding 'rv-find').
  // Capture + stopImmediate so it beats the terminal's xterm key handler.
  document.addEventListener('keydown', function (e) {
    if (!band.isOpen() || !isFindShortcut(e, platform)) return;
    // Beside the page in the three columns, asked for from the terminal (or
    // its search bar), the search is the terminal's, as beside a document.
    if (column.isOn() && terminalsKey(e) && !(e.target && e.target.closest && e.target.closest('.terminal-comment-bubble'))) return;
    e.preventDefault();
    if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
    openFind();
  }, true);

  function destroyView() {
    if (heldReloadTimer) { clearTimeout(heldReloadTimer); heldReloadTimer = null; }
    if (!view) return;
    try { view.remove(); } catch {}
    view = null;
    viewPreloadKind = null;
    setPendingInPage(null);
  }

  // `review: true` marks a rendered review package (the renderer knows at the
  // review:// seam), which loads with the review preload.
  function open(rawUrl, { review = false } = {}) {
    const target = normalizeHttpUrl(rawUrl);
    if (!target) return false;
    if (!review || (entryUrl && entryUrl !== target)) {
      unseen.reset();
      updateReview = null;
      // Another page: what waited in the last one is not this one's.
      setPendingInPage(null);
      terminalLeft = 0;
    }
    entryUrl = target;
    blockedFired = false;
    destroySeq += 1;
    // A reload held for a composer on the previous page must not fire on this one.
    if (heldReloadTimer) { clearTimeout(heldReloadTimer); heldReloadTimer = null; }
    // The three columns are a review's.
    if (!review) leaveColumn();
    // A review's page up now goes once what is open in it has rested
    // (restPage): this page, or the same one again, which reloads it. A
    // closed band's page rested as it closed.
    const seq = ++navSeq;
    const navigate = () => {
      if (seq !== navSeq) return;
      ensureView(review ? 'review' : 'remote');
      syncColumnButton();
      setImageCopyUrl(safeUrl() === target ? target : '');
      band.open();
      setTitle(target);
      // Opening takes the keyboard from nobody, as on the band's page: a
      // review may open by itself, for the agent's link, while the user types.
      if (review) resumeColumn({ keepKeyboard: true });
      // Each clicked URL is a normal navigation, so back returns to the previous
      // page. Navigate via src (reliable pre-dom-ready).
      view.setAttribute('src', target);
      if (typeof onOpen === 'function') onOpen(target);
    };
    if (isReview() && (band.isOpen() || band.isHidden())) restPage().then(navigate);
    else navigate();
    return true;
  }

  // What is typed in a review's page lives in the page until a click away
  // rests it in the review's store (web-viewer-preload.js). Before the page
  // goes, closed or replaced, it is asked to rest it the same way, so it is
  // there when the review opens again. The page says when the store has it
  // ('rv-rested'); one that does not answer is let go after REST_WAIT_MS. A
  // page still loading has nothing open in it.
  const REST_WAIT_MS = 1000;
  let restSeq = 0;
  const restWaits = new Map();
  function restPage() {
    if (!isReview()) return Promise.resolve();
    let loading = true;
    try { loading = view.isLoading(); } catch {}
    if (loading) return Promise.resolve();
    const token = ++restSeq;
    const page = view;
    return new Promise((resolve) => {
      const done = () => { if (restWaits.delete(token)) resolve(); };
      restWaits.set(token, done);
      setTimeout(done, REST_WAIT_MS);
      try { page.send('rv-rest', token); } catch { done(); }
    });
  }
  function pageRested(token) {
    const done = restWaits.get(token);
    if (done) done();
  }

  // Reload the current page (review auto-refresh after the agent edits the
  // package); the comment-overlay preload re-runs and re-reads the store. Pulse
  // the band so the auto-reload is noticed — same flash the md viewer uses.
  //
  // A full reload wipes the guest page, INCLUDING a comment draft mid-typing.
  // So first ask the guest whether a composer is open, and if so hold the
  // reload, retrying until the draft is sent/committed/cancelled — the same
  // policy as the md viewer (pendingRefreshResult waits out an open card) and
  // the terminal (output freezes while commenting). Every composer exit is a
  // user action (click-away commits the draft), so nothing is ever dropped.
  // The band's manual ⟳ stays immediate (and cache-bypassing): explicit user action.
  // On any check failure, fall through to reloading — never hold forever.
  const GUEST_COMPOSING_CHECK =
    "!!document.querySelector('.rv-quote-compose, .rv-compose-row, .rv-replybox, .rv-edit-compose')";
  let heldReloadTimer = null;
  function reload() {
    if (heldReloadTimer) { clearTimeout(heldReloadTimer); heldReloadTimer = null; }
    if (!view) return;
    let composing = null;
    try { composing = view.executeJavaScript(GUEST_COMPOSING_CHECK); } catch {}
    Promise.resolve(composing).catch(() => false).then((busy) => {
      if (busy && view) { heldReloadTimer = setTimeout(reload, 1500); return; }
      try { band.flash(); if (view) view.reload(); } catch {}
    });
  }
  // Nudge the guest overlay to re-read the comment store IN PLACE (agent reply arrived) — the
  // pulse path, no reload. Only meaningful on a review page; a no-op otherwise. While rolled
  // up the guest's thread pulse plays off-screen, so flash the handle — the band-level cue.
  function pingRefresh() {
    if (band.isHidden()) band.flash();
    pingReviewRefresh();
  }
  // The agent changed the review (its package, a reply): the band comes up
  // full once the agent is through, which is when no thread the user sent
  // still waits on it (viewer-band.js agentWrote). Main reads `waiting` off
  // the review's thread store with each change.
  function agentWrote({ waiting = false, final = false } = {}) { band.agentWrote({ waiting, final }); }
  // Out of a roll-up the user was in the terminal, so the page also scrolls
  // to the first thing that pulses, once the page has drawn it: after a
  // reload still in flight, or at once, since a reply re-renders in place. A
  // band already up is being read and stays where it is.
  const LAND_TRIES = 24;
  const LAND_EVERY_MS = 250;
  // Out of a roll-up a review comes up in the three columns, so the page
  // is given their width as it lands: what pulses is brought to the middle
  // again at each size it passes through, until the reader's own press or
  // wheel, and the place kept across the change of width (KEEP_PLACE) gives
  // way to it.
  const LAND_ON_PULSE = `(() => {
    if (!document.querySelector('.rv-pulse')) return false;
    const put = () => { const el = document.querySelector('.rv-pulse'); if (el) el.scrollIntoView({ block: 'center' }); };
    document.documentElement.dataset.rvPlaceGiven = String(Date.now());
    put();
    const onResize = () => requestAnimationFrame(put);
    const stop = () => removeEventListener('resize', onResize);
    addEventListener('resize', onResize);
    setTimeout(stop, 1500);
    addEventListener('pointerdown', stop, { capture: true, once: true });
    addEventListener('wheel', stop, { capture: true, passive: true, once: true });
    return true;
  })()`;
  function landOnAgentContent(moved) {
    if (moved !== 'revealed' || !view) return;
    const target = view;
    const land = (tries) => {
      if (view !== target || !band.isOpen() || tries <= 0) return;
      Promise.resolve(target.executeJavaScript(LAND_ON_PULSE)).catch(() => false)
        .then((done) => { if (!done) setTimeout(() => land(tries - 1), LAND_EVERY_MS); });
    };
    let loading = false;
    try { loading = target.isLoading(); } catch {}
    if (loading) target.addEventListener('did-finish-load', () => land(LAND_TRIES), { once: true });
    else land(LAND_TRIES);
  }

  // A thread's reference was pressed in the terminal (renderer.js,
  // openThreadRef): the band comes up if it was rolled up, and the page shows
  // the thread's card once it has its threads (the page holds the ask until
  // then, and a page still loading is asked again when it is ready). The
  // keyboard stays where it was with keepKeyboard.
  let shownThread = null;
  function sendShownThread() {
    if (!shownThread || !view || viewPreloadKind !== 'review') return;
    try { view.send('rv-show-thread', shownThread); } catch {}
  }
  // A thread shown for the terminal (its reference pressed there, or its
  // row asking for its passage) is shown in the three columns, the terminal
  // beside it, as a document's is (markdown-viewer.js, showThread): from the
  // band's page too, since 2026-12-10. The card, put in the middle as the
  // page takes the columns' width, is the place they keep.
  function showThread(threadId, { keepKeyboard = false } = {}) {
    if (!threadId || !view) return false;
    if (!band.isOpen()) band.show({ keepKeyboard });
    if (isReview() && !column.isOn()) enterColumn({ keepKeyboard });
    shownThread = String(threadId);
    sendShownThread();
    if (!keepKeyboard) focusPage();
    return true;
  }

  // The review gave the window to a card's document (rv-open-doc): opened
  // again, it is handed back that card and where its header was on the
  // screen (web-viewer-preload.js, bindReturnPlace). A review opened again
  // loads twice as a rule, the second time for its refresh, so each load
  // in the first seconds is handed the card, until the reader has the page
  // (rv-return-left).
  const RETURN_PLACE_MS = 10_000;
  let returnPlace = null;
  function sendReturnPlace() {
    if (!returnPlace || !view || viewPreloadKind !== 'review' || returnPlace.url !== entryUrl) return;
    if (!returnPlace.sentAt) returnPlace.sentAt = Date.now();
    else if (Date.now() - returnPlace.sentAt > RETURN_PLACE_MS) { returnPlace = null; return; }
    try { view.send('rv-return-to', { card: returnPlace.card, at: returnPlace.at }); } catch {}
  }

  // A press held in the review's page and let go of outside it (a drag
  // selecting past the column's edge, onto a side of the terminal or the
  // bar) is let go of in this window, and the page does not hear it: its
  // selection would be left as the drag left it, not taken for a comment.
  // The page says when it is pressed ('rv-press'); the next release this
  // window hears is told to it ('rv-released'), which has it as its own
  // (web-viewer-preload.js, bindPressRelay). A release in the page is the
  // page's, and the one told after it finds nothing held.
  let pagePressed = false;
  window.addEventListener('mouseup', () => {
    if (!pagePressed) return;
    pagePressed = false;
    try { if (view && viewPreloadKind === 'review') view.send('rv-released'); } catch {}
  }, true);

  // Returning to the window nudges the overlay to re-read the comment store.
  window.addEventListener('focus', () => { if (band.isOpen()) pingReviewRefresh(); });

  return {
    open,
    reload,
    pingRefresh,
    agentWrote,
    terminalPassagesChanged: pushTerminalPassages,
    close: () => band.close(),
    hide: () => band.hide(),
    withdraw: () => band.withdraw(),
    show: () => band.show(),
    toggle: () => band.toggle(),
    // The user asked for something that plays out in the terminal (the
    // review's missing markdown-it-py): a full band drops to show it.
    recede: () => band.recede(),
    // The size chord: the split, and from the split the page at full; from
    // the three columns, the split (band.toggleFullSize).
    toggleFullSize: () => (column.isOn() ? showPages({ split: true }) : band.toggleFullSize()),
    // Open OR rolled-up (hidden) both mean this viewer owns the band — so mutual
    // exclusion (closeWebViewer / anyViewerOpen) still acts on a collapsed viewer
    // instead of leaving its handle stacked under the other viewer. Matches the md
    // viewer's isOpen(). (Internal strict-open checks use band.isOpen() directly.)
    isOpen: () => band.isOpen() || band.isHidden(),
    // The three columns, as the md viewer says its own view (renderer.js
    // asks whichever viewer has the window).
    enterColumn,
    isColumnView: () => column.isOn(),
    showThread,
    sendWaiting,
    // On screen, so its bar counts the terminal's comments too (renderer.js,
    // countingView).
    countsWaiting,
    // The page's threads no Send has taken: the count a Send all adds (the
    // terminal's composer says it).
    waitingHere,
    nextWaiting,
    discardWaiting,
    focusFullView: () => { if (column.isOn()) focusPage(); },
    getSearchHost: () => column.host,
    terminalChanged: () => { column.terminalChanged(); countInBand(); tellBeside(); },
    toast: (message, options) => column.toast(message, options),
  };
}

module.exports = { createWebViewer, normalizeHttpUrl };
