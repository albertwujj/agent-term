// Find (Ctrl/Cmd+F): the bar, and what it finds in the terminal. The window has
// it, and the Chrome panel for the terminal it shows (chrome-panel/panel.js).
//
// It searches what the reader is looking at. In the window that may be a
// document: its viewer then does the finding and marking, and the bar is the
// same (`documents`).

const uFuzzy = require('@leeoniya/ufuzzy');
const { getSearchNavigationState, getSearchCountText, shouldNavigateSearchResults } = require('./search-ui-state');

const TYPED_MS = 150; // a query is run once the typing rests
const ALT_SCREEN_MS = 50;
const RESIZED_MS = 200; // the rows have their new width by then
const LONGEST_SELECTION = 200; // one picked out to be looked for; a longer one is not

const CSS = `
  #search-bar {
    position: fixed;
    /* Below the row at the terminal's top while there is one (terminal-row.js). */
    top: max(calc(env(titlebar-area-y, 0px) + env(titlebar-area-height, 42px) + 8px), calc(var(--at-terminal-row-top, 0px) + var(--at-terminal-row-height, 0px) + 6px));
    right: calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw) + 20px);
    z-index: 9999;
    background: #252526;
    border: 1px solid #3c3c3c;
    border-radius: 4px;
    padding: 4px 6px;
    display: flex;
    align-items: center;
    gap: 4px;
    font-family: sans-serif;
    font-size: 13px;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4);
    max-width: calc(env(titlebar-area-width, 100vw) - 40px);
    -webkit-app-region: no-drag;
    pointer-events: auto;
  }
  #search-bar * {
    -webkit-app-region: no-drag;
  }
  /* Inside a view that has the screen (place) there is no title bar to clear,
     and a scrollbar down the right edge of the document, which the terminal may
     be beside (terminal-dock.js). */
  .at-fullscreen-surface > #search-bar {
    top: calc(var(--at-view-top, 0px) + 10px);
    right: calc(var(--at-terminal-right, 0px) + 28px);
    max-width: calc(100vw - var(--at-terminal-right, 0px) - 56px);
  }
  /* A search of the terminal in a view is over the terminal: beside the
     column at the view's top, under a table where its row begins
     (--at-terminal-top, terminal-dock.js). */
  .at-fullscreen-surface > #search-bar.for-terminal {
    top: calc(var(--at-terminal-top, var(--at-view-top, 0px)) + 24px);
    right: 14px;
    max-width: calc(var(--at-terminal-right, 100vw) - 28px);
  }
  #search-input {
    background: #3c3c3c;
    border: 1px solid #555;
    border-radius: 2px;
    color: #ccc;
    padding: 3px 6px;
    font-size: 13px;
    font-family: inherit;
    width: 200px;
    min-width: 80px;
    flex: 1 1 200px;
    outline: none;
  }
  #search-input:focus {
    border-color: #007acc;
  }
  #search-count {
    color: #888;
    font-size: 12px;
    min-width: 50px;
    text-align: center;
    white-space: nowrap;
  }
  #search-bar button {
    background: none;
    border: 1px solid transparent;
    border-radius: 3px;
    color: #ccc;
    font-size: 12px;
    cursor: pointer;
    padding: 2px 5px;
    line-height: 1;
  }
  #search-bar button:hover {
    background: #464647;
    border-color: #555;
  }
`;

const HTML = `
  <input id="search-input" type="text" placeholder="Find..." spellcheck="false" autocomplete="off" />
  <span id="search-count"></span>
  <button id="search-prev" type="button" title="Previous match (Shift+Enter)">&#x25B2;</button>
  <button id="search-next" type="button" title="Next match (Enter)">&#x25BC;</button>
  <button id="search-close" type="button" title="Close (Escape)">&#x2715;</button>
`;

// The page's bar, which comes before the terminal in it.
function buildBar() {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  const bar = document.createElement('div');
  bar.id = 'search-bar';
  bar.style.display = 'none';
  bar.innerHTML = HTML;
  document.body.prepend(bar);
  return bar;
}

// repaint(): other marks are due in the rows of the buffer that are drawn beside
// the terminal's own. engaged(): the search is in use, so held output stays held.
// toggled(): it was opened, or closed. documents: open() gives the markdown view
// that has a document, visible() the same if it is in sight. hostFor(viewer): the
// view the bar goes into, for a search of `viewer` or, with none, the terminal.
function createSearch({
  terminal,
  repaint = () => {},
  engaged = () => {},
  toggled = () => {},
  documents = { open: () => null, visible: () => null },
  hostFor = () => null,
}) {
  const bar = buildBar();
  const [input, count, prev, next, close] = ['input', 'count', 'prev', 'next', 'close'].map((name) => bar.querySelector(`#search-${name}`));
  const uf = new uFuzzy({ intraMode: 1 }); // SingleError mode: tolerates 1 typo per term

  const state = {
    scope: 'terminal',
    isOpen: false,
    query: '',
    matches: [],           // live matches: { kind, row, col, length }
    currentIndex: -1,
    preSearchScrollY: 0,   // saved viewport position
    preSearchWasAtBottom: true,
    preSearchBufferType: 'normal',
    decorations: [],       // search highlight decorations (marker + decoration pairs)
    isLoading: false,
  };
  let typedTimer = null;
  let altScreenTimer = null;
  let resizedTimer = null;

  const bufferType = () => terminal.buffer.active.type;
  const onAltScreen = () => bufferType() === 'alternate';
  const isAltScreenSearch = () => state.scope === 'terminal' && state.isOpen && onAltScreen();
  const isLive = (match) => !!match && match.kind === 'live';
  const canNavigate = () => shouldNavigateSearchResults({
    isAltScreenSearchMode: isAltScreenSearch(),
    matchCount: state.matches.length,
  });

  function syncFromDocument(result = {}) {
    const matchCount = Number.isFinite(result.matchCount) ? result.matchCount : 0;
    state.matches = Array.from({ length: Math.max(0, matchCount) }, () => ({ kind: 'markdown' }));
    state.currentIndex = Number.isFinite(result.currentIndex) ? result.currentIndex : -1;
    state.query = typeof result.query === 'string' ? result.query : state.query;
    state.isLoading = false;
  }

  // ---- finding ----

  // All buffer lines, as { row, text }.
  //
  // Reads buffer.active — search deliberately follows what you're looking at. In
  // normal mode that's the full scrollback (up to scrollback:100000); in a
  // full-screen TUI it's the alternate buffer, which keeps NO scrollback (just the
  // visible rows), so search can only reach the current screen, not history, while
  // the TUI is up (see isAltScreenSearch). Viewer-history navigation also
  // scans this live frame, but supplements it with buffer.normal and the raw PTY
  // accumulator so links erased by later alternate-screen repaints remain usable.
  function bufferLines() {
    const buffer = terminal.buffer.active;
    const lines = [];
    for (let row = 0; row < buffer.length; row++) {
      const line = buffer.getLine(row);
      if (!line) continue;
      lines.push({ row, text: line.translateToString() });
    }
    return lines;
  }

  // Exact case-insensitive search across all buffer lines
  function searchExact(query) {
    const lowerQuery = query.toLowerCase();
    const matches = [];
    for (const { row, text } of bufferLines()) {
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
    const lines = bufferLines();
    const haystack = lines.map((l) => l.text);

    const idxs = uf.filter(haystack, query);
    if (!idxs || idxs.length === 0) return [];

    const info = uf.info(idxs, haystack, query);
    const order = uf.sort(info, haystack, query);

    const matches = [];
    for (const idx of order) {
      const row = lines[idxs[info.idx[idx]]].row;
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

  // The match nearest to what is in sight.
  function nearestIndex(matches) {
    const center = terminal.buffer.active.viewportY + Math.floor(terminal.rows / 2);
    let best = -1;
    let bestDist = Infinity;
    for (let i = 0; i < matches.length; i++) {
      if (!isLive(matches[i])) continue;
      const dist = Math.abs(matches[i].row - center);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    if (best >= 0) return best;
    return matches.length > 0 ? 0 : -1;
  }

  // Exact first, fuzzy fallback if 0 live exact hits and query >= 2 chars
  function run(query) {
    if (state.scope === 'markdown') {
      const viewer = documents.open();
      if (!viewer) {
        closeSearch({ restoreFocus: false });
        return;
      }
      state.query = query;
      state.isLoading = !!query;
      syncFromDocument(viewer.runSearch(query));
      showNavigation();
      showCount();
      return;
    }

    const altScreenOnly = isAltScreenSearch();
    clearDecorations();
    state.query = query;
    state.matches = [];
    state.currentIndex = -1;
    state.isLoading = !!query;

    if (!query) {
      state.isLoading = false;
      showNavigation();
      showCount();
      return;
    }

    let matches = searchExact(query);
    // Fuzzy only for word-like queries. Punctuation (e.g. "work//", "foo.bar") means
    // the user typed it literally, so keep it exact — fuzzy loosely matches such a
    // query to unrelated lines (matching just "work" and ignoring "//"), which shows
    // a hit count whose ranges don't line up with the query, desyncing count from
    // the visible highlights.
    if (matches.length === 0 && query.length >= 2 && /^[\w\s]+$/.test(query)) matches = searchFuzzy(query);

    state.isLoading = false;
    state.matches = matches.map((match) => ({ ...match, kind: 'live' }));

    if (state.matches.length > 0) {
      state.currentIndex = altScreenOnly ? -1 : nearestIndex(state.matches);
      createDecorations();
      showCurrent();
    }

    showNavigation();
    showCount();
  }

  // ---- marking ----

  // Create xterm decorations for live search matches in the active buffer
  function createDecorations() {
    clearDecorations();
    const buffer = terminal.buffer.active;
    const altScreenOnly = isAltScreenSearch();

    for (let i = 0; i < state.matches.length; i++) {
      const match = state.matches[i];
      if (!isLive(match)) continue;

      const isCurrent = i === state.currentIndex;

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
        if (onAltScreen() && viewportLine >= 0 && viewportLine < terminal.rows) {
          element.style.display = 'block';
        }
        element.style.backgroundColor = bgColor;
        element.style.pointerEvents = 'none'; // don't interfere with clickable decorations
      });

      state.decorations.push({ marker, decoration, matchIndex: i });
    }
    repaint();
  }

  // Update the highlight of current vs other matches without recreating all decorations
  function updateCurrentHighlight() {
    for (const entry of state.decorations) {
      const isCurrent = entry.matchIndex === state.currentIndex;
      const bgColor = isCurrent ? 'rgba(234, 179, 8, 0.55)' : 'rgba(234, 179, 8, 0.18)';
      // Update via onRender — the element may not be rendered yet
      entry.decoration.onRender((element) => {
        element.style.backgroundColor = bgColor;
      });
    }
    repaint();
  }

  function clearDecorations() {
    for (const entry of state.decorations) {
      entry.decoration.dispose();
      entry.marker.dispose();
    }
    state.decorations = [];
    repaint();
  }

  // The current match, marked and in the middle of the view.
  function showCurrent() {
    if (isAltScreenSearch()) return;
    updateCurrentHighlight();
    const match = state.matches[state.currentIndex];
    if (isLive(match)) terminal.scrollToLine(Math.max(0, match.row - Math.floor(terminal.rows / 2)));
  }

  // The matches by the buffer row each is on now (its marker's), for the rows
  // that are drawn beside the terminal's own: its decorations mark only those it
  // shows itself. mark(row, { start, end, cls }) is called for each.
  function marks(mark) {
    if (isAltScreenSearch()) return;
    for (const entry of state.decorations) {
      const match = state.matches[entry.matchIndex];
      const row = entry.marker.line;
      if (!match || !(row >= 0)) continue;
      mark(row, { start: match.col, end: match.col + match.length, cls: entry.matchIndex === state.currentIndex ? 'find current' : 'find' });
    }
  }

  // ---- the bar ----

  // To the next match, or the one before, around the ends.
  function step(by) {
    engaged(); // stepping matches is engagement — hold the thaw
    if (state.scope === 'markdown') {
      const viewer = documents.open();
      if (!viewer || state.matches.length === 0) return;
      syncFromDocument(viewer.navigateSearch(by));
      showCount();
      return;
    }
    if (!canNavigate()) return;
    state.currentIndex = (state.currentIndex + by + state.matches.length) % state.matches.length;
    showCurrent();
    showCount();
  }

  function showNavigation() {
    const { hidden, disabled } = getSearchNavigationState({ isAltScreenSearchMode: isAltScreenSearch() });
    for (const button of [prev, next]) {
      button.disabled = disabled;
      button.style.display = hidden ? 'none' : '';
    }
  }

  function showCount() {
    count.textContent = getSearchCountText({
      isLoading: state.isLoading,
      isAltScreenSearchMode: isAltScreenSearch(),
      query: state.query,
      matchCount: state.matches.length,
      liveCount: state.matches.filter(isLive).length,
      historyCount: 0,
      currentIndex: state.currentIndex,
    });
  }

  // The bar is the page's, drawn over it. A view that has the screen covers the
  // page, so there the bar is put inside the view (host), and it goes back to
  // the page when the search closes.
  let home = null;
  function place(host) {
    if (!bar.parentNode) return;
    if (!home) home = { parent: bar.parentNode, next: bar.nextSibling, previous: bar.previousSibling };
    const parent = host && host.isConnected ? host : home.parent;
    if (bar.parentNode === parent) return;
    if (parent !== home.parent) { parent.appendChild(bar); return; }
    // Before what followed it; that is the terminal, which may itself be away
    // in the view (terminal-dock.js), so failing that, after what preceded it.
    if (home.next && home.next.parentNode === parent) parent.insertBefore(bar, home.next);
    else parent.insertBefore(bar, home.previous && home.previous.parentNode === parent ? home.previous.nextSibling : parent.firstChild);
  }

  function openSearch(scope) {
    const nextScope = scope !== 'terminal' && documents.visible() ? 'markdown' : 'terminal';
    if (state.isOpen && state.scope !== nextScope) closeSearch({ restoreFocus: false });

    state.scope = nextScope;
    const viewer = nextScope === 'markdown' ? documents.open() : null;

    if (!state.isOpen && nextScope === 'terminal') {
      const { viewportY, baseY } = terminal.buffer.active;
      state.preSearchScrollY = viewportY;
      state.preSearchWasAtBottom = viewportY >= baseY;
      state.preSearchBufferType = bufferType();
    }

    state.isOpen = true;
    toggled();
    place(hostFor(viewer));
    bar.classList.toggle('for-terminal', nextScope === 'terminal');
    bar.style.display = 'flex';

    if (viewer) syncFromDocument(viewer.openSearch());

    showNavigation();
    showCount();

    // Pre-fill from the active search target selection if any.
    const selected = viewer ? viewer.getSearchSelectionText() : terminal.hasSelection() ? terminal.getSelection() : '';
    if (selected && selected.length < LONGEST_SELECTION) input.value = selected;

    input.focus();
    input.select();

    // Run search if there's already text
    if (input.value) run(input.value);
  }

  function closeSearch({ restoreFocus = true } = {}) {
    clearTimeout(typedTimer);
    clearTimeout(altScreenTimer);
    clearTimeout(resizedTimer);
    const { scope } = state;
    state.isOpen = false;
    bar.style.display = 'none';
    place(null);

    if (scope === 'markdown') {
      const viewer = documents.open();
      if (viewer) viewer.closeSearch();
    } else {
      clearDecorations();
    }

    state.matches = [];
    state.currentIndex = -1;
    state.query = '';
    state.isLoading = false;
    state.scope = 'terminal';
    toggled();
    showNavigation();

    if (scope === 'terminal' && bufferType() === state.preSearchBufferType) {
      if (state.preSearchWasAtBottom) terminal.scrollToBottom();
      else terminal.scrollToLine(state.preSearchScrollY);
    }
    if (restoreFocus && scope === 'terminal') terminal.focus();
  }

  bar.addEventListener('mousedown', (e) => e.stopPropagation());
  bar.addEventListener('click', (e) => e.stopPropagation());

  input.addEventListener('input', () => {
    engaged(); // searching a frozen frame is engagement — hold the thaw
    clearTimeout(typedTimer);
    typedTimer = setTimeout(() => run(input.value), TYPED_MS);
  });

  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { closeSearch(); return; }
    const by = e.key === 'Enter' ? (e.shiftKey ? -1 : 1) : e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    if (!by) return;
    e.preventDefault();
    if (canNavigate()) step(by);
  });

  // Stop keypress/keyup from reaching the terminal
  input.addEventListener('keypress', (e) => e.stopPropagation());
  input.addEventListener('keyup', (e) => e.stopPropagation());

  prev.addEventListener('click', () => step(-1));
  next.addEventListener('click', () => step(1));
  close.addEventListener('click', () => closeSearch());

  // ---- the text under it changes ----

  const isOfTerminal = () => state.isOpen && state.scope === 'terminal';
  return {
    state,
    open: openSearch,
    close: closeSearch,
    marks,
    // A full-screen program draws over what was found.
    altScreenChanged() {
      if (!isAltScreenSearch() || !state.query) return;
      clearTimeout(altScreenTimer);
      altScreenTimer = setTimeout(() => {
        if (isAltScreenSearch() && state.query) run(state.query);
      }, ALT_SCREEN_MS);
    },
    // The terminal has gone to its other screen, or back.
    bufferChanged() {
      if (!isOfTerminal()) return;
      if (state.query) { run(state.query); return; }
      clearDecorations();
      showCount();
    },
    // The rows have another width, or are a new copy: the marks are not on what
    // was found any more.
    textMoved() {
      if (!isOfTerminal() || !state.query) return;
      clearDecorations();
      clearTimeout(resizedTimer);
      resizedTimer = setTimeout(() => run(state.query), RESIZED_MS);
    },
  };
}

module.exports = { createSearch };
