// Webview preload for the embedded web viewer — runs INSIDE the guest page.
//
// On a review page (<body data-review>), it renders the inline comment
// overlay and drives the interactive compose/reply/resolve flow. It is the
// page→main bridge: the injected-from-host model (executeJavaScript) can't do
// IPC from the page's main world, so this preload owns the overlay end-to-end
// and talks to main directly via ipcRenderer. Main remains the SOLE writer of
// the <slug>-comments.json store (read-modify-write); this only sends deltas
// and re-renders from the snapshot main returns.
//
// This is the full AgentTerm-review preload. Ordinary web pages use the much
// smaller web-viewer-remote-preload.js entry point instead; the body guard
// below remains as defense in depth if a page is ever routed incorrectly.
//
// Thread-state model is the md viewer's: needs-send / awaiting-agent /
// answered, read from who spoke last (contract.md). The sent boundary is a
// TURN STAMP on both surfaces (thread-drafts.js): comments commit to the store
// unsent on click-away, and a send marks every user message it hands over with
// the turn it went out on, and the ladder reads those numbers (see
// threadCard). This page draws its drafts from the store each write returns;
// a document's viewer draws its own records of them and redraws from the
// store when the two differ (markdown-viewer.js, reconcileDrafts). Ordinal, never a clock: the axis is
// sends, which stand still while the user is at lunch. Durable too, so a
// relaunch still knows which words the agent already has. Remaining divergence is presentation only: md
// rests an awaiting thread as a one-line row; here it's the full card with a
// muted "awaiting" note. The send-count grammar IS shared: the primary counts
// the open threads its pointer will cover (sendLabel), and the secondary is
// Discard — it destroys the typed draft, never just closes. A committed but
// un-sent card carries that same Discard, because here click-away commits.

const { ipcRenderer } = require('electron');
const { normWS, nearestHeading, toast, createComposer, toPromptAction, modKeyLabel, highlightRange, clearHighlight, highlightRanges, rangeOfText, isPasteCommentShortcut } = require('./comment-ui'); // bundled in by esbuild
const { createCommitEditController, newSideText } = require('./review-commit-edit');
const { snapRangeToWords } = require('./word-snap');
const { findSentenceRange } = require('./sentence-selection');
const { createSymbolScan } = require('./review-symbol-scan');
const { parseEditEnvelope, buildEnvelopeDiffNode } = require('./edit-marks');
const { confirmBody, isConfirmMessage, pendingConfirm } = require('./decision-confirm');
const { threadAwaitsAgent, threadIsAnswered, passageToCome } = require('./agent-journal');
const { createReplyShownClock, unseenReplies } = require('./unseen-replies');
const { installWebViewerPreloadCommon } = require('./web-viewer-preload-common');
const { elementIsShown } = require('./viewer-updates');
const { quotesToShow, quoteRuns } = require('./thread-quote');

installWebViewerPreloadCommon({ ipcRenderer, platform: process.platform });

(function () {
  if (window.__rvInit) return;
  window.__rvInit = true;

  let commentsUrl = null;
  let store = { threads: [] };
  // The turn of this session's FIRST send (0 = the agent was never pinged this
  // session). Words stamped below it went to an agent that no longer exists, so
  // they offer Send again — the right reset for a fresh agent — while their
  // stamp still says they left the user's hands once, which is what keeps
  // Discard off them. See the reviewSends comment in main.js for the split.
  let sessionFirstTurn = 0;
  // Thread ids already answered when the latest send went out. An answered
  // thread missing from this set was answered after the user last handed
  // work over, so they have not read it yet.
  let answeredAtSend = new Set();
  // When this session first read the review (main.js reviewSendState): an
  // answer written after it arrived while the user was here.
  let sessionStart = 0;

  // The store's own send counter, ticked once per user send (md's `turn`).
  function storeTurn() { return Number.isFinite(store.turn) ? store.turn : 0; }
  // The newest send that covered any of this thread's words (0 = none ever).
  function maxUserTurn(t) {
    let max = 0;
    (t.messages || []).forEach(function (m) {
      if ((m.author || 'user') === 'user' && Number.isFinite(m.turn) && m.turn > max) max = m.turn;
    });
    return max;
  }
  // The send that last handed this thread's words over (0 = none ever). A
  // send stamps only words no send has covered, so words that went to a
  // previous session's agent keep their old stamp. But they offer Send
  // again, and this session's first send hands them to the new agent:
  // that send is theirs.
  function handedTurn(t) {
    const stamped = maxUserTurn(t);
    return stamped > 0 && stamped < sessionFirstTurn ? sessionFirstTurn : stamped;
  }
  // Words the user has written that no send has covered — an un-stamped user
  // message. The agent appending a reply adds none, which is why this reads
  // authorship rather than message count.
  function hasUnsentWords(t) {
    return (t.messages || []).some(function (m) {
      return (m.author || 'user') === 'user' && !Number.isFinite(m.turn);
    });
  }
  // Has THIS session's agent been pinged at all? The pointer names the store
  // and says "the open threads", so one send covers every open thread at once —
  // there is no per-thread version of this question.
  function anySendThisSession() { return !!sessionFirstTurn; }
  // Thread cards the user opened from their row: thread id -> the store turn
  // it was opened in. Resolved threads collapse to a one-line disclosure by
  // default (less clutter); a card opened to read stays open through the
  // round and folds at the next send, as an unread answer does, and as a
  // document's do (markdown-viewer.js, openedByHand). Guest-local, so a full
  // reload re-collapses them too.
  const openedAt = new Map();
  function openedByHand(t) { return openedAt.get(t.id) >= storeTurn(); }
  function openByHand(id) { openedAt.set(id, storeTurn()); foldedAt.delete(id); }
  // Cards the user folded by hand: thread id -> the state it was folded in,
  // answered or waiting, and how many words of the user's it held. The fold
  // holds while both do, as a document's does (markdown-viewer.js,
  // foldedFresh): a follow-up shows the card again, and so does the answer
  // to a waiting one. Guest-local like openedAt, and cleared by a full
  // reload the same way.
  const foldedAt = new Map();
  // Quotes opened past their three lines (messageQuote): `thread id:message
  // index`. Guest-local like openedAt.
  const openQuotes = new Set();
  function userWords(t) {
    return (t.messages || []).filter(function (m) { return (m.author || 'user') === 'user'; }).length;
  }
  function foldedByHand(t, state) {
    const f = foldedAt.get(t.id);
    return !!f && f.state === state && f.users === userWords(t);
  }
  // Commit-message editing (review-commit-edit.js): strike-in-place marks on
  // the commit blocks, committed as [Edit] threads. Bound on review pages only.
  let commitEdit = null;

  function ready(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }

  ready(function () {
    if (!document.body || !document.body.dataset || !document.body.dataset.review) return;
    bindExternalLinks(); // review page only — a remote page keeps normal in-place browsing
    // Strip query AND fragment before deriving the store URL: the page's own
    // nav links leave a #fragment on the URL, and a later reload re-runs this
    // preload against it — matching on the bare .html keeps the overlay alive.
    const pageUrl = location.href.replace(/[?#].*$/, '');
    commentsUrl = pageUrl.replace(/\.html$/i, '-comments.json');
    if (!commentsUrl || commentsUrl === pageUrl) return;
    captureUpdateContent(); // before comment/edit decorations alter the page
    injectStyles();
    bindGutter();
    bindSelection();
    keepDragAnchor();
    bindTripleClick();
    bindDoubleClickBeside();
    bindArming();
    bindCommitEditing();
    bindSymbolScan();
    bindEscape();
    bindPageInput();
    bindPressRelay();
    bindHint();
    bindDocLinks();
    bindReturnPlace();
    load();
    pulseDiffDelta(); // scope 1: pulse new diff lines vs the previous render (host-held baseline)
    // Host pings this when the window regains focus, so agent replies / status
    // changes written to disk show up without a manual reload.
    ipcRenderer.on('rv-refresh', function () { load({ pulse: true }); });
    ipcRenderer.on('rv-check-updates', reportUpdatesSoon);
    // The bar of the three columns (web-viewer.js): its count's press, its
    // Send, and a page shown again asked what waits in it.
    ipcRenderer.on('rv-step-waiting', stepWaiting);
    ipcRenderer.on('rv-send-all', function (_e, opts) { sendAllFromHost(opts); });
    ipcRenderer.on('rv-discard-all', discardAllFromHost);
    ipcRenderer.on('rv-beside', function (_e, n) { noteBeside(Number(n) || 0); });
    ipcRenderer.on('rv-report-pending', reportPending);
    ipcRenderer.on('rv-lead', function (_e, said) { leadArrived(said); });
    ipcRenderer.on('rv-reveal-result', function (_e, r) {
      if (r && !r.found) toast('anchor:' + r.number + ' is not in the terminal\'s output');
    });
    ipcRenderer.on('rv-passages', function (_e, known) {
      terminalPassages = known && typeof known === 'object' ? known : null;
      document.querySelectorAll('.rv-via').forEach(paintVia);
    });
    // A thread's reference pressed in the terminal (web-viewer.js
    // showThread): its card, opened, in the middle of the page and pulsed,
    // once the page has its threads.
    ipcRenderer.on('rv-show-thread', function (_e, id) { wantThread = String(id || ''); showWantedThread(); });
    document.addEventListener('scroll', reportUpdatesSoon, true);
    window.addEventListener('resize', reportUpdatesSoon);
    document.addEventListener('visibilitychange', reportUpdatesSoon);
    // The host mirrors its agent-working state here so awaiting rows can pulse
    // while the agent runs — the guest can't see the host's PTY heuristics.
    ipcRenderer.on('rv-working', function (_e, on) {
      document.body.classList.toggle('rv-agent-working', !!on);
    });
    // The banners' "Notify agent" button (rendered into the page by review.py)
    // → forward its kind to the host, which prompts the agent with a fixed
    // message. Delegated, so it survives the comment re-renders. The paste is
    // an agent ping like Send's, so it lands like one (pingFinished) — but on
    // its own channel: a nudge hands no threads over.
    document.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('.rv-regen') : null;
      if (!btn) return;
      e.preventDefault();
      ipcRenderer.invoke('rv-regenerate', { kind: btn.getAttribute('data-rv-regen') || 'refresh' })
        .then(function (res) { pingFinished(res, 'rv-nudged', 'Sent to agent'); });
    });
  });

  // A review is a document the app rendered, not a site you're browsing: an http
  // link in it (a rendered markdown preview, a commit-message URL) belongs in the
  // browser, the same place the md viewer sends its links. Navigating in place
  // would swap the review — comments, gutters and all — for a web page.
  //
  // Commenting owns the plain click here too: double-clicking a block is how you
  // comment on it, and a first click that followed a link would take the page out
  // from under the second. So a bare click on link text does nothing and ctrl/cmd/
  // alt+click follows, matching the md viewer. The page's own #fragment nav is
  // untouched.
  function bindExternalLinks() {
    document.addEventListener('click', function (e) {
      const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!a) return;
      const href = a.getAttribute('href') || '';
      if (!/^https?:\/\//i.test(href)) return;
      e.preventDefault();
      if (e.ctrlKey || e.metaKey || e.altKey) ipcRenderer.invoke('open-url', href);
    });
  }

  function esc(s) { const d = document.createElement('div'); d.textContent = s == null ? '' : String(s); return d.innerHTML; }

  function load(opts) {
    // Don't clobber an open composer/reply/edit mid-typing on an external refresh.
    if (document.querySelector('.rv-compose-row, .rv-replybox, .rv-edit-compose')) return;
    ipcRenderer.invoke('read-review-comments', commentsUrl).then(function (res) {
      store = (res && res.success && res.data) ? res.data : { threads: [] };
      if (res && res.success) {
        sessionFirstTurn = res.sessionFirstTurn || 0;
        answeredAtSend = new Set(res.answeredAtSend || []);
        sessionStart = res.sessionStart || 0;
      }
      renderAndTrack(opts && opts.pulse);
    }).catch(function () { renderAndTrack(false); });
  }

  // --- Esc: what is open in the page first, then the viewer's ---
  // As on a document (markdown-viewer.js, its Esc ladder): a composer, an
  // edit of the commit message, the symbol scan and an armed commit block
  // take Esc for themselves (each marks it used); then the outline over the
  // page closes, then a selection and its quote go; with nothing of
  // the page's left, Esc is the viewer's: the three columns leave for the
  // terminal, the band's page rolls up (web-viewer.js, 'rv-escape'). Bound
  // on the window, so it hears the key after every listener of the page.
  function bindEscape() {
    window.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const t = e.target;
      const tag = t && t.tagName ? t.tagName.toUpperCase() : '';
      if (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT' || (t && t.isContentEditable)) return;
      e.preventDefault();
      if (document.body.classList.contains('nav-over')) { document.body.classList.remove('nav-over'); return; }
      const sel = window.getSelection && window.getSelection();
      if (sel && !sel.isCollapsed && normWS(String(sel))) { sel.removeAllRanges(); disarmQuote(); return; }
      try { ipcRenderer.sendToHost('rv-escape'); } catch {}
    });
  }

  // --- the reader in the page ---
  // A press or a key here is this process's, and the window beside it hears
  // of it only from this: the reader is back in the page, so what the
  // terminal's sides show at full contrast (what the agent said under a
  // reference, a reference marked) goes faint again, as when the reader goes
  // back to a document (renderer.js). A wheel is reading, here or about
  // what the terminal says, and leaves it.
  function bindPageInput() {
    const say = function () { try { ipcRenderer.sendToHost('rv-input'); } catch {} };
    window.addEventListener('pointerdown', say, true);
    window.addEventListener('keydown', say, true);
  }

  // --- a press let go of outside the page ---
  // A drag that starts here and is let go of outside the page (past the
  // column's edge, over a side of the terminal or the bar) is let go of in
  // the window, which this page does not hear: the selection it made would
  // be left as it is, not snapped to words nor taken for a comment, as it is
  // beside a document. The page says it is pressed ('rv-press'), and the
  // window tells it of the release it heard ('rv-released', web-viewer.js):
  // the release is the page's, on what was pressed, for every handler that
  // waits on one. A release the page heard itself leaves nothing held.
  function bindPressRelay() {
    let held = null;
    document.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      held = e.target;
      try { ipcRenderer.sendToHost('rv-press'); } catch {}
    }, true);
    document.addEventListener('mouseup', function (e) { if (e.isTrusted) held = null; }, true);
    ipcRenderer.on('rv-released', function () {
      const target = held;
      held = null;
      if (!target) return;
      const at = target.isConnected ? target : document.body;
      at.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0, view: window }));
    });
  }

  // --- a card's document: its name and lines, one link ---
  // A card of a markdown file names it and, in a package, the lines it shows.
  // Together they are one link to the document: the host opens it in the
  // combined view on those lines (rv-open-doc; renderer.js, openReviewDoc).
  // A card of the whole diff shows counts, not lines: its name alone links.
  const MARKDOWN_PATH = /\.(?:md|markdown|mdown)$/i;
  function bindDocLinks() {
    document.querySelectorAll('section.card.file[data-path] > h2').forEach(function (h2) {
      const path = h2.parentElement.getAttribute('data-path') || '';
      const name = h2.querySelector(':scope > code');
      if (!MARKDOWN_PATH.test(path) || !name || h2.querySelector('.rv-doc-link')) return;
      let stat = name.nextSibling;
      const gap = stat && stat.nodeType === 3 && !stat.data.trim() ? stat : null;
      if (gap) stat = gap.nextSibling;
      const range = stat && stat.nodeType === 1 && stat.classList.contains('stat')
        ? /^L(\d+)-(\d+)$/.exec(stat.textContent.trim()) : null;
      const link = document.createElement('a');
      link.className = 'rv-doc-link';
      // The click opens the document (below); the href only names it, as a
      // path under the page. The name goes in a segment at a time, encoded,
      // so a file named like a URL ("javascript:…") is still a path.
      link.href = './' + path.split('/').map(function (s) { return encodeURIComponent(s); }).join('/')
        + (range ? '#L' + Number(range[1]) + '-L' + Number(range[2]) : '');
      link.draggable = false;
      link.dataset.path = path;
      if (range) { link.dataset.line = range[1]; link.dataset.endLine = range[2]; }
      h2.insertBefore(link, name);
      link.appendChild(name);
      if (range) { if (gap) link.appendChild(gap); link.appendChild(stat); }
    });
    document.addEventListener('click', function (e) {
      const link = e.target && e.target.closest ? e.target.closest('a.rv-doc-link') : null;
      if (!link) return;
      e.preventDefault();
      e.stopPropagation();
      const line = Number(link.dataset.line);
      const endLine = Number(link.dataset.endLine);
      const card = link.closest('section.card.file');
      try {
        ipcRenderer.sendToHost('rv-open-doc', {
          path: link.dataset.path,
          line: line > 0 ? line : null,
          endLine: endLine > 0 ? endLine : null,
          // Where the reader was, for the way back (bindReturnPlace).
          card: card && card.id ? card.id : '',
          at: Math.round(link.getBoundingClientRect().top),
        });
      } catch {}
    }, true);
  }

  // --- back from a card's document: the card where it was ---
  // The review closed for a card's document (bindDocLinks). Opened again,
  // the host hands back the card and where its header was on the screen,
  // and the page puts it there, and again as it settles (its threads drawn,
  // the columns' width taken), until the reader's own press, wheel or key.
  function bindReturnPlace() {
    let timers = [];
    let given = false;
    const stop = function () {
      timers.forEach(clearTimeout);
      timers = [];
      // The reader has the page: the host hands the card to no later load.
      if (given) { given = false; try { ipcRenderer.sendToHost('rv-return-left'); } catch {} }
    };
    ipcRenderer.on('rv-return-to', function (_e, place) {
      timers.forEach(clearTimeout);
      timers = [];
      given = true;
      const card = place && place.card ? document.getElementById(place.card) : null;
      const head = card && (card.querySelector('h2') || card);
      if (!head) return;
      const at = Math.min(Math.max(Number(place.at) || 0, 0), Math.round(window.innerHeight * 0.6));
      const put = function () {
        if (!head.isConnected) return;
        document.documentElement.dataset.rvPlaceGiven = String(Date.now());
        window.scrollBy(0, head.getBoundingClientRect().top - at);
      };
      put();
      timers = [100, 300, 700, 1200, 2000].map(function (ms) { return setTimeout(put, ms); });
    });
    window.addEventListener('pointerdown', stop, true);
    window.addEventListener('wheel', stop, { capture: true, passive: true });
    window.addEventListener('keydown', stop, true);
  }

  // --- compose: click a line-number gutter cell to comment on that line ---
  // The gutter is user-select:none, so pressing it leaves any selection elsewhere
  // standing (and a drag can't start one there). A click on + is always the line
  // comment, so it clears that selection rather than deferring to it.
  function bindGutter() {
    document.addEventListener('click', function (e) {
      const ln = e.target.closest && e.target.closest('td.ln[data-line][data-side]');
      if (!ln) return;
      const sel = window.getSelection && window.getSelection();
      if (sel) sel.removeAllRanges();
      openComposer(ln);
    });
  }

  // --- compose: select text in prose / commit message / markdown preview to
  // comment on that quote. Region anchor = {path, snippet} (no line/side); code
  // diffs keep the line gutter above. --- (normWS/nearestHeading/toast come from
  // the shared comment-ui module.)
  function regionPathOf(node) {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    const sec = el && el.closest && el.closest('section[data-path]');
    return sec ? sec.getAttribute('data-path') : '(prose)';
  }

  // The block (paragraph/heading/list-item/commit line) a node sits in — the unit
  // a double-click anchors to, and the context a short selection rides within.
  function enclosingBlock(node) {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    if (!el || !el.closest) return null;
    return el.closest('p, li, blockquote, pre, h1, h2, h3, h4, h5, h6, td, th, .commit-subject, .commit-body');
  }

  // Whether a selection needs surrounding context to be unambiguous to the agent.
  // Driven solely by self-locatability: a long, unique selection stands alone; a
  // short one, or one repeated in its block, needs the enclosing unit as context.
  const MIN_STANDALONE_CHARS = 40;
  function snippetAmbiguous(snippet, blockText) {
    const s = normWS(snippet);
    if (s.length < MIN_STANDALONE_CHARS) return true;     // too short to self-locate
    const bt = normWS(blockText || '');
    const first = bt.indexOf(s);
    if (first === -1) return true;                        // can't be placed -> needs context
    return first !== bt.lastIndexOf(s);                   // appears >1x -> ambiguous
  }

  // Captured before the composer steals focus and collapses the selection.
  let quoteSel = null;
  // Whether the next key comments on that selection. The bar says so, as
  // beside a document (bindHint); the page marks only the selection.
  let quoteArmed = false;
  // The composer currently open ({ root, commit }). Clicking outside it commits the draft as a
  // comment (no send) — see the capture-phase mousedown in bindSelection. Cleared when it closes.
  let activeComposer = null;

  // The page is about to go: the band closes, or another page, or this one
  // again, takes the view (web-viewer.js, restPage). What is open in it rests
  // as a click away rests it, in the store and not sent, so it is here when
  // the review opens again, as a document's are in its store
  // (markdown-viewer.js, leaveDrafts). The host is told once the store has it. Bound before
  // the page's own guard, so any page with this preload answers.
  ipcRenderer.on('rv-rest', function (_e, token) {
    const writes = [];
    try {
      if (activeComposer && activeComposer.root && document.body.contains(activeComposer.root)) writes.push(activeComposer.commit());
    } catch {}
    try { if (commitEdit) writes.push(commitEdit.rest()); } catch {}
    Promise.all(writes.map(function (w) { return Promise.resolve(w).catch(function () {}); }))
      .then(function () { try { ipcRenderer.sendToHost('rv-rested', token); } catch {} });
  });

  function disarmQuote() {
    quoteArmed = false;
    clearHighlight();
    updateHintSoon();
  }

  function refreshQuote() {
    if (document.querySelector('.rv-quote-compose, .rv-compose-row, .rv-replybox, .rv-edit-compose')) return;
    const sel = window.getSelection && window.getSelection();
    if (!sel || sel.isCollapsed || !normWS(String(sel))) { disarmQuote(); return; }
    const range = sel.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const el = node.nodeType === 1 ? node : node.parentElement;
    // Only prose / commit message / markdown preview are quote-commentable; code
    // diffs use the line gutter. Skip selections inside our own overlay.
    if (!el || !el.closest('.md-render, #commit')) { disarmQuote(); return; }
    if (el.closest('.rv-thread, .rv-quote-compose, .cu-composer, .rv-replybox, .md-rendered-editing')) { disarmQuote(); return; }
    const rect = range.getBoundingClientRect();
    const full = normWS(String(sel));
    const snippet = full.slice(0, 400);
    const block = enclosingBlock(node);
    // Whole-block selection (a double-click, or a drag that covers the block): the
    // snippet is capped at 400, so highlighting it on placement would clip a long
    // paragraph's tail. Flag it so the placed highlight covers the whole block.
    const wholeBlock = !!(block && normWS(block.textContent) === full);
    // Context rides along only when the selection is ambiguous to the agent (short
    // or non-unique in its block); a long, unique selection stands alone.
    const context = (block && snippetAmbiguous(snippet, block.textContent))
      ? normWS(block.textContent).slice(0, 600) : null;
    quoteSel = { snippet: snippet, context: context, wholeBlock: wholeBlock,
                 path: regionPathOf(node), heading: nearestHeading(node), rect: rect, range: range.cloneRange() };
    highlightRange(quoteSel.range); // mark the selection in place; persists while composing
    quoteArmed = true;
    updateHintSoon();
  }

  // A double click selects the word, as on a document (md-editing-design.md,
  // "Click, caret and highlight"): the browser's own, snapped to whole words
  // on mouseup (bindSelection). A click on a word already takes its whole
  // block (bindArming). A third press in the prose or the commit message
  // selects the sentence, by the document's rule (sentence-selection.js); in
  // code the browser's line stays.
  const SENTENCE_SCOPE = 'p, li, h1, h2, h3, h4, h5, h6, td, th, .commit-subject';
  function bindTripleClick() {
    document.addEventListener('mousedown', function (e) {
      if (e.detail !== 3 || e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (!t || !t.closest || !t.closest('.md-render, #commit') || t.closest(CONTROLS)) return;
      if (t.closest('pre, del.md-pending-del, ins.md-pending-ins')) return;
      if (selectSentenceAt(e.clientX, e.clientY)) e.preventDefault();
    });
  }

  // The sentence at (x, y), selected: of the clicked run of its block's text
  // (a list item's nested list is not its sentence, nor is a block of code),
  // with inline code kept whole.
  function selectSentenceAt(x, y) {
    let caret = null;
    try { caret = document.caretRangeFromPoint(x, y); } catch (_) {}
    const node = caret && caret.startContainer;
    if (!node || node.nodeType !== 3 || !node.parentElement) return false;
    const scope = node.parentElement.closest(SENTENCE_SCOPE);
    if (!scope) return false;
    const own = function (n) { return !!n.parentElement && n.parentElement.closest(SENTENCE_SCOPE + ', pre') === scope; };
    if (!own(node)) return false;
    const parts = [];
    let length = 0;
    const walk = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      parts.push({ node: n, start: length, end: length + n.length });
      length += n.length;
    }
    const index = parts.findIndex(function (part) { return part.node === node; });
    if (index < 0) return false;
    let first = index;
    let last = index;
    while (first > 0 && own(parts[first - 1].node)) first -= 1;
    while (last + 1 < parts.length && own(parts[last + 1].node)) last += 1;
    const run = parts.slice(first, last + 1);
    const base = run[0].start;
    const text = run.map(function (part) { return part.node.data; }).join('');
    const kept = run.filter(function (part) { return part.node.parentElement.closest('code'); })
      .map(function (part) { return { start: part.start - base, end: part.end - base }; });
    const found = findSentenceRange(text, parts[index].start - base + caret.startOffset, kept);
    if (!found) return false;
    const at = function (offset, isEnd) {
      for (const part of run) {
        const start = part.start - base;
        const end = part.end - base;
        if (isEnd ? (offset > start && offset <= end) : (offset >= start && offset < end)) return { node: part.node, offset: offset - start };
      }
      return null;
    };
    const from = at(found.start, false);
    const to = at(found.end, true);
    if (!from || !to) return false;
    const range = document.createRange();
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    return true;
  }

  // Whether (x, y) is on a character of the page's text: the one before or
  // after the caret there. Off the end of a short line, or in a card's
  // margin, the caret is at the nearest text, whose letters are elsewhere.
  // In code a line's indentation and the spaces after its last character
  // are blank too; a space between its words is text, so a double click
  // that misses a word by a little still selects.
  function pointOnText(x, y) {
    let caret = null;
    try { caret = document.caretRangeFromPoint(x, y); } catch (_) {}
    const node = caret && caret.startContainer;
    if (!node || node.nodeType !== 3) return false;
    const code = node.parentElement && node.parentElement.closest('td.code, pre');
    for (const at of [caret.startOffset - 1, caret.startOffset]) {
      if (at < 0 || at >= node.length) continue;
      if (code && /\s/.test(node.data[at]) && besideCodeLine(code, node, at)) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      for (const r of range.getClientRects()) {
        if (x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1) return true;
      }
    }
    return false;
  }

  // Whether the character at `at` in `node` is in its code line's
  // indentation or after its last character. A diff's cell is one line; a
  // block of code holds many.
  function besideCodeLine(code, node, at) {
    const before = document.createRange();
    before.setStart(code, 0);
    before.setEnd(node, at);
    const offset = before.toString().length;
    const text = code.textContent;
    const start = text.lastIndexOf('\n', offset - 1) + 1;
    const end = text.indexOf('\n', offset);
    const line = text.slice(start, end === -1 ? text.length : end);
    const indent = line.length - line.trimStart().length;
    const last = line.trimEnd().length;
    return offset - start < indent || offset - start >= last;
  }

  // A double click off the page's words, in its ground or a card's blank
  // space, asks for the three columns with the block it was level with in
  // their middle, and in them brings that block there: the document's
  // double click beside its text (markdown-viewer.js, blockBeside). The
  // review's cards fill its width, so what is beside the text is mostly
  // theirs: where it lands is read off the words, not off the element under
  // it. The host opens the columns, or is in them, and says when
  // ('rv-centre'); until then the block is held. On the words a double
  // click stays the paragraph's (bindDoubleClick), and what has a click of
  // its own keeps it: the outline, a banner, a line's number, a thread, a
  // field, a link or a button.
  const OVERLAY = '.rv-thread, .rv-quote-thread, .rv-filehdr-thread, .rv-row, .rv-compose-row, .rv-quote-compose, '
    + '.cu-composer, .rv-replybox, .md-rendered-editing, .rv-edit-compose, .rv-decision-mark';
  const CONTROLS = 'nav, .rv-banners, td.ln, button, input, textarea, select, label, summary, img, video, [contenteditable], ' + OVERLAY;
  const OWN_CLICK = 'a[href], ' + CONTROLS;
  let besideBlock = null;
  function bindDoubleClickBeside() {
    // Its second press selects no word of the line it is level with.
    document.addEventListener('mousedown', function (e) {
      if (e.detail !== 2 || e.button !== 0 || e.defaultPrevented || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (!t || !t.closest || t.closest(OWN_CLICK) || pointOnText(e.clientX, e.clientY)) return;
      e.preventDefault();
    });
    document.addEventListener('dblclick', function (e) {
      if (e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (!t || !t.closest || t.closest(OWN_CLICK)) return;
      if (pointOnText(e.clientX, e.clientY)) return;
      const block = blockLevelWith(e.clientX, e.clientY);
      if (!block) return;
      e.preventDefault();
      try { window.getSelection().removeAllRanges(); } catch (_) {}
      besideBlock = { el: block, at: Date.now() };
      // The host keeps the reader's place across the change of width
      // (web-viewer.js, KEEP_PLACE): this block is the place instead.
      document.documentElement.dataset.rvPlaceGiven = String(Date.now());
      try { ipcRenderer.sendToHost('rv-column-at'); } catch (_) {}
    });
    ipcRenderer.on('rv-centre', function (_e, opts) {
      const held = besideBlock;
      besideBlock = null;
      if (!held || Date.now() - held.at > 5000 || !held.el.isConnected) return;
      const el = held.el;
      stopRecentring();
      document.documentElement.dataset.rvPlaceGiven = String(Date.now());
      el.scrollIntoView({ block: 'center', behavior: opts && opts.smooth ? 'smooth' : 'auto' });
      // A page that has just been given the columns' width is still laying
      // itself out: it is centred again as it settles, until the reader's
      // own press or wheel, or the next block brought to the middle.
      const recentre = function () {
        requestAnimationFrame(function () { if (recentring === recentre && el.isConnected) el.scrollIntoView({ block: 'center' }); });
      };
      recentring = recentre;
      window.addEventListener('resize', recentre);
      setTimeout(function () { if (recentring === recentre) stopRecentring(); }, 1500);
    });
    window.addEventListener('pointerdown', stopRecentring, true);
    window.addEventListener('wheel', stopRecentring, { capture: true, passive: true });
  }
  let recentring = null;
  function stopRecentring() {
    if (!recentring) return;
    window.removeEventListener('resize', recentring);
    recentring = null;
  }
  // The block level with the point (x, y), beside the cards: of those the
  // height crosses, the nearest across, so that beside a change shown side
  // by side it is the side the click is on (a thread under a line of the
  // other side can be level with it); of those as near, the deepest, which
  // comes last. Failing any, the nearest on the screen.
  function blockLevelWith(x, y) {
    let crossing = null;
    let nearest = null;
    for (const el of document.querySelectorAll('main :is(h1,h2,h3,h4,h5,h6,p,li,pre,td.code,.rv-thread)')) {
      const r = el.getBoundingClientRect();
      if (!r.height || r.bottom <= 0 || r.top >= window.innerHeight) continue;
      const across = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      if (y >= r.top && y <= r.bottom) {
        if (!crossing || across <= crossing.across + 1) crossing = { el, across: Math.min(across, crossing ? crossing.across : across) };
        continue;
      }
      const away = y < r.top ? r.top - y : y - r.bottom;
      if (!nearest || away < nearest.away) nearest = { el, away };
    }
    return crossing ? crossing.el : nearest && nearest.el;
  }

  // --- a click is what a comment is about, as on a document ---
  // (md-editing-design.md, "Click, caret and highlight"). A click on the
  // prose arms its block: a paragraph, heading, list item, quote, block of
  // code or table cell wears the comment yellow, and a character typed then
  // opens a comment on all of it, the quote a selection of the whole block
  // makes. Nothing here is edited, so a click between two words arms the
  // block too. A click on a line of code arms the line, with its number,
  // and a character typed opens the line's comment, as the number's click
  // does. A link in the prose is text like the rest: the plain click arms
  // its block, and with ⌘ (Ctrl or Alt elsewhere) it is followed. The
  // commit message has its own (review-commit-edit.js); a selection is the
  // target over any block; what has a click of its own keeps it.
  const ARMABLE = 'p, li, blockquote, pre, h1, h2, h3, h4, h5, h6, td, th';
  let armedBlock = null; // { el, ln: the line's number cell, for code; link: armed from a link }

  function disarmBlock() {
    if (!armedBlock) return;
    armedBlock.el.classList.remove('rv-armed');
    if (armedBlock.ln) armedBlock.ln.classList.remove('rv-armed');
    armedBlock = null;
    updateHintSoon();
  }

  function armBlock(el, opts) {
    disarmBlock();
    armedBlock = { el: el, ln: (opts && opts.ln) || null, link: !!(opts && opts.link) };
    el.classList.add('rv-armed');
    if (armedBlock.ln) armedBlock.ln.classList.add('rv-armed');
    updateHintSoon();
  }

  // The number cell of a line of code: its side's, in its row.
  function lineNumberOf(code) {
    const side = code.getAttribute('data-side');
    const line = code.getAttribute('data-line');
    const row = code.parentElement;
    if (!side || !line || !row) return null;
    return row.querySelector('td.ln[data-side="' + side + '"][data-line="' + line + '"]');
  }

  // A comment on the armed block, opened with what was typed.
  function commentOnArmed(seed, seedFrom) {
    const armed = armedBlock;
    if (!armed || !document.body.contains(armed.el)) { disarmBlock(); return; }
    disarmBlock();
    if (armed.ln) { openComposer(armed.ln, seed, seedFrom); return; }
    if (commitEdit) commitEdit.commentingOn(armed.el);
    const range = document.createRange();
    range.selectNodeContents(armed.el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    refreshQuote();
    if (quoteSel) openQuoteComposer(seed, seedFrom);
  }

  function bindArming() {
    // A plain press on a selection already there: its click lets go of the
    // selection and is a click like any other, as on a document (a drag's
    // release, or the click that made the selection, keeps it).
    let pressOnSelection = null;
    document.addEventListener('mousedown', function (e) {
      const sel = window.getSelection && window.getSelection();
      pressOnSelection = e.button === 0 && e.detail === 1 && !e.shiftKey && sel && !sel.isCollapsed && normWS(String(sel))
        ? { x: e.clientX, y: e.clientY } : null;
    }, true);
    document.addEventListener('click', function (e) {
      if (e.button !== 0) return;
      const t = e.target;
      if (!t || !t.closest) { disarmBlock(); return; }
      const inProse = !!t.closest('.md-render') && !t.closest('#commit') && !t.closest(CONTROLS);
      const link = inProse ? t.closest('a[href]') : null;
      if (link && (e.metaKey || e.ctrlKey || e.altKey)) {
        // A web link opens in the browser (bindExternalLinks); the rest go
        // where they point, as a plain click took them before.
        if (!/^https?:\/\//i.test(link.getAttribute('href') || '')) { e.preventDefault(); location.assign(link.href); }
        return;
      }
      if (link) e.preventDefault();
      disarmBlock();
      const sel = window.getSelection && window.getSelection();
      if (sel && !sel.isCollapsed && normWS(String(sel))) {
        const press = pressOnSelection;
        const away = press && e.detail === 1 && !e.shiftKey
          && Math.abs(e.clientX - press.x) <= 3 && Math.abs(e.clientY - press.y) <= 3;
        if (!away) return; // the selection is the target
        sel.removeAllRanges();
        disarmQuote();
      }
      if (t.closest(CONTROLS)) return;
      const code = t.closest('td.code[data-line][data-side]');
      if (code) {
        const ln = lineNumberOf(code);
        if (ln) armBlock(code, { ln: ln });
        return;
      }
      if (!inProse) return;
      const block = t.closest(ARMABLE);
      if (!block || !block.closest('.md-render') || !normWS(block.textContent)) return;
      armBlock(block, { link: !!link });
    });
    // Capture: Esc lets go of the armed block before it is anything else's
    // (bindEscape), as on a document.
    document.addEventListener('keydown', function (e) {
      if (!armedBlock) return;
      if (!document.body.contains(armedBlock.el)) { disarmBlock(); return; }
      const t = e.target;
      const tag = t && t.tagName ? t.tagName.toUpperCase() : '';
      if (tag === 'TEXTAREA' || tag === 'INPUT' || (t && t.isContentEditable)) return;
      if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        disarmBlock();
        return;
      }
      if (e.isComposing) return;
      if (isPasteCommentShortcut(e)) {
        e.preventDefault();
        ipcRenderer.invoke('rv-clipboard-text').then(function (text) { commentOnArmed(String(text || ''), 'paste'); });
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // Space and the arrows keep the page's scrolling.
      if (!e.key || [...e.key].length !== 1 || e.key === ' ') return;
      e.preventDefault();
      e.stopPropagation();
      commentOnArmed(e.key, 'key');
    }, true);
  }

  // --- the key guide, in the bar ---
  // What the next key does, said where a document's is (markdown-viewer.js,
  // showHint): in the band's bar, or in the bar of the view that fills the
  // window. The host shows it ('rv-hint'); the page says it on any change.
  const FOLLOW_HINT = process.platform === 'darwin' ? ' · ⌘click follows' : ' · ctrl+click follows';
  let hintSaid = null;
  let hintTimer = 0;
  function hintNow() {
    if (document.querySelector('.rv-quote-compose, .rv-compose-row, .rv-replybox')) return '';
    if (commitEdit && commitEdit.isEditing()) return 'typing edits · Esc reverts';
    if (quoteArmed && quoteSel) {
      return commitEdit && quoteSel.range && commitEdit.blockForRange(quoteSel.range)
        ? 'letters and digits comment · other keys edit' : 'type to comment';
    }
    if (armedBlock && document.body.contains(armedBlock.el)) return 'type to comment' + (armedBlock.link ? FOLLOW_HINT : '');
    if (commitEdit && commitEdit.armedBlock()) return 'type to comment';
    return '';
  }
  function updateHintSoon() {
    if (hintTimer) return;
    hintTimer = setTimeout(function () {
      hintTimer = 0;
      const hint = hintNow();
      if (hint === hintSaid) return;
      hintSaid = hint;
      document.documentElement.dataset.rvHint = hint;
      try { ipcRenderer.sendToHost('rv-hint', hint); } catch (_) {}
    }, 0);
  }
  function bindHint() {
    for (const type of ['click', 'mouseup', 'keydown', 'keyup', 'focusin', 'focusout']) {
      document.addEventListener(type, updateHintSoon, true);
    }
    document.addEventListener('selectionchange', updateHintSoon);
    updateHintSoon();
  }

  // In this <webview>, Chromium can lose a drag's starting point when the
  // press lands at a sub-pixel position under half a pixel (Windows display
  // scaling of 125% or 150% makes those; Retina's half pixels do not): each
  // move then re-places a collapsed caret under the pointer, and the drag
  // selects nothing. The host window is unaffected. So the press point is
  // kept, and once the pointer has moved, a selection Chromium collapsed is
  // extended from it again; when Chromium extends it itself, nothing runs.
  // Review pages only, by choice: plain pages in the band keep the bug, since
  // selecting there is rare and only copies.
  function keepDragAnchor() {
    let drag = null;
    document.addEventListener('mousedown', function (e) {
      drag = null;
      if (e.button !== 0 || e.detail !== 1 || e.shiftKey || !e.target || !e.target.closest) return;
      if (e.target.closest('textarea, input, button, select, a, [contenteditable="true"], .cu-composer')) return;
      const at = document.caretRangeFromPoint && document.caretRangeFromPoint(e.clientX, e.clientY);
      if (!at) return;
      drag = { node: at.startContainer, offset: at.startOffset, x: e.clientX, y: e.clientY, moved: false };
    }, true);
    document.addEventListener('mousemove', function (e) {
      if (!drag || drag.moved || !(e.buttons & 1)) return;
      drag.moved = Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 3;
    }, true);
    document.addEventListener('selectionchange', function () {
      if (!drag || !drag.moved) return;
      const sel = window.getSelection();
      if (!sel.rangeCount || !sel.isCollapsed) return;
      if (sel.focusNode === drag.node && sel.focusOffset === drag.offset) return;
      try { sel.setBaseAndExtent(drag.node, drag.offset, sel.focusNode, sel.focusOffset); } catch (_) {}
    });
    document.addEventListener('mouseup', function () { drag = null; }, true);
  }

  // A selection made to comment on or edit covers whole words (word-snap.js):
  // it is an intent for the agent. In prose the spaces beside it fall away;
  // in code (a code block, a diff or file line) they stay, since a line's
  // indentation is part of what a copy pastes. Each end snaps within its own
  // block, a code line being one.
  function snapSelectionToWords() {
    const sel = window.getSelection && window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    const elementOf = function (node) { return node && (node.nodeType === 1 ? node : node.parentElement); };
    const codeOf = function (node) {
      const el = elementOf(node);
      return el && el.closest ? el.closest('td.code, pre') : null;
    };
    const snappable = function (node) {
      const el = elementOf(node);
      return !!(el && el.closest && (el.closest('.md-render, #commit') || el.closest('td.code'))
        && !el.closest('.rv-thread, .rv-quote-compose, .cu-composer, .rv-replybox, .md-rendered-editing'));
    };
    if (!snappable(range.startContainer) || !snappable(range.endContainer)) return;
    const snapped = snapRangeToWords(range, function (node) { return codeOf(node) || enclosingBlock(node); },
      { keepSpaces: function (node) { return !!codeOf(node); } });
    if (!snapped) return;
    sel.removeAllRanges();
    sel.addRange(snapped);
  }

  function bindSelection() {
    document.addEventListener('mouseup', function () {
      setTimeout(function () { snapSelectionToWords(); refreshQuote(); }, 0);
    });
    document.addEventListener('mousedown', function (e) {
      if (e.target.closest && e.target.closest('.rv-quote-compose')) return;
      disarmQuote();
    });
    // Click away from an open composer = commit the draft as a comment (no send). Capture phase
    // so it beats the composer's own buttons; a mousedown INSIDE the composer (a button/textarea)
    // is skipped so that button handles it. This is why there's no separate "Comment" (no-send)
    // button — moving away IS the no-send commit.
    document.addEventListener('mousedown', function (e) {
      if (!activeComposer) return;
      if (!activeComposer.root || !document.body.contains(activeComposer.root)) { activeComposer = null; return; }
      if (activeComposer.root.contains(e.target)) return;
      activeComposer.commit();
    }, true);
    // Select, then just start typing — like the terminal/md viewer. With a
    // selection armed (the bar says type to comment) and no composer open, a
    // plain printable key opens the composer seeded with it. Cmd/Ctrl+V does
    // the same, seeded with the clipboard.
    document.addEventListener('keydown', function (e) {
      if (!quoteSel || !quoteArmed) return;
      if (document.querySelector('.rv-quote-compose')) return;
      const t = e.target, tag = t && t.tagName ? t.tagName.toUpperCase() : '';
      if (tag === 'TEXTAREA' || tag === 'INPUT' || (t && t.isContentEditable)) return;
      if (isPasteCommentShortcut(e)) {
        // Clipboard via main — the sandboxed guest has no clipboard API of its
        // own. quoteSel is a captured object, so it survives the async hop.
        e.preventDefault();
        ipcRenderer.invoke('rv-clipboard-text').then(function (text) {
          openQuoteComposer(String(text || ''), 'paste');
        });
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;     // leave Cmd+C / shortcuts alone
      if (!e.key || e.key.length !== 1) return;            // printable chars only
      e.preventDefault();
      openQuoteComposer(e.key, 'key');
    });
  }

  function closeQuoteComposer() {
    const c = document.querySelector('.rv-quote-compose');
    if (c) c.remove();
    disarmQuote();
    activeComposer = null;
  }

  // --- commit-message editing: the md viewer's edit-is-a-comment model on the
  // commit blocks. The controller owns the dispatch/session; this host wires
  // its store IPC, the comment fallback for letters, and the quote-chip
  // cleanup when an edit begins. ---
  function bindCommitEditing() {
    commitEdit = createCommitEditController({
      platform: process.platform,
      onToast: toast,
      sendLabel: function (revisitThreadId) { return sendLabel(sendExtraFor(revisitThreadId)); },
      threadNeedsSend: threadNeedsSend,
      threadWhollyUnsent: threadWhollyUnsent,
      composerBlocked: function () {
        return !!document.querySelector('.rv-quote-compose, .rv-compose-row, .rv-replybox');
      },
      // The page's own arming gives way to the edit a gap's click opened
      // on a card's block (bindArming ran first, on the same click).
      onEditStart: function () { disarmQuote(); disarmBlock(); },
      hostArmedBlock: function () { return armedBlock && document.body.contains(armedBlock.el) ? armedBlock.el : null; },
      // A letter on an armed commit block comments on it — the whole-block
      // quote path, as a selection of the whole block makes. To comment
      // hands its words over the same way, with the range it struck when the
      // edit was typed over a selection.
      openBlockComment: function (block, seed, quoteRange, seedFrom, startedAt) {
        let range = quoteRange;
        if (!range) {
          range = document.createRange();
          range.selectNodeContents(block);
        }
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        refreshQuote();
        if (quoteSel) openQuoteComposer(seed, seedFrom, startedAt);
      },
      addEditThread: function (item) {
        return ipcRenderer.invoke('rv-add-thread', {
          commentsUrl: commentsUrl, anchor: item.anchor, body: item.body, note: item.note,
          unseen: unseenOn(item.block, item.startedAt),
        }).then(function (res) {
          if (!res || !res.success) { if (item.alsoSend) sendFailed(); return res; }
          store = res.data;
          renderAndTrack(false);
          if (item.alsoSend) sendThread('Edit sent to agent', { toPrompt: !!item.toPrompt });
          return res;
        });
      },
      updateEditThread: function (item) {
        return ipcRenderer.invoke('rv-update-thread', {
          commentsUrl: commentsUrl, threadId: item.threadId, body: item.body, note: item.note,
          unseen: revisedUnseen(item.threadId, item.block, item.startedAt),
        }).then(function (res) {
          if (!res || !res.success) { if (item.alsoSend) sendFailed(); return res; }
          store = res.data;
          renderAndTrack(false);
          if (item.alsoSend) sendThread('Edit sent to agent', { toPrompt: !!item.toPrompt });
          return res;
        });
      },
      discardThread: function (id) { return discardThread(id, 'Edit'); },
      // "Send all" on a mark-less edit session still means the rest: ping
      // only if something is pending.
      sendPending: function (opts) {
        if (store.threads.some(threadNeedsSend)) sendThread('Sent to agent', opts);
        else sendNothing();
      },
    });
    commitEdit.bind();
  }

  // --- symbol scan: right-click a symbol to light up its every occurrence
  // (review-symbol-scan.js). The overlay's own cards and composers and the
  // line numbers stay out of it; a word pick stands the quote down,
  // since the word was the target and not a selection to comment on. ---
  function bindSymbolScan() {
    createSymbolScan({
      root: function () { return document.querySelector('main'); },
      exclude: '.ln, .rv-row, .rv-thread, .rv-quote-thread, .rv-filehdr-thread, .rv-compose-row, .rv-replybox, .rv-quote-compose, .rv-edit-compose, .cu-composer',
      storageKey: 'rv-symbol ' + commentsUrl,
      platform: process.platform,
      busy: function () { return !!document.querySelector('.rv-quote-compose, .rv-compose-row, .rv-replybox, .rv-edit-compose'); },
      onWordPick: disarmQuote,
    }).bind();
  }

  // Undo for a pending thread — a comment or a commit-message edit — allowed
  // only while it is wholly the user's (rv-discard-thread enforces the same
  // rule store-side).
  function discardThread(threadId, what) {
    return ipcRenderer.invoke('rv-discard-thread', { commentsUrl: commentsUrl, threadId: threadId })
      .then(function (res) {
        if (!res || !res.success) { toast((res && res.error) || 'Could not discard'); return; }
        store = res.data;
        renderAndTrack(false);
        toast((what || 'Comment') + ' discarded');
      });
  }

  // The send is a pointer at EVERY open thread (main recounts after the store
  // write), so the primary says what it flushes when that is more than this
  // one — the md viewer's "Send all (n)" grammar, and the same plain "Send":
  // the button's contrast is with moving away (comment kept, agent not
  // pinged), not with commenting.
  //
  // The tally is the threads carrying UN-SENT words, not every open thread. A
  // thread you already sent is still open while the agent owes you an answer,
  // and counting it again made the number climb every time you commented
  // behind a slow agent — while its own card says "sent — awaiting agent" and
  // offers no Send. The button describes your action, so it counts what this
  // action hands over. (The ping itself still points at every open thread;
  // main deliberately puts no number in it, since any count goes stale between
  // the paste and the agent's read.)
  // Beside the terminal the comments waiting there go too: how many, as the
  // host says ('rv-beside').
  let besideWaiting = 0;
  function noteBeside(n) {
    if (n === besideWaiting) return;
    besideWaiting = n;
    if (!composerOpenNow() && !(commitEdit && commitEdit.isEditing())) renderAndTrack(false);
  }
  function sendLabel(extra) {
    const n = store.threads.filter(threadNeedsSend).length + extra + besideWaiting;
    return n > 1 ? 'Send all (' + n + ')' : 'Send';
  }

  // What THIS action adds to that tally. A thread already holding un-sent
  // words is counted; anything else — a new thread, one awaiting the agent,
  // an answered one a follow-up sends back — is one more.
  function sendExtraFor(threadId) {
    const t = threadId == null ? null : store.threads.find(function (x) { return x.id === threadId; });
    return t && threadNeedsSend(t) ? 0 : 1;
  }

  // Open, the user's word last, and this session's agent has not had it: either
  // the thread holds words no send ever covered, or no send has gone out at all
  // since launch (the fresh-agent reset — the new CLI has seen none of it, and
  // one ping covers every open thread). Shared by the card ladder and the
  // commit-edit mark colours (pending amber/rose vs sent slate).
  function threadNeedsSend(t) {
    const msgs = t.messages || [];
    const last = msgs[msgs.length - 1];
    const userLast = !!last && (last.author || 'user') === 'user';
    return userLast && (hasUnsentWords(t) || !anySendThisSession());
  }

  // Wholly the user's and wholly un-sent: every message user-authored,
  // and not one of them carrying a turn stamp. That is the window in which a
  // thread is still a draft the user can take back, so it is what Discard hangs
  // off. Narrower than threadNeedsSend on both sides — a follow-up typed on an
  // already-sent thread satisfies that, and so does a thread sent to a previous
  // session's agent; discarding either would delete words the agent has.
  // Reading the durable stamp is what makes this survive a relaunch.
  function threadWhollyUnsent(t) {
    const msgs = t.messages || [];
    if (!msgs.length) return false;
    if (!msgs.every(function (m) { return (m.author || 'user') === 'user'; })) return false;
    return maxUserTurn(t) === 0;
  }

  // Discard has something to take back: a draft thread, or a follow-up no send
  // has covered on one the agent has (thread-drafts.js, discardUnsent).
  function canTakeBack(t) {
    return threadWhollyUnsent(t) || (maxUserTurn(t) > 0 && hasUnsentWords(t));
  }

  // What a thread with something to send is, for the bar's count.
  function kindOfWaiting(t) {
    const mine = (t.messages || []).filter(function (m) { return (m.author || 'user') === 'user'; });
    const unsent = mine.filter(function (m) { return !Number.isFinite(m.turn); });
    if (unsent.length && unsent.every(isConfirmMessage)) return 'confirmed';
    if (unsent.length && maxUserTurn(t) > 0) return 'replies';
    return mine.length && parseEditEnvelope(mine[0].body) ? 'edits' : 'comments';
  }

  function openQuoteComposer(initialText, seedFrom, startedAt) {
    if (!quoteSel) return;
    const begun = Number.isFinite(startedAt) ? startedAt : Date.now();
    // Remove any prior composer + disarm the quote, but KEEP the in-place highlight so
    // the user can see what they're commenting on while typing. It's cleared on
    // cancel / submit / click-away (closeQuoteComposer / the mousedown handler),
    // not here — clearing it here is what made the highlight vanish on first keypress.
    const prevPanel = document.querySelector('.rv-quote-compose');
    if (prevPanel) prevPanel.remove();
    quoteArmed = false;
    const anchor = { path: quoteSel.path, snippet: quoteSel.snippet, context: quoteSel.context || '',
                     wholeBlock: !!quoteSel.wholeBlock, heading: quoteSel.heading || '' };
    const panel = document.createElement('div');
    panel.className = 'rv-quote-compose'; // mount: the floating-panel positioning
    // A quote inside one commit block can become an edit instead: To edit
    // puts the words into the message, over the quoted text or at the caret
    // (review-commit-edit.js editFromComment; the edit strip has the reverse).
    const quoteRange = quoteSel.range;
    const editable = !!(commitEdit && quoteRange && commitEdit.blockForRange(quoteRange));
    const c = createComposer({
      // No repeated quote — the selection is highlighted in place. Heading (the
      // agent's own words, not "(note N)") is the only label.
      anchorLabel: quoteSel.heading || '',
      placeholder: 'Comment on this selection…',
      seed: initialText || '',
      seedFrom: seedFrom,
      onCancel: closeQuoteComposer,
      actions: [
        { label: 'Discard', onClick: closeQuoteComposer },
        { label: sendLabel(1), primary: true, title: 'Enter', onClick: function (ctx) { activeComposer = null; submitNew(anchor, ctx.textarea, ctx.root, true, closeQuoteComposer, null, begun); } },
        toPromptAction(function (ctx) { activeComposer = null; submitNew(anchor, ctx.textarea, ctx.root, true, closeQuoteComposer, { toPrompt: true }, begun); }),
      ].concat(editable ? [{
        label: 'To edit',
        key: 'e',
        shortcut: modKeyLabel('e'),
        title: 'Put what you typed into the message as an edit: it replaces the selection, or goes in at the click point',
        onClick: function (ctx) {
          const text = ctx.textarea.value;
          activeComposer = null;
          closeQuoteComposer();
          commitEdit.editFromComment(quoteRange, text, begun);
        },
      }] : []),
    });
    panel.appendChild(c.root);
    document.body.appendChild(panel);
    activeComposer = { root: panel, commit: function () {
      activeComposer = null;
      if (c.textarea.value.trim()) return submitNew(anchor, c.textarea, c.root, false, closeQuoteComposer, null, begun);
      closeQuoteComposer();
    }, send: function (opts) {
      activeComposer = null;
      if (c.textarea.value.trim() || store.threads.some(threadNeedsSend)) submitNew(anchor, c.textarea, c.root, true, closeQuoteComposer, opts, begun);
      else closeQuoteComposer();
    } };
    const r = quoteSel.rect;
    let top = r.bottom + 8, left = r.left;
    const pw = panel.offsetWidth || 340, ph = panel.offsetHeight || 150;
    if (left + pw > window.innerWidth) left = window.innerWidth - pw - 10;
    if (top + ph > window.innerHeight) top = Math.max(8, r.top - ph - 8);
    panel.style.left = Math.max(8, left) + 'px';
    panel.style.top = Math.max(8, top) + 'px';
    c.focus();
  }

  // side: the side of the row's line the node is about ('old' | 'new'). On a
  // narrow page a diff's cells are laid in one column, a change's by side and
  // then by row (review.py, render_split and the stylesheet's last block): the
  // node carries the row's side and place, and so follows its line there.
  function insertAfterRvRows(row, node, side) {
    if (side) node.setAttribute('data-side', side);
    const place = row.style && row.style.getPropertyValue('--o');
    if (place) node.style.setProperty('--o', place);
    // Insert below the row AND below any comment/compose rows already under it,
    // so multiple threads keep store order and the composer lands last.
    let ref = row;
    while (ref.nextSibling && ref.nextSibling.nodeType === 1
      && /\brv-(row|compose-row)\b/.test(ref.nextSibling.className || '')) ref = ref.nextSibling;
    row.parentNode.insertBefore(node, ref.nextSibling);
  }

  function closeComposer() {
    const c = document.querySelector('.rv-compose-row');
    if (c) c.remove();
    activeComposer = null;
  }

  // A compose/thread row spans whatever table it sits in: 4 cells in a split
  // diff, 2 in a :::code context block (one gutter, one code column).
  function rowCellCount(row) {
    return (row && row.children && row.children.length) || 4;
  }

  function openComposer(lnCell, seed, seedFrom) {
    closeComposer();
    const begun = Date.now();
    const sec = lnCell.closest('section[data-path]');
    if (!sec) return;
    const codeCell = lnCell.nextElementSibling; // <td class="code"> follows <td class="ln">
    const anchor = {
      path: sec.getAttribute('data-path'),
      side: lnCell.getAttribute('data-side'),
      line: lnCell.getAttribute('data-line'),
      snippet: (codeCell ? codeCell.textContent : '').trim(),
    };
    const row = lnCell.closest('tr');
    const tr = document.createElement('tr');
    tr.className = 'rv-compose-row'; // mount: inline diff-table row
    const td = document.createElement('td');
    td.colSpan = rowCellCount(row);
    const c = createComposer({
      anchorLabel: anchor.path + ':' + anchor.line + ' (' + anchor.side + ')',
      placeholder: 'Comment on this line…',
      seed: seed || '',
      seedFrom: seedFrom,
      onCancel: closeComposer,
      actions: [
        { label: 'Discard', onClick: closeComposer },
        { label: sendLabel(1), primary: true, title: 'Enter', onClick: function (ctx) { activeComposer = null; submitNew(anchor, ctx.textarea, ctx.root, true, closeComposer, null, begun); } },
        toPromptAction(function (ctx) { activeComposer = null; submitNew(anchor, ctx.textarea, ctx.root, true, closeComposer, { toPrompt: true }, begun); }),
      ],
    });
    td.appendChild(c.root);
    tr.appendChild(td);
    insertAfterRvRows(row, tr, anchor.side);
    activeComposer = { root: tr, commit: function () {
      activeComposer = null;
      if (c.textarea.value.trim()) return submitNew(anchor, c.textarea, c.root, false, closeComposer, null, begun);
      closeComposer();
    }, send: function (opts) {
      activeComposer = null;
      if (c.textarea.value.trim() || store.threads.some(threadNeedsSend)) submitNew(anchor, c.textarea, c.root, true, closeComposer, opts, begun);
      else closeComposer();
    } };
    c.focus();
  }

  function submitNew(anchor, ta, el, alsoSend, onClose, opts, startedAt) {
    const body = ta.value.trim();
    if (!body) {
      // An empty box is no comment, but Send keeps the "Send all (n)" the
      // label promised: close the box and flush the threads already pending.
      // Empty with nothing pending has nothing to do.
      if (alsoSend && store.threads.some(threadNeedsSend)) {
        if (onClose) onClose();
        sendThread('Sent to agent', opts);
      }
      return;
    }
    const btns = el.querySelectorAll('button');
    btns.forEach(function (b) { b.disabled = true; });
    return ipcRenderer.invoke('rv-add-thread', {
      commentsUrl: commentsUrl, anchor: anchor, body: body, unseen: unseenOn(anchorUnit(anchor), startedAt),
    }).then(function (res) {
      if (!res || !res.success) {
        toast((res && res.error) || 'Could not add comment');
        btns.forEach(function (b) { b.disabled = false; });
        if (alsoSend) sendFailed();
        return;
      }
      store = res.data;
      if (onClose) onClose();
      renderAndTrack(false);
      // The Send primary composes and pings the agent in one action. The
      // no-send commit stays silent: the card rendering in place is the
      // receipt, and a toast would land after the user has moved on.
      if (alsoSend) sendThread('Comment sent to agent', opts);
    });
  }

  // --- render threads ---
  let anchorRanges = []; // the quoted text of each open card on a selection, as a Range
  // Thread id -> the block placeRegionThread seated it under, rebuilt each
  // render: how a decision heading knows which threads are about it.
  let seatedAt = new Map();

  // --- what a message was begun before (unseen-replies.js) ---
  // A message names the threads on its block whose reply the reader had not
  // seen when they began it. Shown is when the page first drew the agent's
  // words (render); a store the page does not draw, while a composer is
  // open (load), shows nothing. Begun is when the composer or the edit
  // opened. On code the block is the line.
  const replyShown = createReplyShownClock();
  function lineUnit(a) { return 'line\n' + a.path + '\n' + a.side + '\n' + a.line; }
  function threadUnit(t) {
    const a = t.anchor || {};
    if (a.side) return lineUnit(a);
    return (commitEdit && commitEdit.decoratedBlockFor(t.id)) || seatedAt.get(t.id) || null;
  }
  // A new thread's: its line, or the block its quote will be seated under.
  function anchorUnit(a) {
    if (!a) return null;
    return a.side ? lineUnit(a) : findQuoteBlock(a.snippet, a.context);
  }
  function unseenOn(unit, startedAt, own) {
    if (!unit && !own) return [];
    return unseenReplies(store.threads, startedAt, replyShown, function (t) {
      return !!unit && threadUnit(t) === unit;
    }, own || null);
  }
  // A draft revised keeps what it was begun before, and adds what the
  // revision was.
  function revisedUnseen(threadId, unit, startedAt) {
    const t = store.threads.find(function (x) { return x.id === threadId; });
    const had = [];
    ((t && t.messages) || []).forEach(function (m) {
      if ((m.author || 'user') === 'user' && Array.isArray(m.unseen_replies)) had.push.apply(had, m.unseen_replies);
    });
    const now = unseenOn(unit || (t && threadUnit(t)), startedAt, threadId);
    return had.concat(now).filter(function (id, i, all) { return all.indexOf(id) === i; });
  }

  // --- change pulse: on an EXTERNAL refresh (rv-refresh = the agent wrote to the store),
  // briefly highlight just what changed vs the previous render — new messages (agent replies)
  // and threads newly answered — not the whole overlay. Content-keyed, so a card merely re-placed at a
  // new position doesn't flash. User-driven renders pass pulse=false: their own just-typed
  // comment shouldn't flash, and it becomes the baseline so it won't flash on the next refresh.
  // (This is the in-place path only; a full page reload starts prevState=null → no first-render
  // flash. Diff-line pulse on reload is the follow-up scope.)
  let prevState = null; // { msgKeys:Set, state:Map } from the last render, or null before the first
  let updateContent = [];
  let updatesTimer = 0;
  function captureUpdateContent() {
    const counts = new Map();
    updateContent = Array.from(document.querySelectorAll(
      'section[data-path] .md-render > *, td.code[data-side], #commit .commit-subject, #commit .commit-body p'
    )).map(function (el) {
      const section = el.closest('section[data-path]');
      const path = section ? (section.dataset.path || '').replace(/^\(note \d+\)$/, '(note)') : '(commit message)';
      const images = Array.from(el.querySelectorAll('img')).map(function (img) { return img.getAttribute('src'); });
      const base = JSON.stringify([path, el.tagName, el.dataset.side || '', normWS(el.textContent), images]);
      const n = counts.get(base) || 0;
      counts.set(base, n + 1);
      return { key: base + '\0' + n, el: el };
    });
  }
  function reportUpdatesSoon() {
    if (updatesTimer || !commentsUrl) return;
    // Long reviews can contain thousands of lines. Coalesce scrolling and
    // resize reports instead of sending a full snapshot every animation frame.
    updatesTimer = setTimeout(function () {
      updatesTimer = 0;
      const clip = { top: 0, left: 0, bottom: innerHeight, right: innerWidth };
      const shown = function (el) { return elementIsShown(el, clip); };
      const content = updateContent.map(function (item) { return { key: item.key, shown: shown(item.el) }; });
      const threads = [];
      ((store && store.threads) || []).forEach(function (t) {
        const sel = (window.CSS && CSS.escape) ? CSS.escape(String(t.id)) : t.id;
        const card = document.querySelector('.rv-thread[data-rv-tid="' + sel + '"]');
        const rows = card ? card.querySelectorAll('.rv-msg') : [];
        (t.messages || []).forEach(function (m, i) {
          if (m.author === 'agent') threads.push({ key: msgKey(t.id, m), shown: shown(rows[i]) });
        });
      });
      try {
        ipcRenderer.sendToHost('rv-updates', { review: commentsUrl, scope: 'content', items: content });
        if (prevState) ipcRenderer.sendToHost('rv-updates', { review: commentsUrl, scope: 'threads', items: threads });
      } catch {}
    }, 100);
  }

  function msgKey(tid, m) {
    return tid + ' ' + ((m && m.author) || 'user') + ' ' + ((m && m.ts) || '') + ' ' + ((m && m.body) || '');
  }
  function threadStateOf(threads) {
    const msgKeys = new Set(); const state = new Map();
    (threads || []).forEach(function (t) {
      state.set(t.id, threadIsAnswered(t) ? 'answered' : 'sent');
      (t.messages || []).forEach(function (m) { msgKeys.add(msgKey(t.id, m)); });
    });
    return { msgKeys: msgKeys, state: state };
  }
  function pulseEl(el) {
    if (!el) return;
    el.classList.remove('rv-pulse');
    void el.offsetWidth; // restart the animation if the node is already mid-pulse
    el.classList.add('rv-pulse');
    setTimeout(function () { el.classList.remove('rv-pulse'); }, 9300); // clear after the 3×3s cycles
  }
  // Pulse each thread's new message(s); if only its state changed, pulse the card. Cards carry
  // data-rv-tid and messages render in store order, so the index maps a message to its node.
  function applyPulses(before) {
    ((store && store.threads) || []).forEach(function (t) {
      const sel = (window.CSS && CSS.escape) ? CSS.escape(String(t.id)) : t.id;
      const card = document.querySelector('.rv-thread[data-rv-tid="' + sel + '"]');
      if (!card) return;
      const msgEls = card.querySelectorAll('.rv-msg');
      const msgs = t.messages || [];
      let pulsed = false;
      for (let i = 0; i < msgs.length; i++) {
        if (!before.msgKeys.has(msgKey(t.id, msgs[i])) && msgEls[i]) { pulseEl(msgEls[i]); pulsed = true; }
      }
      if (!pulsed) {
        const prev = before.state.get(t.id);
        if (prev !== undefined && prev !== (threadIsAnswered(t) ? 'answered' : 'sent')) pulseEl(card);
      }
    });
  }
  // Render, then (only when pulse && a prior render exists) highlight the delta. Always refresh
  // the baseline so the next refresh diffs against what is on screen now.
  // A reply the agent wrote with the way to the terminal: its row, as a
  // document's thread has (markdown-viewer.js, buildViaTerminal). Until the
  // thread's reference has reached the terminal the row says the passage is
  // coming and cannot be pressed; from then it is the way there
  // (agent-journal.js, passageToCome). What the window knows of its
  // terminal is sent here (rv-passages), and each row is drawn again by it.
  let terminalPassages = null;
  function paintVia(btn) {
    const said = btn._rvSaid;
    if (!said) return;
    const ref = said.thread.ref;
    const known = terminalPassages;
    const coming = !!ref && !!known && passageToCome(said.thread, said.msg, {
      workingSince: known.workingSince,
      arrivedAt: (known.arrived && known.arrived[ref]) || 0,
    });
    // Written only where it differs: this runs for every row whenever the
    // terminal prints a reference.
    const words = coming ? 'Coming in the terminal' : 'In the terminal';
    const title = !ref ? '' : coming ? 'anchor:' + ref + ' is not in the terminal yet' : 'Show anchor:' + ref + ' in the terminal';
    if (btn.textContent !== words) btn.textContent = words;
    if (btn.title !== title) btn.title = title;
    if (btn.disabled !== (coming || !ref)) btn.disabled = coming || !ref;
    btn.classList.toggle('rv-via-waiting', coming);
  }

  let wantThread = '';
  function showWantedThread() {
    if (!wantThread || !store) return;
    const id = wantThread;
    const sel = (window.CSS && CSS.escape) ? CSS.escape(id) : id;
    if (!((store.threads) || []).some(function (t) { return String(t.id) === id; })) return;
    wantThread = '';
    if (!openedByHand({ id: id })) { openByHand(id); render(); }
    const card = document.querySelector('.rv-thread[data-rv-tid="' + sel + '"]');
    if (!card) return;
    // The reader's place kept across a change of view (web-viewer.js,
    // KEEP_PLACE) gives way to the card.
    document.documentElement.dataset.rvPlaceGiven = String(Date.now());
    card.scrollIntoView({ block: 'center' });
    pulseEl(card);
    // A page brought up for it is still taking its width (the three
    // columns, the band coming back): it is centred again as it settles.
    const recentre = function () {
      requestAnimationFrame(function () { if (card.isConnected) card.scrollIntoView({ block: 'center' }); });
    };
    window.addEventListener('resize', recentre);
    setTimeout(function () { window.removeEventListener('resize', recentre); }, 1500);
    try { ipcRenderer.sendToHost('rv-thread-shown', id); } catch {}
  }
  function renderAndTrack(pulse) {
    const before = prevState;
    render();
    if (pulse && before) applyPulses(before);
    prevState = threadStateOf((store && store.threads) || []);
    reportUpdatesSoon();
    reportPending();
    // The cards are drawn again with every read of the store, and a press on
    // the host's bar brings one (the window's focus): what the press went to
    // keeps its pulse.
    if (stepped && Date.now() - stepped.at < 2500) {
      const item = waitingItems().placed.find(function (x) { return x.key === stepped.key; });
      if (item) pulseEl(item.el);
    }
    showWantedThread();
  }

  // --- what is the reader's to act on, for the bar of the three columns ---
  // In the page each is a circle on a heading or a card under its line, and
  // most of a long review is off screen: the host's bar keeps the count in
  // sight and steps through it, as a document's view does (markdown-viewer.js,
  // syncWaiting). Two kinds, in the page's order: a decision not
  // confirmed, and a thread holding words no Send has taken (what sendLabel
  // counts), said by what it is. What the agent asks is in the terminal.
  function waitingItems() {
    const items = [];
    document.querySelectorAll('.md-render :is(h1,h2,h3,h4,h5,h6).rv-decision-live.rv-decision-unconfirmed').forEach(function (h) {
      items.push({ kind: 'confirm', key: 'decision ' + (h.id || normWS(h.textContent)), el: h });
    });
    ((store && store.threads) || []).forEach(function (t) {
      if (!threadNeedsSend(t)) return;
      const sel = (window.CSS && CSS.escape) ? CSS.escape(String(t.id)) : t.id;
      const card = document.querySelector('.rv-thread[data-rv-tid="' + sel + '"]');
      // A confirm not sent yet is its heading's tick, with no card of its own.
      const at = card || seatedAt.get(t.id) || null;
      items.push({ kind: kindOfWaiting(t), can: canTakeBack(t), key: 'thread ' + t.id, el: at && at.isConnected ? at : null });
    });
    const placed = items.filter(function (item) { return !!item.el; });
    placed.sort(function (a, b) {
      if (a.el === b.el) return 0;
      return (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1;
    });
    return { all: items, placed: placed };
  }
  // Words in an open composer, which a Send from outside takes with the
  // rest (sendAllFromHost) though they are in no thread yet.
  function composingNow() {
    const open = composerOpenNow();
    const box = open && open.root.querySelector('textarea');
    return !!(box && box.value.trim());
  }
  function composerOpenNow() {
    return activeComposer && activeComposer.root && document.body.contains(activeComposer.root) ? activeComposer : null;
  }
  // Words not in the count that the bar's Discard would take back with it: the
  // host asks before it takes back more than one. Said again when it changes.
  let writingSaid = 0;
  function writingNow() { return composingNow() || (commitEdit && commitEdit.isEditing()) ? 1 : 0; }
  ['input', 'click', 'keydown'].forEach(function (type) {
    document.addEventListener(type, function () {
      setTimeout(function () { if (writingNow() !== writingSaid) reportPending(); }, 0);
    }, true);
  });
  function reportPending() {
    if (!commentsUrl) return;
    writingSaid = writingNow();
    const counts = { confirm: 0, confirmed: 0, comments: 0, edits: 0, replies: 0, can: 0, writing: writingSaid };
    waitingItems().all.forEach(function (item) { counts[item.kind] += 1; if (item.can) counts.can += 1; });
    try { ipcRenderer.sendToHost('rv-pending', Object.assign({ review: commentsUrl }, counts)); } catch {}
  }
  // The count's press: the next one after the one last shown, round and
  // round, put in the middle of the page and pulsed. The host is told how
  // many come after it (-1: none wait), and goes on to the comments waiting
  // on the terminal beside the page. What was shown is remembered by what it
  // is and not by its element, which every read of the store draws again;
  // dealt with since, the one that has its place is next.
  let stepped = null; // { key, index, at }
  function stepWaiting() {
    const placed = waitingItems().placed;
    if (!placed.length) { stepped = null; try { ipcRenderer.sendToHost('rv-stepped', -1); } catch {} return; }
    let next = 0;
    if (stepped) {
      const at = placed.findIndex(function (item) { return item.key === stepped.key; });
      next = at >= 0 ? (at + 1) % placed.length : (stepped.index < placed.length ? stepped.index : 0);
    }
    const item = placed[next];
    stepped = { key: item.key, index: next, at: Date.now() };
    try { item.el.scrollIntoView({ block: 'center' }); } catch {}
    pulseEl(item.el);
    try { ipcRenderer.sendToHost('rv-stepped', placed.length - 1 - next); } catch {}
  }
  // The bar's Send is the page's Send all, with the terminal's comments in
  // the same message (opts.lead). An open composer goes as its own Send
  // would, its words with the rest.
  // An open edit of the commit message goes first, as its own Enter would.
  // The host is told at once whether the page sends ('rv-send-started'),
  // and how it went after ('rv-sent' or 'rv-send-failed'); nothing to send,
  // it sends the terminal's alone.
  function sendAllFromHost(opts) {
    const options = { toPrompt: !!(opts && opts.toPrompt) };
    const editing = !!(commitEdit && commitEdit.isEditing());
    const open = composerOpenNow();
    const composing = !!(open && typeof open.send === 'function' && composingNow());
    const waiting = store.threads.some(threadNeedsSend);
    if (!editing && !composing && !waiting) { sendNothing(); return; }
    try { ipcRenderer.sendToHost('rv-send-started'); } catch {}
    if (editing) commitEdit.send(options);
    else if (composing) open.send(options);
    else sendThread('Sent to agent', options);
  }
  // The bar's Discard: every word of the page's no Send has taken, those in an
  // open composer or edit with them.
  function discardAllFromHost() {
    closeQuoteComposer();
    closeComposer();
    document.querySelectorAll('.rv-replybox').forEach(function (box) { box.remove(); });
    if (commitEdit) commitEdit.drop();
    ipcRenderer.invoke('rv-discard-unsent', { commentsUrl: commentsUrl }).then(function (res) {
      if (!res || !res.success) { toast((res && res.error) || 'Could not discard'); return; }
      store = res.data;
      renderAndTrack(false);
    });
  }

  // A Send that did not go (the store refused the words, or there was
  // nothing to send after all): the host stops waiting on it.
  function sendFailed() { try { ipcRenderer.sendToHost('rv-send-failed', {}); } catch {} }
  function sendNothing() { try { ipcRenderer.sendToHost('rv-send-failed', { nothing: true }); } catch {} }

  // Every Send asks the host first for the comments waiting on the terminal
  // beside the page (the three columns), which go in the same message before
  // the review's pointer, as a Send beside a document takes them
  // (renderer.js, submitMarkdownThreadsWithTerminal). The host answers at
  // once; with no answer in time the Send goes without them, and they wait.
  let leadAsked = 0;
  const leadWaits = new Map();
  function askLead() {
    return new Promise(function (resolve) {
      const token = ++leadAsked;
      leadWaits.set(token, resolve);
      try { ipcRenderer.sendToHost('rv-want-lead', token); } catch { leadWaits.delete(token); resolve(null); return; }
      setTimeout(function () { if (leadWaits.has(token)) { leadWaits.delete(token); resolve(null); } }, 500);
    });
  }
  function leadArrived(said) {
    const resolve = said && leadWaits.get(said.token);
    if (!resolve) return;
    leadWaits.delete(said.token);
    resolve(said.lead ? { lead: String(said.lead), count: Number(said.count) || 0 } : null);
  }

  // Writing — a comment, a reply, the commit message — tells the host, whose
  // band holds the agent's content back until the user stops (viewer-band.js).
  const isWritingTarget = function (el) { return !!el && (el.tagName === 'TEXTAREA' || el.isContentEditable); };
  document.addEventListener('focusin', function (e) {
    if (isWritingTarget(e.target)) { try { ipcRenderer.sendToHost('rv-writing', true); } catch {} }
  }, true);
  document.addEventListener('focusout', function (e) {
    if (isWritingTarget(e.target) && !isWritingTarget(e.relatedTarget)) {
      try { ipcRenderer.sendToHost('rv-writing', false); } catch {}
    }
  }, true);

  // --- diff-line pulse (scope 1): on an auto-refresh RELOAD, briefly highlight the new-side
  // lines the agent just added, vs the previous render. The reload wipes this guest, so the
  // prior render's key set lives in the HOST (rv-diff-baseline is a get-and-set keyed by the
  // review). A null prior = first render for this review -> baseline only, no flash. Content-
  // keyed by (path, line text), so renumbering / position drift never pulses.
  // A markdown file's card has no lines: there a block git changed pulses when
  // its text, as the file reads, is new. It runs before the store's edits mark
  // the page, so a block's marks are git's alone.
  const MD_DELTA_BLOCKS = 'p, h1, h2, h3, h4, h5, h6, li, pre, td, th';
  function pulseDiffDelta() {
    const items = [];
    document.querySelectorAll('section[data-path]').forEach(function (sec) {
      const path = sec.getAttribute('data-path') || '';
      sec.querySelectorAll('td.code.add[data-side="new"]').forEach(function (cell) {
        items.push({ key: path + ' ' + normWS(cell.textContent), el: cell });
      });
      if (!sec.classList.contains('file')) return;
      sec.querySelectorAll('.md-render').forEach(function (run) {
        if (run.closest('section[data-path]') !== sec) return; // a note beside a :::code slice
        run.querySelectorAll(MD_DELTA_BLOCKS).forEach(function (block) {
          if (block.querySelector(MD_DELTA_BLOCKS) || !block.querySelector('del, ins')) return;
          const text = normWS(newSideText(block));
          if (text) items.push({ key: path + ' md ' + text, el: block });
        });
      });
    });
    ipcRenderer.invoke('rv-diff-baseline', { reviewId: commentsUrl, keys: items.map(function (i) { return i.key; }) })
      .then(function (prior) {
        if (!prior) return; // first render for this review → baseline only, no pulse
        const seen = new Set(prior);
        items.forEach(function (i) { if (!seen.has(i.key)) pulseEl(i.el); });
      }).catch(function () {});
  }

  function render() {
    replyShown.note(store);
    document.querySelectorAll('.rv-row, .rv-filehdr-thread, .rv-quote-thread').forEach(function (e) { e.remove(); });
    anchorRanges = [];
    seatedAt = new Map();
    const threads = (store && store.threads) || [];
    // Unresolved commit-message edits re-strike their block in place (the marks
    // ARE the edit); their cards then skip the redundant diff body.
    if (commitEdit) commitEdit.decorateEditThreads(threads);
    for (let i = 0; i < threads.length; i++) placeThread(threads[i]);
    highlightRanges('cu-anchor', anchorRanges); // an open card's quoted text, never a whole block
    decorateDecisions();
  }

  function placeThread(t) {
    const a = t.anchor || {};
    // Region/quote anchor (prose / commit message / md preview, no side): placed
    // by its SNIPPET, page-wide and independent of any stored "(note N)" path, so
    // it survives prose being re-ordered/renumbered across a re-render.
    if (!a.side) { placeRegionThread(t); return; }
    // Code anchor: locate the file section, then the specific line.
    if (!a.path) return;
    const key = (window.CSS && CSS.escape) ? CSS.escape(a.path) : a.path;
    // A file can appear in several blocks — two :::diff ranges, or a :::diff plus
    // a :::code context block — each its own section with the same data-path.
    // The line lives in one of them, so search them all; the first section is
    // only the fallback home for a thread whose line is gone.
    const secs = document.querySelectorAll('section[data-path="' + key + '"]');
    if (!secs.length) return;
    let sec = secs[0];
    let row = null;
    if (t.anchor_status !== 'lost' && a.line != null && a.side) {
      for (let i = 0; i < secs.length && !row; i++) {
        const cell = secs[i].querySelector('[data-side="' + a.side + '"][data-line="' + a.line + '"]');
        if (cell) { row = cell.closest('tr'); sec = secs[i]; }
      }
    }
    // The line's text now, while the thread has its line: what its messages'
    // quotes are weighed against (threadCard).
    const card = threadCard(t, false, row ? normWS(a.snippet) : '');
    if (row && row.parentNode) {
      const tr = document.createElement('tr');
      tr.className = 'rv-row';
      const td = document.createElement('td');
      td.colSpan = rowCellCount(row);
      td.appendChild(card);
      tr.appendChild(td);
      insertAfterRvRows(row, tr, a.side);
    } else {
      const box = document.createElement('div');
      box.className = 'rv-filehdr-thread';
      box.appendChild(card);
      const h2 = sec.querySelector('h2');
      if (h2 && h2.parentNode) h2.parentNode.insertBefore(box, h2.nextSibling);
      else sec.appendChild(box);
    }
  }

  // Place a region/quote thread next to the block that holds its quote, located
  // page-wide by snippet. If the quote is gone (lost) or spans blocks, fall back
  // to the agent's heading, then the stored section, then main — never dropped.
  function placeRegionThread(t) {
    const a = t.anchor || {};
    // A decorated commit-edit thread sits under its marked block — the marks
    // carry the diff, so the card passes hasHighlight and drops its quote.
    const decoratedBlock = commitEdit ? commitEdit.decoratedBlockFor(t.id) : null;
    if (decoratedBlock && decoratedBlock.parentNode) {
      const dbox = document.createElement('div');
      dbox.className = 'rv-quote-thread';
      dbox.appendChild(threadCard(t, true, null));
      decoratedBlock.parentNode.insertBefore(dbox, decoratedBlock.nextSibling);
      return;
    }
    const block = t.anchor_status === 'lost' ? null : findQuoteBlock(a.snippet, a.context);
    // The readback is a document's (markdown-viewer.js, createThreadAnchorRanges):
    // a selection's quoted text is marked while its card is open. A whole-block
    // comment or edit gets none, as its card already sits under the block it
    // means; a mark over the block would hide the words another thread there
    // was about. A folded row marks nothing.
    const range = block && !a.wholeBlock ? rangeOfText(block, a.snippet) : null;
    const box = document.createElement('div');
    box.className = 'rv-quote-thread';
    // Seated under its block, or its words marked: the card needs no quote.
    const card = threadCard(t, a.wholeBlock ? !!block : !!range, block ? normWS(block.textContent) : '');
    box.appendChild(card);
    if (block && block.parentNode) {
      // A tick needs no highlight: its heading's own mark already shows it.
      if (range && !confirmOnly(t) && !card.classList.contains('rv-collapsed')) anchorRanges.push(range);
      seatedAt.set(t.id, block);
      block.parentNode.insertBefore(box, block.nextSibling);
      return;
    }
    const fb = regionFallbackTarget(a);
    if (fb && fb.parentNode) fb.parentNode.insertBefore(box, fb.nextSibling);
    else (document.querySelector('main') || document.body).appendChild(box);
  }

  // The innermost rendered block, anywhere in the page's prose / commit message,
  // whose text contains the quote — skipping our own overlay cards (whose quoted
  // text would otherwise match). No match when the selection spans blocks.
  function findQuoteBlock(snippet, context) {
    const snip = normWS(snippet);
    if (!snip) return null;
    const ctx = normWS(context || '');
    const blocks = [];
    document.querySelectorAll('.md-render, #commit').forEach(function (root) {
      root.querySelectorAll('p,li,h1,h2,h3,h4,h5,h6,pre,blockquote,td,.commit-subject').forEach(function (b) {
        if (b.closest('.rv-thread, .rv-quote-thread, .rv-filehdr-thread, .rv-row, .rv-compose-row, .rv-quote-compose, .cu-composer, .rv-replybox')) return;
        blocks.push(b);
      });
    });
    // A block's text as shown, and as the file now reads: a card's edit
    // quotes the latter (review-commit-edit.js, anchorFor).
    function readsAs(b, text) {
      return normWS(b.textContent).indexOf(text) !== -1
        || (!!b.querySelector('del') && normWS(newSideText(b)).indexOf(text) !== -1);
    }
    function innermost(filter) {
      const m = blocks.filter(filter);
      for (let i = 0; i < m.length; i++) {
        const b = m[i];
        if (!m.some(function (o) { return o !== b && b.contains(o); })) return b;
      }
      return m[0] || null;
    }
    // Context-first: the enclosing unit is long/unique, so find the block holding
    // it (with the snippet inside) — disambiguates a short or repeated snippet.
    // Falls back to snippet-only when no context was stored.
    if (ctx) {
      const byCtx = innermost(function (b) {
        const txt = normWS(b.textContent);
        return txt.indexOf(ctx) !== -1 && txt.indexOf(snip) !== -1;
      });
      if (byCtx) return byCtx;
    }
    return innermost(function (b) { return readsAs(b, snip); });
  }

  // Where to put a region thread whose quote is no longer on the page: the
  // agent's heading if it still exists, else the stored section's first heading.
  function regionFallbackTarget(a) {
    if (a.heading) {
      const heads = document.querySelectorAll('.md-render h1,.md-render h2,.md-render h3,.md-render h4,.md-render h5,.md-render h6,#commit h2');
      for (let i = 0; i < heads.length; i++) if (normWS(heads[i].textContent) === normWS(a.heading)) return heads[i];
    }
    if (a.path) {
      const key = (window.CSS && CSS.escape) ? CSS.escape(a.path) : a.path;
      const sec = document.querySelector('section[data-path="' + key + '"]');
      if (sec) return sec.querySelector('h1,h2,h3,h4,h5,h6') || sec.firstElementChild;
    }
    return null;
  }

  // A collapsed row's one-line handle on a thread: its first user comment, or
  // with `latest` (a thread awaiting the agent) the user's latest, what the
  // agent is at work on (markdown-viewer.js fillThreadHook). An edit thread's
  // raw body is an [Edit] envelope — read as the suggested NEW text (text +
  // insertions), which is how the user thinks of their edit.
  function threadGist(t, fallback, latest) {
    const mine = (t.messages || []).filter(function (m) { return (m.author || 'user') === 'user'; });
    const said = (latest ? mine[mine.length - 1] : mine[0]) || (t.messages || [])[0];
    const parsed = said && (said.author || 'user') === 'user' ? parseEditEnvelope(said.body) : null;
    let raw;
    if (isConfirmMessage(said)) {
      raw = 'Confirmed';
    } else if (parsed && parsed.kind === 'merged') {
      raw = 'Edit: ' + normWS(parsed.segments
        .filter(function (s) { return s.kind !== 'del'; })
        .map(function (s) { return s.text; }).join(''));
    } else {
      raw = normWS((said && said.body) || '') || fallback;
    }
    return raw.length > 160 ? raw.slice(0, 159) + '…' : raw;
  }

  // A message's quote, above it in its card (threadCard): the words gone
  // since struck, three lines until clicked open.
  function messageQuote(t, i, quote, now, code) {
    const open = openQuotes.has(t.id + ':' + i);
    return '<div class="rv-mquote' + (code ? ' rv-mquote-code' : '') + (open ? ' open' : '')
      + '" data-rv-quote="' + i + '">'
      + quoteRuns(quote, now).map(function (r) { return r.gone ? '<del>' + esc(r.text) + '</del>' : esc(r.text); }).join('')
      + '</div>';
  }

  // `now` is the text the thread marks now: its line, or the block that holds
  // its quote; '' when its quote is not on the page, null when the card does
  // not say (a pending edit marked in its block, whose marks are the text).
  function threadCard(t, hasHighlight, now) {
    const a = t.anchor || {};
    const isRegion = !a.side;
    const div = document.createElement('div');
    const answered = threadIsAnswered(t);
    div.className = 'rv-thread rv-' + (answered ? 'answered' : 'sent');
    if (t.id != null) div.setAttribute('data-rv-tid', t.id); // lets applyPulses find this card
    // An edit thread's first message is an [Edit] envelope (commit-message
    // editing) — rendered as a del/ins diff, or elided entirely when the marks
    // are already struck into the commit block above the card.
    const firstMsg = (t.messages || [])[0];
    const editParsed = firstMsg && (firstMsg.author || 'user') === 'user'
      ? parseEditEnvelope(firstMsg.body) : null;
    const editDecorated = !!(editParsed && commitEdit && commitEdit.decoratedBlockFor(t.id));
    const lost = t.anchor_status === 'lost'
      ? '<div class="rv-lost">↳ ' + (isRegion ? 'quoted text is no longer on the page'
          : ('original ' + esc(a.path) + ':' + esc(a.line) + ' — code changed')) + '</div>' : '';
    const moved = t.anchor_status === 'moved'
      ? '<div class="rv-moved">↻ re-anchored to the current line</div>' : '';
    // What a message of yours was about, where the code or prose has changed
    // since (thread-quote.js). An edit's own before and after says it for the
    // edit, and a decision's tick is about no words.
    const skip = new Set();
    (t.messages || []).forEach(function (m, i) { if ((i === 0 && editParsed) || isConfirmMessage(m)) skip.add(i); });
    const quotes = now == null ? new Map() : quotesToShow(t.messages, now, { skip: skip });
    // The in-place highlight + the card sitting right under its block already show
    // what this is about, so the repeated quote is redundant while anchored — keep
    // it only when there's no highlight (anchor lost / unplaceable), where it's the
    // only handle on what was commented on. An edit's diff body carries its own
    // original text, so it never needs the quote, and a message's own quote
    // above says it better.
    const quote = (isRegion && a.snippet && !hasHighlight && !editParsed && !quotes.size)
      ? '<blockquote class="rv-qtext">' + esc(a.snippet) + '</blockquote>' : '';
    const msgs = (t.messages || []).map(function (m, i) {
      if (i === 0 && editParsed) {
        return '<div class="rv-msg rv-user rv-edit-body" data-rv-edit-slot="1"><span class="rv-who">You</span></div>';
      }
      if (isConfirmMessage(m)) {
        return '<div class="rv-msg rv-user rv-confirm-msg"><span class="rv-who">You</span>'
          + '<span class="rv-confirm-word">✓ confirmed</span></div>';
      }
      // What the agent said in the terminal: a row that leads to it, under
      // the thread's reference (as a document's thread has,
      // markdown-viewer.js buildViaTerminal).
      // What it says and whether it can be pressed is paintVia's.
      const via = m.author === 'agent' && m.via === 'terminal'
        ? '<button type="button" class="rv-via" data-act="via" data-rv-msg="' + i + '"></button>'
        : '';
      if (via && !String(m.body || '').trim()) {
        return '<div class="rv-msg rv-agent rv-via-msg"><span class="rv-who">Agent</span>' + via + '</div>';
      }
      return '<div class="rv-msg rv-' + (m.author || 'user') + '">'
        + (quotes.has(i) ? messageQuote(t, i, quotes.get(i), now, !isRegion) : '')
        + '<span class="rv-who">'
        + (m.author === 'agent' ? 'Agent' : 'You') + '</span>' + esc(m.body) + (via ? ' ' + via : '') + '</div>';
    }).join('');
    const last = (t.messages || [])[(t.messages || []).length - 1];
    // Answered threads collapse to a single disclosure line — the first
    // comment — so threads the agent has answered stop crowding out the
    // others. Click to expand (openedAt: until the next send).
    //
    // EXCEPT the answer you have not read yet. A code thread commonly runs
    // several turns, and the card sits beside the very lines it is about, so
    // the answer is what you came back for — folding it the moment it
    // arrives hides the payload. It keeps its card until your NEXT send, then
    // folds: the wave rule the awaiting cards already follow, one wave later.
    // No send this session folds everything, since nothing was answered while
    // you were watching. Set membership against the last send's snapshot —
    // "was it already answered when I last handed work over?" A click on the
    // card still folds it by hand any time (below).
    // A decision's confirm has nothing to read in its answer: the package
    // records it, and the agent's reply only acknowledges it.
    const answeredWord = (t.messages || []).filter(function (m) { return (m.author || 'user') === 'user'; }).pop();
    // An answer that came while the user was here, with no send this
    // session, is unread too: one to a correction typed in the terminal,
    // or to a send from before a relaunch.
    const answer = (t.messages || []).filter(function (m) { return m.author === 'agent'; }).pop();
    const arrivedHere = !!answer && Number.isFinite(answer.ts) && sessionStart > 0 && answer.ts > sessionStart;
    const answeredUnread = answered && (!!sessionFirstTurn || arrivedHere) && !answeredAtSend.has(t.id)
      && !foldedByHand(t, 'answered') && !isConfirmMessage(answeredWord);
    // Words of the user's still to send keep the card open, answered or not:
    // a follow-up typed, or a decision's confirm that joined the thread.
    if (answered && !openedByHand(t) && !answeredUnread && !threadNeedsSend(t)) {
      div.classList.add('rv-collapsed');
      div.innerHTML = '<button class="rv-resolved-head" title="Show thread">'
        + esc(threadGist(t, '(answered)')) + '</button>';
      div.querySelector('.rv-resolved-head').onclick = function () {
        openByHand(t.id); renderAndTrack(false);
      };
      return div;
    }
    // The state ladder, md's model in diff-native form. Loud amber card = your
    // move (or your unsent words). A thread awaiting the agent recedes: the
    // CURRENT wave — covered by the latest send — keeps its dimmed card, since
    // in a diff the card beside the code is the context you just sent; an
    // EARLIER wave is old context and folds to a one-line row (click to read
    // back), the way md's waiting rows rest. Recency does the tidying.
    // Awaiting the agent: its reply has not come after the user's sent words
    // (agent-journal.js). The agent replies last, after its commit
    // (contract.md).
    const userLast = !!last && (last.author || 'user') === 'user';
    const needsSend = threadNeedsSend(t);
    const waiting = !answered && !needsSend;
    // Covered by a send older than the latest one: old context, folds to a
    // line, unless the agent has explained itself there since. Any waiting
    // card folds to the same line by hand.
    const sentTurn = handedTurn(t);
    const earlierWave = sentTurn > 0 && sentTurn < storeTurn();
    if (waiting && (foldedByHand(t, 'waiting') || (userLast && earlierWave && !openedByHand(t)))) {
      div.classList.add('rv-collapsed', 'rv-waiting');
      div.innerHTML = '<button class="rv-waiting-head" title="Sent — awaiting agent. Click to open">'
        + '<span class="rv-waiting-tag">sent</span>' + esc(threadGist(t, '(sent)', true)) + '</button>';
      div.querySelector('.rv-waiting-head').onclick = function () { openByHand(t.id); renderAndTrack(false); };
      return div;
    }
    if (waiting) div.classList.add('rv-waiting');
    // Comment is a follow-up, which sends the thread back to the agent
    // (contract.md); there is no Resolve or Reopen. A thread carries Send only while it holds user
    // words the agent was never pinged about (its last message is the user's and
    // newer than the sent boundary): moving away from a composer commits the
    // comment to the store with no composer left, so the card must offer the
    // ping. Once covered by a send it rests as "awaiting agent" — the md
    // viewer's model. A follow-up moves past the boundary and brings Send
    // back.
    // Discard is the way back out of a comment you did not mean to leave:
    // click-away commits to the store with no composer left behind, so the
    // card has to carry the undo — there is no empty-the-box delete here the
    // way md has one. It lives only while the thread is wholly yours and
    // wholly un-sent; once a send covers it the thread seals (awaiting) and a
    // follow-up is the vehicle. A pending commit-message edit is the same
    // thread in the same window, worded for the marks up in the commit block.
    // Of a thread the agent has, a follow-up not sent yet can go too.
    const discardable = threadWhollyUnsent(t);
    const unsentReply = needsSend && !discardable && canTakeBack(t);
    // Before the first send this is still a draft, even though click-away has
    // parked it in the store. Reopen that draft for revision; after send, the
    // same action becomes a follow-up because conversation is append-only.
    // A confirm is a tick, not text to revise: its thread adds words instead.
    const hasConfirm = (t.messages || []).some(isConfirmMessage);
    const editable = discardable && !editParsed && !hasConfirm;
    div.innerHTML = lost + moved + quote + msgs
      + '<div class="rv-thread-actions">'
      + '<button class="rv-link" data-act="' + (editable ? 'edit' : 'comment') + '">' + (editable ? 'Edit' : 'Comment') + '</button>'
      + (needsSend ? '<button class="rv-link" data-act="send">' + esc(sendLabel(0)) + '</button>' : '')
      + (needsSend ? '<button class="rv-link" data-act="toprompt" title="' + esc(toPromptAction(function(){}).title) + '">To prompt</button>' : '')
      + (discardable || unsentReply ? '<button class="rv-link" data-act="discard">' + (editParsed && !unsentReply ? 'Discard edit' : 'Discard') + '</button>' : '')
      + (waiting ? '<span class="rv-awaiting">sent — awaiting agent</span>' : '')
      + '</div>';
    const slot = div.querySelector('[data-rv-edit-slot]');
    if (slot) {
      if (editDecorated) {
        const note = document.createElement('span');
        note.className = 'rv-edit-inplace';
        // On the commit message, or on a file's card, where it says which.
        const onFile = t.anchor && t.anchor.path && t.anchor.path !== '(commit message)';
        note.textContent = 'suggested edit — marked in ' + (onFile ? t.anchor.path : 'the commit message') + ' above';
        slot.appendChild(note);
      } else {
        slot.appendChild(buildEnvelopeDiffNode(editParsed));
      }
    }
    const commentBtn = div.querySelector('[data-act=comment]');
    if (commentBtn) commentBtn.onclick = function () { openReply(div, t.id); };
    // A quote past its three lines opens on a click, and closes again; a
    // click on one that fits folds the card, as anywhere on it.
    div.querySelectorAll('[data-rv-quote]').forEach(function (el) {
      el.addEventListener('click', function (e) {
        const open = el.classList.contains('open');
        if (!open && el.scrollHeight <= el.clientHeight + 1) return;
        const sel = window.getSelection && window.getSelection();
        if (sel && sel.rangeCount && !sel.isCollapsed) return;
        e.preventDefault(); e.stopPropagation();
        const key = t.id + ':' + el.dataset.rvQuote;
        if (open) openQuotes.delete(key); else openQuotes.add(key);
        el.classList.toggle('open', !open);
      });
    });
    div.querySelectorAll('[data-act=via]').forEach(function (btn) {
      btn._rvSaid = { thread: t, msg: (t.messages || [])[Number(btn.dataset.rvMsg)] };
      paintVia(btn);
      btn.addEventListener('mousedown', function (e) { e.stopPropagation(); });
      btn.onclick = function (e) {
        e.preventDefault(); e.stopPropagation();
        if (!t.ref || btn.disabled) return;
        try { ipcRenderer.sendToHost('rv-reveal-ref', t.ref, t.id); } catch {}
      };
    });
    const editBtn = div.querySelector('[data-act=edit]');
    if (editBtn) editBtn.onclick = function () { openPendingEdit(div, t); };
    const sendBtn = div.querySelector('[data-act=send]');
    if (sendBtn) sendBtn.onclick = function () { sendThread('Sent to agent'); };
    const toPromptBtn = div.querySelector('[data-act=toprompt]');
    if (toPromptBtn) toPromptBtn.onclick = function () { sendThread(null, { toPrompt: true }); };
    const discardBtn = div.querySelector('[data-act=discard]');
    if (discardBtn) discardBtn.onclick = function () { discardThread(t.id, unsentReply ? 'Reply' : editParsed ? 'Edit' : confirmOnly(t) ? 'Confirm' : 'Comment'); };
    // An answered or waiting card folds to its row on a click anywhere on
    // it, as a document's card does (markdown-viewer.js buildThreadCard):
    // the row opens on a click, and the card closes the same way, from
    // wherever in a tall card the reader is. A card holding words still to
    // send does not fold, as its Send is the reader's next move. Buttons, a
    // link and the reply box keep their clicks, a drag that selects is
    // reading, and a click that closes this card's open reply only closes it.
    // The page's own click still runs: the press disarms a block as any
    // click away from it does.
    if (answered || waiting) {
      div.classList.add('rv-foldable');
      // Pointer events come before the mouse's, so this sees the reply box
      // before the press away from it commits it (bindSelection).
      div.addEventListener('pointerdown', function () { div._rvHadReply = !!div.querySelector('.rv-replybox'); });
      div.addEventListener('click', function (e) {
        if (e.button !== 0) return;
        if (e.target.closest && e.target.closest('button, a[href], textarea, input, .rv-replybox')) return;
        const sel = window.getSelection && window.getSelection();
        if (sel && sel.rangeCount && !sel.isCollapsed) return;
        if (div._rvHadReply || div.querySelector('.rv-replybox')) return;
        openedAt.delete(t.id);
        foldedAt.set(t.id, { state: answered ? 'answered' : 'waiting', users: userWords(t) });
        renderAndTrack(false);
      });
    }
    return div;
  }

  // --- decision headings: the circle is the one-click confirm (decision-confirm.js) ---
  // review.py draws the authored state with a CSS glyph; on a live review the
  // glyph moves onto an empty button in the same box, so the heading's text,
  // anchors and geometry stay what review.py made. Shown state = the authored
  // marker, or confirmed while a confirm of yours waits on the agent. The ○
  // confirms; your own un-sent ✓ takes it back; every other mark is a record.
  let decisionBusy = false;

  function decorateDecisions() {
    const heads = document.querySelectorAll('.md-render :is(h1,h2,h3,h4,h5,h6).rv-decision');
    heads.forEach(function (h) {
      if (!h.dataset.rvAuthored) {
        h.dataset.rvAuthored = h.classList.contains('rv-decision-confirmed') ? 'confirmed' : 'unconfirmed';
      }
      let mark = h.querySelector(':scope > .rv-decision-mark');
      if (!mark) {
        mark = document.createElement('button');
        mark.type = 'button';
        mark.className = 'rv-decision-mark';
        mark.addEventListener('mousedown', function (e) { e.preventDefault(); }); // no focus ring or selection on click
        mark.addEventListener('click', onDecisionMark);
        h.insertBefore(mark, h.firstChild);
        h.classList.add('rv-decision-live');
      }
      let pending = null;
      threadsSeatedAt(h).forEach(function (t) {
        const m = pendingConfirm(t);
        if (m) pending = { threadId: t.id, msg: m };
      });
      const state = pending || h.dataset.rvAuthored === 'confirmed' ? 'confirmed' : 'unconfirmed';
      showDecisionState(h, state);
      const act = state === 'unconfirmed' ? 'confirm'
        : (pending && !Number.isFinite(pending.msg.turn)) ? 'retract' : '';
      mark.dataset.act = act;
      mark.dataset.threadId = act === 'retract' ? pending.threadId : '';
      mark.disabled = !act;
      mark.title = act === 'confirm' ? 'Confirm' : act === 'retract' ? 'Take back' : '';
      mark.setAttribute('aria-label', act === 'confirm' ? 'Confirm decision'
        : act === 'retract' ? 'Take back confirmation' : 'Confirmed');
    });
  }

  // A thread that is nothing but the user's tick.
  function confirmOnly(t) {
    const msgs = t.messages || [];
    return msgs.length > 0 && msgs.every(isConfirmMessage);
  }

  function threadsSeatedAt(block) {
    return ((store && store.threads) || []).filter(function (t) { return seatedAt.get(t.id) === block; });
  }

  // The heading and its outline entry show one state; the accessible names
  // end in it, as review.py wrote them.
  function showDecisionState(h, state) {
    const toc = h.id ? document.querySelector('#toc a[href="#' + CSS.escape(h.id) + '"]') : null;
    [h, toc].forEach(function (el) {
      if (!el) return;
      el.classList.toggle('rv-decision-confirmed', state === 'confirmed');
      el.classList.toggle('rv-decision-unconfirmed', state !== 'confirmed');
      const label = el.getAttribute('aria-label');
      if (label) el.setAttribute('aria-label', label.replace(/ — (un)?confirmed$/, ' — ' + state));
    });
  }

  function onDecisionMark(e) {
    e.preventDefault();
    e.stopPropagation();
    const mark = e.currentTarget;
    // The second click of a double-click would take the tick straight back.
    if (decisionBusy || mark.disabled || e.detail > 1) return;
    if (mark.dataset.act === 'confirm') confirmDecision(mark.parentElement);
    else if (mark.dataset.act === 'retract') settleDecision(
      ipcRenderer.invoke('rv-retract-confirm', { commentsUrl: commentsUrl, threadId: mark.dataset.threadId }),
      'Could not take back');
  }

  // A conversation on the heading takes the confirm as its next word, so
  // the heading keeps one card (question, answer, tick). Otherwise
  // the confirm is a new thread anchored exactly as a double-click on the
  // heading would anchor a comment. No send: it rides the next one.
  function confirmDecision(h) {
    const text = normWS(h.textContent);
    const host = threadsSeatedAt(h).pop();
    const unseen = unseenOn(h, Date.now(), host && host.id);
    settleDecision(host
      ? ipcRenderer.invoke('rv-add-message', { commentsUrl: commentsUrl, threadId: host.id, author: 'user', body: confirmBody(text), unseen: unseen })
      : ipcRenderer.invoke('rv-add-thread', { commentsUrl: commentsUrl, body: confirmBody(text), unseen: unseen, anchor: {
          path: regionPathOf(h), snippet: text.slice(0, 400), wholeBlock: true, heading: nearestHeading(h),
          context: snippetAmbiguous(text, h.textContent) ? text.slice(0, 600) : '',
        } }),
      'Could not confirm');
  }

  // The heading turning (or returning) is the receipt, so success is silent.
  function settleDecision(request, failMsg) {
    decisionBusy = true;
    request.then(function (res) {
      decisionBusy = false;
      if (!res || !res.success) { toast((res && res.error) || failMsg); return; }
      store = res.data;
      renderAndTrack(false);
    }, function () { decisionBusy = false; toast(failMsg); });
  }

  function openReply(div, threadId) {
    const existing = div.querySelector('.rv-replybox');
    if (existing) { existing.querySelector('textarea').focus(); return; }
    const box = document.createElement('div');
    box.className = 'rv-replybox'; // mount: appended under the thread
    const begun = Date.now();
    const c = createComposer({
      placeholder: 'Comment…',
      rows: 2,
      onCancel: function () { box.remove(); activeComposer = null; },
      actions: [
        { label: 'Discard', onClick: function () { box.remove(); activeComposer = null; } },
        { label: sendLabel(sendExtraFor(threadId)), primary: true, title: 'Enter', onClick: function (ctx) { activeComposer = null; sendReply(threadId, ctx.textarea, ctx.root, true, null, begun); } },
        toPromptAction(function (ctx) { activeComposer = null; sendReply(threadId, ctx.textarea, ctx.root, true, { toPrompt: true }, begun); }),
      ],
    });
    box.appendChild(c.root);
    div.appendChild(box);
    activeComposer = { root: box, commit: function () {
      activeComposer = null;
      if (c.textarea.value.trim()) return sendReply(threadId, c.textarea, c.root, false, null, begun);
      box.remove();
    }, send: function (opts) {
      activeComposer = null;
      if (c.textarea.value.trim() || store.threads.some(threadNeedsSend)) sendReply(threadId, c.textarea, c.root, true, opts, begun);
      else box.remove();
    } };
    c.focus();
  }

  // Click-away stores a new comment without sending it. Until the first send,
  // that parked thread is still a draft: Edit reopens all of its user-written
  // pieces as one coherent comment and replaces them atomically. This also
  // repairs drafts made by the old UI, where "Comment" could append a second
  // unsent message because there was no edit path.
  function openPendingEdit(div, thread) {
    const existing = div.querySelector('.rv-replybox');
    if (existing) { existing.querySelector('textarea').focus(); return; }
    const box = document.createElement('div');
    box.className = 'rv-replybox';
    const seed = (thread.messages || [])
      .filter(function (m) { return (m.author || 'user') === 'user'; })
      .map(function (m) { return String(m.body || '').trim(); })
      .filter(Boolean)
      .join('\n\n');
    function cancel() { box.remove(); activeComposer = null; }
    const begun = Date.now();
    const c = createComposer({
      placeholder: 'Edit comment…',
      seed: seed,
      rows: 2,
      onCancel: cancel,
      actions: [
        { label: 'Discard', onClick: function () { cancel(); discardThread(thread.id); } },
        { label: sendLabel(0), primary: true, title: 'Enter', onClick: function (ctx) { updatePendingComment(thread.id, ctx.textarea, ctx.root, true, null, begun); } },
        toPromptAction(function (ctx) { updatePendingComment(thread.id, ctx.textarea, ctx.root, true, { toPrompt: true }, begun); }),
      ],
    });
    box.appendChild(c.root);
    div.appendChild(box);
    activeComposer = { root: box, commit: function () {
      if (c.textarea.value.trim()) updatePendingComment(thread.id, c.textarea, c.root, false, null, begun);
      else cancel();
    }, send: function (opts) {
      if (c.textarea.value.trim()) updatePendingComment(thread.id, c.textarea, c.root, true, opts, begun);
      else { cancel(); if (store.threads.some(threadNeedsSend)) sendThread('Sent to agent', opts); }
    } };
    c.focus();
  }

  function updatePendingComment(threadId, ta, box, alsoSend, opts, startedAt) {
    const body = ta.value.trim();
    if (!body) { ta.focus(); return; }
    const currentComposer = activeComposer;
    activeComposer = null;
    box.querySelectorAll('button').forEach(function (b) { b.disabled = true; });
    ipcRenderer.invoke('rv-update-thread', { commentsUrl: commentsUrl, threadId: threadId, body: body, unseen: revisedUnseen(threadId, null, startedAt) })
      .then(function (res) {
        if (!res || !res.success) {
          toast((res && res.error) || 'Could not update comment');
          box.querySelectorAll('button').forEach(function (b) { b.disabled = false; });
          activeComposer = currentComposer;
          if (alsoSend) sendFailed();
          return;
        }
        store = res.data;
        renderAndTrack(false);
        if (alsoSend) sendThread('Comment sent to agent', opts);
      });
  }

  function sendReply(threadId, ta, box, alsoSend, opts, startedAt) {
    const body = ta.value.trim();
    if (!body) {
      // Empty follow-up = no follow-up; Send still flushes what's pending.
      if (alsoSend && store.threads.some(threadNeedsSend)) {
        box.remove();
        sendThread('Sent to agent', opts);
      }
      return;
    }
    box.querySelectorAll('button').forEach(function (b) { b.disabled = true; });
    const thread = store.threads.find(function (t) { return t.id === threadId; });
    const unseen = unseenOn(thread ? threadUnit(thread) : null, startedAt, threadId);
    return ipcRenderer.invoke('rv-add-message', { commentsUrl: commentsUrl, threadId: threadId, author: 'user', body: body, unseen: unseen })
      .then(function (res) {
        if (!res || !res.success) {
          toast((res && res.error) || 'Could not reply');
          box.querySelectorAll('button').forEach(function (b) { b.disabled = false; });
          if (alsoSend) sendFailed();
          return;
        }
        store = res.data;
        renderAndTrack(false);
        // The Send primary posts the follow-up and pings the agent in one
        // action; a no-send commit shows itself as the new message in place.
        if (alsoSend) sendThread('Comment sent to agent', opts);
      });
  }

  // How every agent ping lands, Send and banner nudge alike: a failure toasts
  // the reason; success toasts okMsg and tells the host on `channel`.
  // Channels: 'rv-sent' (a Send — the band stays where it is, and the host
  // ends its wait on the agent's earlier writes), 'rv-nudged' (a banner
  // nudge), 'rv-to-prompt' (main's 'to-prompt' rolls the band up).
  // detail: what the host is told with it ({ lead: true } when the terminal's
  // comments went in the message, which the host then takes off its queue).
  function pingFinished(res, channel, okMsg, detail) {
    // The user canceled the missing-runbook dialog themselves — no toast.
    if (res && res.canceled) return false;
    if (!res || !res.success) { toast((res && res.error) || 'Could not send'); return false; }
    toast(okMsg);
    try { ipcRenderer.sendToHost(channel, detail || {}); } catch {}
    return true;
  }

  // Ping the agent: pastes a pointer prompt ("read the N open threads in
  // <file>") into its terminal. Pure pointer — the store is the single source
  // of truth, so no thread content (not even the one just composed) rides in
  // the prompt; the count covers everything pending.
  // With the comments waiting on the terminal beside the page, in the same
  // message (askLead). The host is told how it went: 'rv-sent' (or
  // 'rv-to-prompt') saying whether they went, or 'rv-send-failed', and takes
  // them off the terminal only when they went.
  function sendThread(okMsg, opts) {
    const toPrompt = !!(opts && opts.toPrompt);
    const failed = sendFailed;
    askLead().then(function (taken) {
      const lead = taken ? taken.lead : '';
      const said = toPrompt ? 'In the prompt — finish and press Enter'
        : (okMsg || 'Sent to agent') + (taken && taken.count ? ', with ' + taken.count + ' on the terminal' : '');
      return ipcRenderer.invoke('rv-send-to-agent', { commentsUrl: commentsUrl, toPrompt: toPrompt, lead: lead }).then(function (res) {
      const landed = pingFinished(res, toPrompt ? 'rv-to-prompt' : 'rv-sent', said, { lead: !!lead });
      if (!landed) { failed(); return; }
      // The boundary moved: re-derive the cards now, so the just-covered threads
      // flip from Send to awaiting (and earlier waves fold) without waiting for
      // the next store read.
      if (res.sessionFirstTurn) {
        sessionFirstTurn = res.sessionFirstTurn;
        answeredAtSend = new Set(res.answeredAtSend || []);
        // The stamps live in the store, so re-read rather than re-derive.
        load();
      }
      });
    }).catch(function (e) { toast((e && e.message) || 'Could not send'); failed(); });
  }

  function injectStyles() {
    if (document.getElementById('rv-style')) return;
    const st = document.createElement('style');
    st.id = 'rv-style';
    // What the reader can edit: the commit message, and a markdown file's
    // card (review-commit-edit.js).
    const ED = ':is(#commit,section.file .md-render)';
    st.textContent = [
      '.rv-thread{border:1px solid #d1d9e0;border-left:3px solid #8b949e;border-radius:6px;background:#fff;',
      'padding:6px 9px;margin:6px 0;font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#1f2328;max-width:780px}',
      '.rv-row > td{background:#f6f8fa;padding:4px 10px}',
      '.rv-filehdr-thread{margin:6px 0}',
      '.rv-thread.rv-sent{border-left-color:#d29922}',
      // The row to the terminal: a link's look, as the thread's actions.
      '.rv-via{background:none;border:0;padding:0;margin:0;font:inherit;color:#0969da;cursor:pointer}',
      '.rv-via:hover{text-decoration:underline}.rv-via[disabled]{color:#6e7781;cursor:default;text-decoration:none}',
      // Not a way yet: no number, or the agent has still to print the passage (rv-via-waiting).
      '.rv-thread.rv-answered{border-left-color:#8c959f}',
      '.rv-thread.rv-answered.rv-collapsed{padding:2px 9px;opacity:.66}',
      '.rv-resolved-head{display:block;width:100%;text-align:left;background:none;border:0;padding:1px 0;',
      'font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#59636e;cursor:pointer;',
      'white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.rv-thread.rv-answered.rv-collapsed:hover{opacity:.85}.rv-resolved-head:hover{color:#1f2328}',
      '.rv-thread.rv-foldable{cursor:pointer}.rv-thread.rv-foldable .rv-replybox{cursor:auto}',
      '.rv-msg{margin:3px 0}.rv-who{font-weight:600;margin-right:6px}.rv-msg.rv-agent .rv-who{color:#0969da}',
      '.rv-lost{font-size:11px;color:#9a6700;margin-bottom:3px}',
      '.rv-moved{font-size:11px;color:#0550ae;margin-bottom:3px}',
      // The words a message was about, once they changed under its thread.
      '.rv-mquote{margin:0 0 3px;padding-left:8px;border-left:2px solid #d1d9e0;color:#59636e;',
      'display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}',
      '.rv-mquote.open{display:block;-webkit-line-clamp:unset}',
      '.rv-mquote-code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px}',
      '.rv-mquote del{text-decoration-color:rgba(89,99,110,.7);color:#8c959f}',
      '.rv-thread-actions{margin-top:5px;display:flex;gap:12px}',
      '.rv-link{background:none;border:0;padding:0;color:#0969da;font:inherit;cursor:pointer}',
      '.rv-awaiting{color:#6e7781;font-style:italic}',
      // Awaiting the agent: the card recedes — grey edge, dimmed — so amber is
      // reserved for the one state that needs the user (md's turn-colour rule).
      // Placed after .rv-sent so the grey wins on sent+waiting cards.
      '.rv-thread.rv-waiting{border-left-color:#8b949e;opacity:.8}',
      '.rv-thread.rv-waiting.rv-collapsed{padding:2px 9px;opacity:.66}',
      '.rv-thread.rv-waiting.rv-collapsed:hover{opacity:.85}',
      '.rv-waiting-head{display:block;width:100%;text-align:left;background:none;border:0;padding:1px 0;',
      'font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#59636e;cursor:pointer;',
      'white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.rv-waiting-head:hover{color:#1f2328}',
      '.rv-waiting-tag{color:#6e7781;font-style:italic;font-weight:600;margin-right:6px}',
      // While the agent runs (host forwards its working state as rv-working), an
      // awaiting thread breathes its left accent — md's md-thread-working ported
      // to this palette, tempo-matched at 1.6s so the two viewers read as one
      // cue. The ACCENT breathes, not the "awaiting" words: this has to register
      // in peripheral vision while the eye is down in the diff, which takes a
      // wide luminance swing on a structural element (md learned that on a 2px
      // border; grey #8b949e → near-black, plus an edge line at peak). Both
      // presentations are .rv-thread.rv-waiting, so the full card and the folded
      // row breathe alike.
      '@keyframes rv-wait-pulse{0%,100%{border-left-color:#8b949e;box-shadow:-1.5px 0 0 rgba(31,35,40,0)}',
      '50%{border-left-color:#1f2328;box-shadow:-1.5px 0 0 rgba(31,35,40,.5)}}',
      'body.rv-agent-working .rv-thread.rv-waiting{animation:rv-wait-pulse 1.6s ease-in-out infinite}',
      '.rv-link:hover{text-decoration:underline}',
      '.rv-link:disabled{color:#8c959f;cursor:default;text-decoration:none}',
      // compose / reply
      '.rv-compose-row > td{background:#f6f8fa;padding:6px 10px}',
      // The composer widget (textarea/buttons/preview) is now .cu-* from comment-ui.
      '.rv-replybox{margin-top:6px}',
      // gutter affordance
      'td.ln[data-line][data-side]{position:relative;cursor:pointer}',
      'td.ln[data-line][data-side]:hover{background:#ddf4ff}',
      'td.ln[data-line][data-side]:hover::after{content:"+";position:absolute;right:2px;top:50%;',
      'transform:translateY(-50%);background:#0969da;color:#fff;width:13px;height:13px;border-radius:3px;',
      'font-size:11px;line-height:13px;text-align:center}',
      // A selection a key comments on wears the comment yellow, as beside a
      // document (markdown-viewer.js, .md-viewer-body ::selection): the
      // prose and the commit message. Code keeps the browser's, as its
      // comments are on its lines.
      '.md-render ::selection,#commit ::selection{background:#fff3bf;color:inherit}',
      // A decision heading is itself yellow (#fff4ce while unconfirmed), which
      // hides that pale selection. There the selection wears the yellow the
      // composer marks it with (comment-ui.js cu-sel), so a drag shows what a
      // key will comment on; translucent, it reads on a confirmed green too.
      '.md-render .rv-decision::selection,.md-render .rv-decision ::selection{background:rgba(250,204,21,.4);color:inherit}',
      // region/quote commenting
      '.rv-quote-compose{position:fixed;z-index:2147483002;width:max-content;min-width:340px;max-width:92vw;background:#fff;',
      'border:1px solid #d1d9e0;border-radius:8px;box-shadow:0 8px 28px rgba(0,0,0,.22);padding:9px;',
      'font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#1f2328}',
      '.rv-qtext{margin:2px 0 5px;padding:2px 8px;border-left:3px solid #d1d9e0;color:#59636e;',
      'font-size:11px;max-height:60px;overflow:auto}',
      // span both columns when the quote sits inside a two-column prose card
      '.rv-quote-thread{margin:6px 0;max-width:780px;column-span:all}',
      // change pulse — localized highlight on external re-render / diff reload. 3 cycles of ~3s
      // (a good human count — clearly repeated, not too many). Each cycle rises, HOLDS the tint
      // ~1s so it reads as a sustained pulse (not a blip), falls, then a short transparent gap
      // separates it from the next — so all three land visibly across the ~9s. Intensity kept.
      // The markdown viewer mirrors this curve as md-change-pulse-kf (src/markdown-viewer.js) on
      // its changed block; keep the two in sync.
      '@keyframes rv-pulse-kf{0%,72%,100%{background:transparent;box-shadow:inset 4px 0 0 transparent,inset 0 0 0 1px transparent}',
      '12%,45%{background:rgba(9,105,218,.38);box-shadow:inset 4px 0 0 #0969da,inset 0 0 0 1px rgba(9,105,218,.6)}}',
      '.rv-pulse{animation:rv-pulse-kf 3000ms ease-in-out 3;border-radius:4px}',
      // reduced motion: no animation — a strong static tint that clears when the class is removed.
      '@media (prefers-reduced-motion:reduce){.rv-pulse{animation:none;background:rgba(9,105,218,.30);box-shadow:inset 4px 0 0 #0969da}}',
      // --- editing the commit message and a markdown file's card
      // (review-commit-edit.js) ---
      // Track-changes marks, the md viewer's palette: deleted struck rose,
      // inserted amber underline (never a fill — fills read as highlights);
      // sent edits rest in slate until the agent resolves them. On a card
      // they outrank the page's diff colours (.md-render ins *, del *), so
      // a mark of the reader's never wears git's fill, even inside a run git
      // added.
      ED + ' del.md-pending-del{color:#9f1239;background:rgba(244,63,94,.12);text-decoration:line-through;border-radius:3px;padding:0 1px;box-shadow:none}',
      ED + ' ins.md-pending-ins{color:#b45309;background:none;text-decoration:underline;text-decoration-thickness:2px;',
      'text-underline-offset:2px;text-decoration-color:rgba(217,119,6,.85);white-space:pre-wrap;box-shadow:none}',
      ED + ' del.md-sent-del{color:#64748b;background:rgba(100,116,139,.14);text-decoration:line-through;border-radius:3px;padding:0 1px;box-shadow:none}',
      ED + ' ins.md-sent-ins{color:#475569;background:none;text-decoration:underline;text-decoration-thickness:2px;',
      'text-underline-offset:2px;text-decoration-color:rgba(100,116,139,.7);white-space:pre-wrap;box-shadow:none}',
      ED + ' ins.md-pending-break{white-space:pre-wrap}',
      ED + ' ins.md-pending-break::before{content:"¶";color:rgba(217,119,6,.55)}',
      // Git's removed words in a card block an edit is open or rests on:
      // drawn, not text (inertDeletions), and faded, so the reader's own
      // strikes are the ones that stand out.
      '.md-render .rv-git-del::before{content:attr(data-text);color:#8c959f;background:var(--del-bg,#ffebe9);',
      'text-decoration:line-through;text-decoration-color:rgba(140,149,159,.8);opacity:.75}',
      // The md viewer's click rules (md-editing-design.md, "Click, caret and
      // highlight"): the block a comment is about wears the comment yellow,
      // paler than a selection's; the open editor has no wash, its caret
      // blinking amber, the colour typed text takes.
      '#commit .rv-edit-armed{background:rgba(250,204,21,.2);border-radius:4px}',
      // So does a block of the prose, and a line of code with its number
      // (bindArming): laid over the cell's own colour, so an added or removed
      // line still shows as one.
      '.md-render .rv-armed{background-image:linear-gradient(rgba(250,204,21,.2),rgba(250,204,21,.2));border-radius:4px}',
      // A card's document link (bindDocLinks): the name and the lines are
      // underlined under the pointer, not the space or the name's padding.
      'a.rv-doc-link,a.rv-doc-link:hover{text-decoration:none}',
      'a.rv-doc-link:hover code,a.rv-doc-link:hover .stat{text-decoration:underline;text-underline-offset:2px}',
      // (The diff's own background shorthand, .d-split .code.add, outranks a
      // plain class and resets the image; nothing else sets one here.)
      'td.rv-armed{background-image:linear-gradient(rgba(250,204,21,.28),rgba(250,204,21,.28))!important}',
      // The floating quote composer grows to its row (To edit makes four
      // buttons) rather than wrapping a label onto two lines.
      '.rv-quote-compose .cu-btn{white-space:nowrap}',
      ED + ' .md-rendered-editing{outline:none;border-radius:4px;cursor:text;caret-color:#b45309}',
      // A click between two words puts a block caret on the space: nothing is
      // inserted and nothing moves; the first key or caret move returns the bar.
      ED + ' .md-rendered-editing.md-gap-caret{caret-shape:block}',
      // At a block's end the native block is a digit wide; draw one a space
      // wide instead (markGapCaret in edit-marks.js).
      ED + ' .md-rendered-editing.md-gap-caret-end{caret-color:transparent}',
      ED + ' .md-rendered-editing.md-gap-caret-end:focus::after{content:"";display:inline-block;vertical-align:text-bottom;'
        + 'width:var(--md-space-w,.28em);height:var(--md-caret-h,1.2em);margin-right:calc(-1 * var(--md-space-w,.28em));'
        + 'background:#b45309;animation:md-gap-end-blink 1s steps(1,end) infinite}',
      '@keyframes md-gap-end-blink{0%{opacity:1}50%{opacity:0}}',
      // Over an inline background, a code span's grey, the native block is
      // painted under it, out of sight: the block is drawn over the character
      // instead, multiplied so the character still shows through it.
      ED + ' .md-rendered-editing.md-gap-caret-drawn{position:relative;caret-color:transparent}',
      ED + ' .md-rendered-editing.md-gap-caret-drawn:focus::after{content:"";display:block;position:absolute;pointer-events:none;'
        + 'left:var(--md-caret-x,0);top:var(--md-caret-y,0);width:var(--md-caret-w,.28em);height:var(--md-caret-h,1.2em);'
        + 'background:#b45309;mix-blend-mode:multiply;animation:md-gap-end-blink 1s steps(1,end) infinite}',
      // Over a gap the pointer turns amber: a click there inserts.
      'body.rv-gap-hover :is(#commit,section.file .md-render),body.rv-gap-hover :is(#commit,section.file .md-render) *{cursor:url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'16\' height=\'24\' viewBox=\'0 0 16 24\'%3E%3Cpath d=\'M5 3h6M8 3v18M5 21h6\' stroke=\'white\' stroke-width=\'4\' stroke-linecap=\'round\'/%3E%3Cpath d=\'M5 3h6M8 3v18M5 21h6\' stroke=\'%23b45309\' stroke-width=\'2\' stroke-linecap=\'round\'/%3E%3C/svg%3E") 8 12,text}',
      // The edit's one control: note + Revert + Send under the block. Spans the
      // commit body's columns (the section is two-column but the control is a
      // block-level thing, not column content).
      '.rv-edit-compose{column-span:all;max-width:780px;margin:6px 0;background:#f6f8fa;',
      'border:1px solid #d1d9e0;border-radius:6px;padding:8px 9px}',
      // Edit diff inside a card (the un-decorated fallback: lost anchors,
      // amended text) — same vocabulary at card scale.
      '.rv-thread .md-pending-diff-body{white-space:pre-wrap;margin-top:2px}',
      '.rv-thread .md-pending-diff-body del{color:#9f1239;background:rgba(244,63,94,.12);text-decoration:line-through;border-radius:3px;padding:0 1px}',
      '.rv-thread .md-pending-diff-body ins{color:#b45309;text-decoration:underline;text-decoration-thickness:2px;',
      'text-underline-offset:2px;text-decoration-color:rgba(217,119,6,.85)}',
      '.rv-thread .md-pending-diff-old{color:#9f1239;background:rgba(244,63,94,.08)}',
      '.rv-thread .md-pending-diff-new{color:#1a7f37;background:rgba(26,127,55,.08)}',
      '.rv-edit-inplace{color:#6e7781;font-style:italic}',
      // --- decision confirm: the status glyph's own box, now a button ---
      '.rv-decision.rv-decision-live::before{content:none}',
      '.rv-decision-mark{position:relative;display:inline-block;width:1.15em;margin:0 .35em 0 0;padding:0;border:0;',
      'background:none;color:inherit;font:inherit;font-weight:700;line-height:inherit;text-align:center;cursor:pointer}',
      '.rv-decision-mark::before{content:"○"}',
      '.rv-decision-confirmed>.rv-decision-mark::before{content:"✓"}',
      '.rv-decision-mark:disabled{cursor:default}',
      // Hover previews the act: a tick lands in the circle; your own tick fades.
      '.rv-decision-unconfirmed>.rv-decision-mark:not(:disabled):hover::after{content:"✓";position:absolute;inset:0;',
      'color:#1a7f37;transform:scale(.6)}',
      '.rv-decision-confirmed>.rv-decision-mark:not(:disabled):hover::before{opacity:.4}',
      '.rv-decision-mark:focus-visible{outline:2px solid #0969da;outline-offset:1px;border-radius:3px}',
      '.rv-confirm-word{color:#1a7f37;font-weight:600}',
    ].join('');
    document.head.appendChild(st);
  }
})();
