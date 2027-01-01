// Sessions picker — modal overlay that surfaces past sessions for resume and
// auto-completes CLI names for new sessions. Vanilla DOM, no framework.
//
// Public API:
//   const handle = createPicker({
//     sessions: [{ id, hue, cli, title, prompt, named, identityParts, beforeName, pages, lastPrompt, isActive, touchedAt }, ...],
//                 prompt is the identity: the first prompt, joined with the
//                 next one or two while short; identityParts are those prompts.
//                 named is false where none of it is the user's own words;
//                 beforeName are the prompts sent while that was so.
//                 pages: its web pages, [{ url, title }]
//     activeIds: [number],          // ids that are currently active (brought forward when chosen)
//     cwd: string | null,           // where a new session starts (the shell's start dir)
//     onPick(id):           user resumed a past session
//     onStartNew(command, { typeOnly }):
//                           user chose row 0: a launch line ('claude',
//                           'codex --model x') or a shell command literal.
//                           typeOnly (Shift+Enter) asks for the line typed
//                           into the shell and left there to edit, not run
//     onClose():            user dismissed the picker (Esc / clicked outside / Enter with nothing to activate)
//     text, onText():       what is typed in it from the start, and that it changed (session-front.js)
//   });
//   handle.destroy();   // tear down (called by caller after onPick / onStartNew / onClose)
//
// The text input does double duty:
//   - filters the past-sessions list by case-insensitive word intersection on
//     title + prompt text, and on what the row does not show (unseenTexts), of
//     which a line under the row then has what matched
//   - drives row 0, which exists only while something is typed: a first word
//     that names a CLI (exactly or as a unique prefix; cli-detect.js) makes
//     it that CLI's "Start new" row, with any options typed after the name
//     carried along; otherwise the literal filter text is offered as a "Run"
//     row. Enter runs it; Shift+Enter types it into the shell unsubmitted,
//     for adding or changing options there. With nothing typed the list is
//     the past sessions alone; a plain shell is reached by Esc.
//
// Keyboard:
//   ↑/↓        navigate between rows
//   Enter      activate the highlighted row
//   ⇧Enter     on row 0: type the command into the shell without running it
//   Esc        dismiss → onClose

const { parseLaunch } = require('./cli-detect');
const { raise } = require('./top-layer');
const cliIcons = require('./cli-icons');
const { cleanAiTitle, aiTitleDedupeKey } = require('./ai-title');
const {
  normalizeSearchText,
  parseSearchTerms,
  textMatchesSearchTerms,
  findAllTermRanges,
} = require('./search-terms');
// Brand glyph in past-session rows: small + dim, placed at the row's
// right edge near the age timestamp. The icon is secondary metadata
// (the prompt text is what the user is scanning), so it lives in the
// peripheral right-side cluster, not in the prompt's eye-line.
const ROW_ICON_PX = 14;
const DEEP_SEARCH_MIN_CHARS = 3;
const DEEP_SEARCH_DEBOUNCE_MS = 250;

function createPicker({
  sessions = [],
  activeIds = [],
  cwd = null,
  startHiddenPromptSearch,
  cancelHiddenPromptSearch,
  deepSearchDebounceMs = DEEP_SEARCH_DEBOUNCE_MS,
  onPick,
  onStartNew,
  onClose,
  text = '',
  onText = () => {},
} = {}) {
  const activeSet = new Set(activeIds);
  let filterText = text;
  let selectedIndex = 0;          // rows in DOM order: [row 0 when typed] then visibleRows[]
  let selectionMoved = false;     // the user moved it here, so it stays on an open session
  let visibleRows = [];
  let mode = 'normal';            // normal | deep
  let deepSearchTimer = null;
  let deepSearchSeq = 0;
  let activeSearchRequestId = null;
  let deepSearchState = null;     // {requestId, term, running, done, matchCount, sessions}

  // ---- DOM ----
  const overlay = document.createElement('div');
  // at-modal-overlay: document-level Esc handlers (viewer-band's esc-to-hide,
  // the md viewer's keydown) yield while the picker is up.
  overlay.className = 'at-picker-overlay at-modal-overlay';
  overlay.innerHTML = `
    <div class="at-picker-modal" role="dialog" aria-modal="true">
      ${renderCwdMarkup()}
      <input class="at-picker-input" type="text" autocomplete="off" spellcheck="false"
             placeholder="Type claude, codex, copilot, agent, a shell command, or filter past sessions…" />
      <div class="at-picker-list" role="listbox"></div>
      <div class="at-picker-footer">
        <span>↑↓ navigate</span>
        <span>↵ select</span>
        <span>⇧↵ add options</span>
        <span>esc skip</span>
      </div>
    </div>
  `;
  injectStyles();

  const input = overlay.querySelector('.at-picker-input');
  const listEl = overlay.querySelector('.at-picker-list');
  const modalEl = overlay.querySelector('.at-picker-modal');

  // ---- helpers ----

  // Row 0 ("Start new …" / "Run …") exists only while something is typed.
  // Past rows follow at rowOffset(); a visible-active row is disabled.
  function hasNewRow() {
    return mode !== 'deep' && filterText.trim() !== '';
  }
  function rowOffset() {
    return hasNewRow() ? 1 : 0;
  }
  // A session whose window is open. A picker opens to find what has no window
  // yet, so Enter right away means that; moving to an open session or clicking
  // it brings its window forward.
  function isOpenSession(session) {
    return !!session && (activeSet.has(session.id) || session.isActive) && !session.isHidden;
  }
  function resetSelection() {
    selectedIndex = 0;
    selectionMoved = false;
  }

  // What a session is found by and its row does not show: a paste its name
  // leaves out, in the same prompt or sent before it, its web pages, and the
  // branches it reviewed (from review:// links).
  const unseenTexts = (s) => [
    ...(s.identityParts || []),
    ...(s.beforeName || []),
    ...(s.pages || []).map(({ url, title }) => (title ? `${title} — ${url}` : url)),
    ...(s.capturedBranches || []),
  ];

  // Those of them that a row matched by, as lines under it: one for each term
  // that is nowhere in `seen`, fewer where one has several.
  function unseenMatches(s, seen, terms) {
    let missing = terms.filter((term) => !textMatchesSearchTerms(seen, [term]));
    const matches = [];
    for (const unseen of unseenTexts(s)) {
      if (!missing.length) break;
      const text = normalizeSearchText(unseen);
      const left = missing.filter((term) => !textMatchesSearchTerms(text, [term]));
      if (left.length === missing.length) continue;
      missing = left;
      matches.push({ text, ranges: findAllTermRanges(text, terms) });
    }
    return matches;
  }

  function filterSessions(text) {
    const t = normalizeSearchText(text).toLowerCase();
    const terms = parseSearchTerms(t);
    const beforeFilter = sessions;
    let list = beforeFilter;
    if (terms.length > 0) {
      list = list.filter(s => {
        // Free-form term-intersection match: prompt + lastPrompt + titles.
        // Both `title` (the identity title) and `lastTitle` (what the window
        // most recently ran) go in — the user might remember either. We
        // deliberately EXCLUDE
        // s.cli from the haystack — typing "cl" with the intent "start a
        // claude" already pins row 0 to the new-claude action; we don't
        // want to also flood the past list with every claude session ever,
        // since that drowns out the cases where the user typed something
        // topical like "rate database".
        const haystack = [
          cleanAiTitle(s.title, s.cli),
          cleanAiTitle(s.lastTitle, s.cli),
          s.prompt,
          s.lastPrompt,
          ...unseenTexts(s),
        ].filter(Boolean).join(' ');
        return textMatchesSearchTerms(haystack, terms);
      });
    }
    list.sort((a, b) => (b.touchedAt || 0) - (a.touchedAt || 0));
    return { list, total: beforeFilter.length, term: t, terms };
  }

  function normalizedDeepTerm(text) {
    return normalizeSearchText(text).toLowerCase();
  }

  function currentDeepResult() {
    const term = normalizedDeepTerm(filterText);
    if (!deepSearchState || deepSearchState.term !== term) return null;
    if (!deepSearchState.matchCount) return null;
    return deepSearchState;
  }

  function currentDeepStatus() {
    const term = normalizedDeepTerm(filterText);
    if (!deepSearchState || deepSearchState.term !== term) return null;
    return deepSearchState;
  }

  function deepVisibleRows() {
    const result = currentDeepResult();
    if (!result || !Array.isArray(result.sessions)) return [];
    return result.sessions;
  }

  function hiddenMatchLabel(count, running = false) {
    const n = `${count}${running ? '+' : ''}`;
    return `${n} hidden prompt ${count === 1 ? 'match' : 'matches'}`;
  }

  function hiddenStatHtml(result) {
    if (!result || !result.matchCount) return '';
    return ` — <button type="button" class="at-picker-inline-action at-picker-hidden-stat">${escapeHtml(hiddenMatchLabel(result.matchCount, result.running))}</button>`;
  }

  function deepModeCountLabel(result) {
    if (!result || !result.matchCount) return '';
    const n = `${result.matchCount}${result.running ? '+' : ''}`;
    return `${n} ${result.matchCount === 1 ? 'match' : 'matches'}`;
  }

  function attachHeadingActions(heading) {
    const stat = heading.querySelector('.at-picker-hidden-stat');
    if (stat) {
      stat.addEventListener('click', (e) => {
        e.preventDefault();
        mode = 'deep';
        resetSelection();
        render();
      });
    }
  }

  function cancelActiveHiddenSearch() {
    if (deepSearchTimer) {
      clearTimeout(deepSearchTimer);
      deepSearchTimer = null;
    }
    if (activeSearchRequestId && typeof cancelHiddenPromptSearch === 'function') {
      try { cancelHiddenPromptSearch(activeSearchRequestId); } catch {}
    }
    activeSearchRequestId = null;
  }

  function scheduleDeepSearch() {
    cancelActiveHiddenSearch();
    const term = normalizedDeepTerm(filterText);
    deepSearchSeq++;
    if (typeof startHiddenPromptSearch !== 'function' || term.length < DEEP_SEARCH_MIN_CHARS) {
      deepSearchState = null;
      if (mode === 'deep') mode = 'normal';
      return;
    }

    const seq = deepSearchSeq;
    const query = filterText.trim();
    deepSearchTimer = setTimeout(() => {
      deepSearchTimer = null;
      if (seq !== deepSearchSeq) return;
      const requestId = `hidden-${Date.now()}-${seq}`;
      activeSearchRequestId = requestId;
      deepSearchState = {
        requestId,
        term,
        running: true,
        done: false,
        matchCount: 0,
        sessions: [],
      };
      render();
      try { startHiddenPromptSearch({ requestId, query }); }
      catch {
        if (activeSearchRequestId !== requestId) return;
        activeSearchRequestId = null;
        deepSearchState = { ...deepSearchState, running: false, done: true };
        render();
      }
    }, Math.max(0, deepSearchDebounceMs));
  }

  function mergeHiddenSearchSessions(existingSessions, incomingSessions) {
    const merged = [];
    const byId = new Map();
    for (const s of existingSessions || []) {
      const copy = { ...s, hiddenMatches: Array.isArray(s.hiddenMatches) ? s.hiddenMatches.slice() : [] };
      merged.push(copy);
      byId.set(copy.id, copy);
    }
    for (const s of incomingSessions || []) {
      if (!s || typeof s.id !== 'number') continue;
      const existing = byId.get(s.id);
      if (existing) {
        existing.hiddenMatchCount = s.hiddenMatchCount || existing.hiddenMatchCount || 0;
        existing.hiddenMatches = Array.isArray(s.hiddenMatches) ? s.hiddenMatches.slice() : existing.hiddenMatches;
        Object.assign(existing, {
          hue: s.hue,
          cli: s.cli,
          title: s.title,
          lastTitle: s.lastTitle,
          prompt: s.prompt,
          named: s.named,
          identityParts: s.identityParts,
          beforeName: s.beforeName,
          lastPrompt: s.lastPrompt,
          touchedAt: s.touchedAt,
          isActive: s.isActive,
          isHidden: s.isHidden,
        });
      } else {
        const copy = { ...s, hiddenMatches: Array.isArray(s.hiddenMatches) ? s.hiddenMatches.slice() : [] };
        merged.push(copy);
        byId.set(copy.id, copy);
      }
    }
    return merged;
  }

  function handleHiddenSearchProgress(payload = {}) {
    if (!deepSearchState) return;
    if (!payload || payload.requestId !== deepSearchState.requestId) return;
    if (payload.query && normalizedDeepTerm(payload.query) !== deepSearchState.term) return;

    const sessions = mergeHiddenSearchSessions(deepSearchState.sessions, payload.sessions);
    const computedCount = sessions.reduce((sum, s) => sum + (s.hiddenMatchCount || 0), 0);
    const matchCount = Number.isFinite(Number(payload.matchCount))
      ? Number(payload.matchCount)
      : computedCount;
    const done = !!payload.done;
    deepSearchState = {
      ...deepSearchState,
      sessions,
      matchCount,
      done,
      running: !done,
    };
    if (done && activeSearchRequestId === deepSearchState.requestId) {
      activeSearchRequestId = null;
    }
    if (mode === 'deep' && matchCount === 0) mode = 'normal';
    render();
  }

  // Wrap matched terms inside `text` with <mark>, escaping the rest for
  // safety. Terms are merged before rendering so overlapping partial matches
  // never produce nested mark elements.
  function highlightRanges(text, ranges) {
    const raw = String(text || '');
    const validRanges = (Array.isArray(ranges) ? ranges : [])
      .map(r => ({
        start: Math.max(0, Math.min(raw.length, Number(r.start) || 0)),
        end: Math.max(0, Math.min(raw.length, Number(r.end) || 0)),
      }))
      .filter(r => r.end > r.start)
      .sort((a, b) => a.start - b.start || b.end - a.end);
    if (validRanges.length === 0) return escapeHtml(raw);

    const out = [];
    let idx = 0;
    for (const range of validRanges) {
      if (range.start < idx) continue;
      if (range.start > idx) out.push(escapeHtml(raw.slice(idx, range.start)));
      out.push('<mark class="at-picker-match">' + escapeHtml(raw.slice(range.start, range.end)) + '</mark>');
      idx = range.end;
    }
    if (idx < raw.length) out.push(escapeHtml(raw.slice(idx)));
    return out.join('');
  }

  function highlightSearchTerms(text, terms) {
    return highlightRanges(text, findAllTermRanges(text, terms));
  }

  function renderHiddenMatchLines(matches) {
    if (!Array.isArray(matches) || matches.length === 0) return '';
    return matches.map((m) => {
      const ranges = Array.isArray(m.ranges)
        ? m.ranges
        : [{ start: m.matchStart, end: m.matchEnd }];
      return `
      <div class="at-picker-hidden-match-line">
        <span class="at-picker-last-prefix">↳</span>
        <span class="at-picker-match-viewport">
          <span class="at-picker-match-text">${highlightRanges(m.text, ranges)}</span>
        </span>
      </div>
    `;
    }).join('');
  }

  function alignHiddenMatchLines() {
    const viewports = listEl.querySelectorAll('.at-picker-match-viewport');
    for (const viewport of viewports) {
      const textEl = viewport.querySelector('.at-picker-match-text');
      const mark = viewport.querySelector('mark');
      if (!textEl || !mark) continue;

      textEl.style.transform = '';
      viewport.classList.remove('at-picker-match-cut');
      const viewportWidth = viewport.clientWidth || 0;
      const textWidth = textEl.scrollWidth || 0;
      if (!viewportWidth || !textWidth || textWidth <= viewportWidth) continue;
      viewport.classList.add('at-picker-match-cut');

      const targetX = Math.round(viewportWidth * 0.40);
      const markX = mark.offsetLeft || 0;
      const blankLimit = 24;
      const maxTx = blankLimit;
      const minTx = Math.min(0, viewportWidth - textWidth - blankLimit);
      const tx = Math.max(minTx, Math.min(maxTx, targetX - markX));
      textEl.style.transform = `translateX(${Math.round(tx)}px)`;
    }
  }

  function scheduleAlignHiddenMatchLines() {
    const raf = window.requestAnimationFrame || ((fn) => setTimeout(fn, 0));
    raf(() => alignHiddenMatchLines());
  }

  function relativeTime(ts) {
    if (!ts) return '';
    const diff = Date.now() - ts;
    const m = Math.floor(diff / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ago`;
    const d = Math.floor(h / 24);
    return `${d}d ago`;
  }

  // The directory a new session starts in, shown once above the input the
  // way a shell prompt shows the cwd ahead of the command line. Small and dim:
  // it is context to glance at, and it holds still while typing. The parent
  // path and last segment are separate spans so a long parent ellipsizes and
  // the name always survives.
  function renderCwdMarkup() {
    const dir = typeof cwd === 'string' ? cwd.trim() : '';
    if (!dir) return '';
    const m = dir.match(/^(.*[\/\\])([^\/\\]+)[\/\\]*$/);
    const parent = m ? m[1] : '';
    const name = m ? m[2] : dir;
    return `<div class="at-picker-cwd" title="${escapeHtml(dir)}"><span class="at-picker-cwd-parent">${escapeHtml(parent)}</span><span class="at-picker-cwd-name">${escapeHtml(name)}</span></div>`;
  }

  function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
  }

  // ---- render ----

  function render() {
    const previousSelectedSessionId = mode === 'deep' && visibleRows[selectedIndex]
      ? visibleRows[selectedIndex].id
      : null;
    const filtered = filterSessions(filterText);
    const isDeepMode = mode === 'deep';
    const deepStatus = currentDeepStatus();
    const deepResult = deepStatus && deepStatus.matchCount ? deepStatus : null;
    visibleRows = isDeepMode ? deepVisibleRows() : filtered.list;
    if (isDeepMode && previousSelectedSessionId !== null) {
      const nextSelected = visibleRows.findIndex(s => s.id === previousSelectedSessionId);
      if (nextSelected !== -1) selectedIndex = nextSelected;
    }
    const launch = parseLaunch(filterText);
    let newSessionLabel = '';
    if (launch) {
      // Row 0 is the "start new" autocomplete affordance — the user is
      // typing, looking for feedback on what they typed and how it
      // expanded. Render the CLI name in TEXT with the typed prefix
      // bolded so they can see character-by-character that "cl" →
      // "claude" (vs. an icon which would tell them nothing about the
      // match). The icon's job — visual identification of an existing
      // session — happens on the past-session rows below. Options typed
      // after the name follow in the code font: they ride on the launch.
      const matchedLen = Math.min(launch.typed.length, launch.cli.length);
      const prefix = launch.typed.slice(0, matchedLen);
      const rest = launch.cli.slice(matchedLen);
      newSessionLabel = `Start new <strong>${escapeHtml(prefix)}</strong>${escapeHtml(rest)} session`
        + (launch.args ? ` <code>${escapeHtml(launch.args)}</code>` : '');
    } else if (filterText.trim()) {
      // A command literal: the code font marks it as a shell command; it runs
      // in the directory named above the input.
      newSessionLabel = `Run <code>${escapeHtml(filterText.trim())}</code>`;
    }

    listEl.innerHTML = '';

    if (hasNewRow()) {
      // Row 0: start new / run
      const newRow = document.createElement('div');
      newRow.className = 'at-picker-row at-picker-row-new';
      newRow.dataset.kind = 'new';
      newRow.innerHTML = `
        <span class="at-picker-stripe at-picker-stripe-new"></span>
        <span class="at-picker-newlabel">+ ${newSessionLabel}</span>
      `;
      newRow.addEventListener('click', () => activate(0));
      listEl.appendChild(newRow);
    }

    // ---- Past-sessions section: heading + (rows | empty state) ----
    // Heading reflects the current filter:
    //   no filter, ≥1 past:    "Past sessions"
    //   no filter, 0 past:     section omitted
    //   filter, matches:       "Past sessions — N of TOTAL matching `<text>`"
    //   filter, no matches:    "No past sessions match `<text>`" (still useful so the user knows the search ran)
    const filterDisplay = filtered.term ? filterText.trim() : '';
    if (isDeepMode) {
      const heading = document.createElement('div');
      heading.className = 'at-picker-divider';
      heading.innerHTML = `Hidden prompt matches for <code>${escapeHtml(filterDisplay)}</code> — ${escapeHtml(deepModeCountLabel(deepStatus))}`;
      listEl.appendChild(heading);
      attachHeadingActions(heading);
    } else if (filterDisplay) {
      const heading = document.createElement('div');
      heading.className = 'at-picker-divider';
      const stat = hiddenStatHtml(deepResult);
      if (visibleRows.length > 0) {
        heading.innerHTML = `Past sessions — ${visibleRows.length} of ${filtered.total} matching <code>${escapeHtml(filterDisplay)}</code>${stat}`;
      } else {
        const suffix = deepStatus && deepStatus.running && deepStatus.matchCount === 0
          ? ' — searching hidden prompts'
          : stat;
        const noMatchLabel = deepStatus && deepStatus.done && deepStatus.matchCount === 0
          ? 'No visible or hidden matches for'
          : 'No visible matches for';
        heading.innerHTML = `${noMatchLabel} <code>${escapeHtml(filterDisplay)}</code>${suffix}`;
      }
      listEl.appendChild(heading);
      attachHeadingActions(heading);
    } else if (visibleRows.length > 0) {
      const heading = document.createElement('div');
      heading.className = 'at-picker-divider';
      heading.textContent = 'Past sessions';
      listEl.appendChild(heading);
    }

    visibleRows.forEach((s, i) => {
      const row = document.createElement('div');
      row.className = 'at-picker-row';
      row.dataset.kind = 'past';
      row.dataset.id = String(s.id);
      const isActive = activeSet.has(s.id) || s.isActive;
      const isHidden = !!s.isHidden;
      // A hidden session's row reads like any past session's, since closing
      // a window puts its session away: choosing it brings the window back
      // (or resumes it on the current code), and past rows resume.
      const stripeColor = (typeof s.hue === 'number')
        ? `oklch(65% 0.27 ${s.hue})`
        : '#444';
      // Brand glyph for the CLI — rendered small and dim at the row's
      // right edge, near the age timestamp. It's secondary metadata; the
      // prompt text on the left is what the user is scanning. (Previous
      // versions placed the glyph on the left, which competed with the
      // prompt for visual weight.)
      let cliTag = '';
      if (s.cli) {
        const icon = cliIcons.iconSvg(s.cli, ROW_ICON_PX);
        cliTag = `<span class="at-picker-cli-right" title="${escapeHtml(s.cli)}">${icon || escapeHtml(s.cli)}</span>`;
      }
      // Highlight matched substrings in the prompt so the user can see why
      // each row matched. cli is intentionally NOT highlighted (it isn't in
      // the search haystack any more — see filterSessions for the rationale).
      const prompt = s.prompt
        ? highlightSearchTerms(s.prompt, filtered.terms)
        : '<span class="at-picker-dim">(no prompt captured)</span>';
      const age = escapeHtml(relativeTime(s.touchedAt));
      const badge = (isActive && !isHidden) ? '<span class="at-picker-active-badge">active</span>' : '';
      // Conditional subtitle lines.
      //   · last prompt — recency hint ("what was I most recently working
      //     on") with a ↳ continuation glyph. Suppressed when the identity
      //     line already shows it (it is the first prompt, or one joined
      //     onto it) or there is no prompt at all.
      //   · title lines — symmetric with the prompts pair above:
      //       title (italic, the identity title: the CLI's name for this
      //       conversation), then ↳ lastTitle (italic) when the window
      //       most recently ran something else.
      //     Both fall through redundancy filters (empty / equal to cli /
      //     equal to either prompt) and dedupe against each other.
      const identityParts = Array.isArray(s.identityParts) && s.identityParts.length
        ? s.identityParts
        : [s.prompt];
      const showLast = s.lastPrompt && !identityParts.includes(s.lastPrompt);
      const titleCandidates = [];
      const titleKeys = new Set([
        aiTitleDedupeKey(s.cli, s.cli),
        aiTitleDedupeKey(s.prompt, s.cli),
        ...identityParts.map(p => aiTitleDedupeKey(p, s.cli)),
        aiTitleDedupeKey(s.lastPrompt, s.cli),
      ].filter(Boolean));
      function addTitleCandidate(rawTitle) {
        const t = cleanAiTitle(rawTitle, s.cli);
        const key = aiTitleDedupeKey(t, s.cli);
        if (!key || titleKeys.has(key)) return;
        titleKeys.add(key);
        titleCandidates.push(t);
      }
      addTitleCandidate(s.title);
      addTitleCandidate(s.lastTitle);
      const lastLine = showLast
        ? `<div class="at-picker-last-line"><span class="at-picker-last-prefix">↳</span> ${highlightSearchTerms(s.lastPrompt, filtered.terms)}</div>`
        : '';
      const titleLines = titleCandidates.map((t, idx) => {
        const prefix = idx === 0 ? '' : '<span class="at-picker-last-prefix">↳</span> ';
        return `<div class="at-picker-title-line">${prefix}${highlightSearchTerms(t, filtered.terms)}</div>`;
      }).join('');
      const seen = [s.prompt, showLast && s.lastPrompt, ...titleCandidates].filter(Boolean).join(' ');
      const hiddenMatchLines = renderHiddenMatchLines(isDeepMode ? s.hiddenMatches : unseenMatches(s, seen, filtered.terms));
      row.innerHTML = `
        <span class="at-picker-stripe" style="background:${stripeColor}"></span>
        <div class="at-picker-body">
          <div class="at-picker-line1">
            <span class="at-picker-prompt-line${s.named === false ? ' at-picker-unnamed' : ''}">${prompt}</span>
            ${badge}
            ${cliTag}
            <span class="at-picker-age">${age}</span>
          </div>
          ${lastLine}
          ${titleLines}
          ${hiddenMatchLines}
        </div>
      `;
      const activationIndex = i + rowOffset();
      row.addEventListener('click', () => activate(activationIndex));
      listEl.appendChild(row);
    });

    // Clamp the selection. Until the user moves it, it settles past open
    // sessions: with nothing typed the top row is the most recent session,
    // whose window may be open.
    const offset = rowOffset();
    const n = visibleRows.length;
    const maxIndex = Math.max(0, offset + n - 1);
    if (selectedIndex > maxIndex) selectedIndex = maxIndex;
    if (selectedIndex < 0) selectedIndex = 0;
    if (!selectionMoved && n > 0 && !(offset && selectedIndex === 0)) {
      let k = selectedIndex - offset;
      for (let attempts = 0; attempts < n && isOpenSession(visibleRows[k]); attempts++) k = (k + 1) % n;
      selectedIndex = offset + k;
    }
    applySelectionStyles();
    scheduleAlignHiddenMatchLines();
  }

  function applySelectionStyles() {
    const rows = listEl.querySelectorAll('.at-picker-row');
    rows.forEach((r, idx) => {
      r.classList.toggle('at-picker-row-selected', idx === selectedIndex);
      r.setAttribute('aria-selected', idx === selectedIndex ? 'true' : 'false');
    });
    const active = rows[selectedIndex];
    if (active && active.scrollIntoView) {
      active.scrollIntoView({ block: 'nearest' });
    }
  }

  function moveSelection(delta) {
    const total = rowOffset() + visibleRows.length;
    if (total === 0) return;
    selectedIndex = (selectedIndex + delta + total) % total;
    selectionMoved = true;
    applySelectionStyles();
  }

  function activate(index, { typeOnly = false } = {}) {
    const offset = rowOffset();
    if (offset && index === 0) {
      const launch = parseLaunch(filterText);
      const command = launch ? launch.command : filterText.trim();
      if (command && typeof onStartNew === 'function') {
        cancelActiveHiddenSearch();
        return onStartNew(command, { typeOnly });
      }
      return;
    }
    const session = visibleRows[index - offset];
    if (!session) {
      // Nothing typed and no past sessions: Enter leaves the picker the way
      // Esc does, into a plain shell.
      if (mode !== 'deep' && !offset && typeof onClose === 'function') {
        cancelActiveHiddenSearch();
        onClose();
      }
      return;
    }
    if (activeSet.has(session.id) || session.isActive) {
      // Bring-forward action (different from resume): main asks the target
      // window to show and focus itself, then closes this picker's window
      // without spawning anything in it.
      cancelActiveHiddenSearch();
      try { window.pty.pickerBringForward(session.id); } catch {}
      if (typeof onClose === 'function') onClose();
      return;
    }
    if (typeof onPick === 'function') {
      cancelActiveHiddenSearch();
      onPick(session.id);
    }
  }

  // ---- event handlers ----

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      cancelActiveHiddenSearch();
      if (typeof onClose === 'function') onClose();
      return;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); moveSelection(+1); return; }
    if (e.key === 'ArrowUp')   { e.preventDefault(); moveSelection(-1); return; }
    if (e.key === 'Enter')     { e.preventDefault(); activate(selectedIndex, { typeOnly: e.shiftKey }); return; }
    if (e.key === 'Tab') {
      // Tab is "move focus to next element" by default — without a trap it
      // jumps to the terminal behind the modal. We consume it and route it:
      //   · primary: advance/retract the selection through past matches
      //     (Tab = ↓, Shift+Tab = ↑) so users can hop into the past list
      //     after typing a search term
      //   · fallback: when there are no past matches, treat Tab as the
      //     CLI prefix autocomplete it used to be — "cl" + Tab → fill in
      //     "claude" (options typed after the name stay: "cl --resume"
      //     becomes "claude --resume")
      e.preventDefault();
      if (visibleRows.length > 0) {
        moveSelection(e.shiftKey ? -1 : +1);
        return;
      }
      const launch = parseLaunch(filterText);
      if (launch && launch.command !== filterText.trim()) {
        input.value = launch.command;
        filterText = launch.command;
        resetSelection();
        render();
      }
      return;
    }
  }

  input.value = filterText;
  input.addEventListener('input', () => {
    filterText = input.value;
    onText();
    mode = 'normal';
    deepSearchState = null;
    resetSelection();              // back to the top row on any filter change
    render();
    scheduleDeepSearch();
  });

  // Single keydown listener on the input only. The previous double listener
  // (input + modal) caused Enter to bubble and fire activate() twice, which
  // double-sent the picker-start-new IPC and typed the CLI invocation twice
  // — once launching the CLI, the second time landing in the CLI's prompt.
  input.addEventListener('keydown', onKeyDown);

  // Click outside the modal closes the picker (treated as Esc).
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay && typeof onClose === 'function') {
      cancelActiveHiddenSearch();
      onClose();
    }
  });

  // ---- mount ----

  document.body.appendChild(overlay);
  raise(overlay); // over a view that fills the window (top-layer.js)
  render();
  if (filterText) scheduleDeepSearch();
  // Defer focus so the click that triggered the picker doesn't blur us.
  setTimeout(() => input.focus(), 0);

  return {
    destroy: () => {
      deepSearchSeq++;
      cancelActiveHiddenSearch();
      try { overlay.remove(); } catch {}
    },
    text: () => input.value,
    handleHiddenSearchProgress,
    // exposed for tests
    _state: () => ({ filterText, selectedIndex, visibleRows, mode, deepSearchState }),
  };
}

// ---- styles ----

let stylesInjected = false;
function injectStyles() {
  if (stylesInjected) return;
  stylesInjected = true;
  const style = document.createElement('style');
  style.textContent = `
.at-picker-overlay {
  position: fixed; inset: 0; z-index: 10000;
  background: rgba(0,0,0,0.85);
  display: flex; align-items: flex-start; justify-content: center;
  padding-top: 8vh;
  font: 13px "Cascadia Mono", "Cascadia Code", Consolas, "Courier New", monospace;
}
.at-picker-modal {
  background: #0c0c0c;
  border: 1px solid #2a2a2a;
  border-radius: 8px;
  width: min(720px, 92vw);
  max-height: 80vh;
  display: flex; flex-direction: column;
  color: #cccccc;
  box-shadow: 0 16px 48px rgba(0,0,0,0.6);
  overflow: hidden;
}
.at-picker-cwd {
  /* Where a new session starts: the shell prompt's cwd line, above the
     command line. Dim and small; the name a shade brighter than its parent. */
  padding: 12px 16px 0;
  display: flex; align-items: baseline; min-width: 0;
  font-size: 11px;
  color: #707070;
}
.at-picker-cwd-parent {
  flex: 0 1 auto; min-width: 0;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.at-picker-cwd-name {
  flex: 0 0 auto;
  color: #9a9a9a;
  white-space: nowrap;
}
.at-picker-cwd + .at-picker-input {
  margin-top: 6px;
}
.at-picker-input {
  margin: 12px 12px 8px;
  padding: 8px 10px;
  /* The placeholder is the only instruction; a narrow window clips it with an
     ellipsis rather than mid-word (Chromium applies text-overflow to the
     placeholder from the input, not from ::placeholder). */
  text-overflow: ellipsis;
  background: #181818;
  border: 1px solid #2a2a2a;
  border-radius: 4px;
  color: #e6e6e6;
  font: inherit;
  outline: none;
}
.at-picker-input:focus {
  border-color: #4a90e2;
}
.at-picker-list {
  overflow-y: auto;
  padding: 0 8px 8px;
  flex: 1 1 auto;
}
.at-picker-divider {
  padding: 12px 12px 6px;
  font-size: 11px;
  color: #707070;
  text-transform: uppercase;
  letter-spacing: 0.06em;
}
.at-picker-inline-action {
  appearance: none;
  border: 0;
  padding: 0;
  margin: 0;
  background: transparent;
  color: #a8c7ee;
  font: inherit;
  text-transform: inherit;
  letter-spacing: inherit;
  cursor: pointer;
}
.at-picker-inline-action:hover {
  color: #d6e7ff;
}
.at-picker-row {
  display: flex; align-items: stretch; gap: 10px;
  padding: 8px 10px;
  border-radius: 4px;
  cursor: pointer;
  user-select: none;
}
.at-picker-row:hover {
  background: #181818;
}
.at-picker-row-selected {
  background: #1f3556;
}
.at-picker-row-selected:hover {
  background: #234071;
}
.at-picker-stripe {
  flex: 0 0 auto;
  width: 3px;
  border-radius: 1.5px;
  align-self: stretch;
}
.at-picker-stripe-new {
  background: transparent;
}
.at-picker-newlabel {
  align-self: center;
  color: #e6e6e6;
}
.at-picker-newlabel strong {
  color: #ffffff;
  font-weight: 700;
}
.at-picker-newlabel code {
  background: #181818;
  padding: 1px 6px;
  border-radius: 3px;
  color: #d8d8d8;
}
.at-picker-body {
  flex: 1 1 auto;
  min-width: 0;
}
.at-picker-line1 {
  display: flex; align-items: baseline; gap: 8px;
  flex-wrap: nowrap; min-width: 0;
}
.at-picker-cli-right {
  /* Past-session brand glyph at the row's right edge — small, dim, and
     placed in the metadata cluster next to age/badge. SVG currentColor
     resolves to this element's color so we can adjust the dimness in
     CSS without per-row inline styles. */
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  color: #707070;
  margin-left: 4px;
}
.at-picker-cli-right svg.at-cli-icon {
  display: block;
}
.at-picker-cli-right:not(:has(svg)) {
  /* Fallback for unknown CLIs — show the cli name as a small dim tag. */
  font-size: 11px;
}
.at-picker-title,
.at-picker-prompt-line {
  flex: 1 1 auto; min-width: 0;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  color: #f0f0f0;
}
/* A first prompt with none of the user's words, such as a paste: no name. */
.at-picker-unnamed { color: #909090; }
.at-picker-active-badge {
  background: #1d3a1d;
  color: #b6d6b6;
  border-radius: 3px;
  padding: 0 6px;
  font-size: 11px;
  flex: 0 0 auto;
}
.at-picker-match {
  /* Subtle warm tint that doesn't overwhelm the row but is visible at a
     glance against the dark prompt text. Inherits row foreground so
     selected/disabled state still controls overall color. */
  background: rgba(255, 213, 88, 0.22);
  color: inherit;
  border-radius: 2px;
  padding: 0 1px;
}
.at-picker-age {
  flex: 0 0 auto;
  font-size: 11px;
  color: #909090;
}
.at-picker-prompt {
  margin-top: 4px;
  font-size: 12px;
  color: #a0a0a0;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.at-picker-last-line {
  /* The session's most-recent prompt — recency cue ("what was I last
     working on"). Slightly dimmer than the identity line to put it in a
     supporting role, but still readable since the user may scan it. */
  margin-top: 3px;
  color: #c8c8c8;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.at-picker-last-prefix {
  color: #707070;
  margin-right: 4px;
}
.at-picker-title-line {
  /* CLI's most-recent OSC title — the search key for the CLI's own resume
     dialog. Dim italic; user reads this once on pick and remembers what
     to type in the CLI's resume search. */
  margin-top: 2px;
  color: #909090;
  font-style: italic;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.at-picker-hidden-match-line {
  margin-top: 3px;
  color: #c8c8c8;
  display: flex;
  min-width: 0;
  align-items: baseline;
}
.at-picker-match-viewport {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}
.at-picker-match-cut {
  -webkit-mask-image: linear-gradient(to right, transparent 0, black 14px, black calc(100% - 14px), transparent 100%);
  mask-image: linear-gradient(to right, transparent 0, black 14px, black calc(100% - 14px), transparent 100%);
}
.at-picker-match-text {
  display: inline-block;
  white-space: nowrap;
  will-change: transform;
  font-variant-ligatures: none;
}
.at-picker-dim {
  color: #707070;
}
.at-picker-footer {
  border-top: 1px solid #2a2a2a;
  padding: 8px 14px;
  display: flex; gap: 16px;
  font-size: 11px;
  color: #808080;
  background: #0a0a0a;
}
  `;
  document.head.appendChild(style);
}

module.exports = { createPicker };
